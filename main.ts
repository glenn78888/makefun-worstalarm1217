import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

// ============================================================================
// World's Worst Alarm Clock: Wake the Cat
// Procedural 1024x1024 Anti-Aliased 2D Illustration Renderer (Zero Dependencies)
// Strictly caption-free & text-free, 100% deterministic.
// ============================================================================

const WIDTH = 1024;
const HEIGHT = 1024;

// Deterministic PRNG (Mulberry32)
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

function rgb(r: number, g: number, b: number, a = 1): RGBA {
  return { r, g, b, a };
}

function hex(h: string, a = 1): RGBA {
  const clean = h.startsWith("#") ? h.slice(1) : h;
  const n = parseInt(clean, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
    a,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixColor(c1: RGBA, c2: RGBA, t: number): RGBA {
  const k = clamp(t, 0, 1);
  return {
    r: lerp(c1.r, c2.r, k),
    g: lerp(c1.g, c2.g, k),
    b: lerp(c1.b, c2.b, k),
    a: lerp(c1.a, c2.a, k),
  };
}

function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}

function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

// ============================================================================
// Canvas Buffer & Drawing Primitives
// ============================================================================

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly data: Float32Array; // RGBA in 0..255 float for clean blending

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.data = new Float32Array(w * h * 4);
  }

  blendPixel(x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0.0005 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const idx = (y * this.w + x) * 4;
    const alpha = a > 1 ? 1 : a;
    const inv = 1 - alpha;
    this.data[idx] = r * alpha + this.data[idx] * inv;
    this.data[idx + 1] = g * alpha + this.data[idx + 1] * inv;
    this.data[idx + 2] = b * alpha + this.data[idx + 2] * inv;
    this.data[idx + 3] = 255;
  }

  addPixel(x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0.0005 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const idx = (y * this.w + x) * 4;
    this.data[idx] = Math.min(255, this.data[idx] + r * a);
    this.data[idx + 1] = Math.min(255, this.data[idx + 1] + g * a);
    this.data[idx + 2] = Math.min(255, this.data[idx + 2] + b * a);
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, fn: (x: number, y: number) => RGBA | null): void {
    const minX = Math.max(0, Math.floor(x0));
    const maxX = Math.min(this.w - 1, Math.ceil(x1));
    const minY = Math.max(0, Math.floor(y0));
    const maxY = Math.min(this.h - 1, Math.ceil(y1));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const c = fn(x + 0.5, y + 0.5);
        if (c && c.a > 0) {
          this.blendPixel(x, y, c.r, c.g, c.b, c.a);
        }
      }
    }
  }

  // Render an SDF shape with optional fill shader, outline stroke, and soft shadow
  drawSDF(
    bounds: [number, number, number, number],
    sdf: (x: number, y: number) => number,
    opts: {
      fill?: (x: number, y: number, d: number) => RGBA | null;
      strokeColor?: RGBA;
      strokeWidth?: number;
      aa?: number;
    },
  ): void {
    const aa = opts.aa ?? 1.25;
    const sw = opts.strokeWidth ?? 0;
    const pad = sw + aa + 2;
    const minX = Math.max(0, Math.floor(bounds[0] - pad));
    const maxX = Math.min(this.w - 1, Math.ceil(bounds[2] + pad));
    const minY = Math.max(0, Math.floor(bounds[1] - pad));
    const maxY = Math.min(this.h - 1, Math.ceil(bounds[3] + pad));

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const d = sdf(px, py);
        if (d > sw * 0.5 + aa) continue;

        if (opts.fill && d < aa) {
          const fillCov = clamp(0.5 - d / (aa * 1.3), 0, 1);
          if (fillCov > 0) {
            const fc = opts.fill(px, py, d);
            if (fc && fc.a > 0) {
              this.blendPixel(x, y, fc.r, fc.g, fc.b, fc.a * fillCov);
            }
          }
        }

        if (opts.strokeColor && sw > 0) {
          const halfW = sw * 0.5;
          const sd = Math.abs(d) - halfW;
          if (sd < aa) {
            const scov = clamp(0.5 - sd / (aa * 1.3), 0, 1);
            if (scov > 0) {
              this.blendPixel(
                x,
                y,
                opts.strokeColor.r,
                opts.strokeColor.g,
                opts.strokeColor.b,
                opts.strokeColor.a * scov,
              );
            }
          }
        }
      }
    }
  }

  // Draw anti-aliased quadratic Bezier stroke with variable start/end width
  drawQuadStroke(
    x0: number,
    y0: number,
    cx: number,
    cy: number,
    x1: number,
    y1: number,
    w0: number,
    w1: number,
    color: RGBA,
    steps = 40,
  ): void {
    const pts: [number, number, number][] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const px = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
      const py = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
      const r = lerp(w0, w1, t) * 0.5;
      pts.push([px, py, r]);
      if (px - r < minX) minX = px - r;
      if (py - r < minY) minY = py - r;
      if (px + r > maxX) maxX = px + r;
      if (py + r > maxY) maxY = py + r;
    }

    const aa = 1.25;
    const xStart = Math.max(0, Math.floor(minX - aa - 1));
    const xEnd = Math.min(this.w - 1, Math.ceil(maxX + aa + 1));
    const yStart = Math.max(0, Math.floor(minY - aa - 1));
    const yEnd = Math.min(this.h - 1, Math.ceil(maxY + aa + 1));

    for (let y = yStart; y <= yEnd; y++) {
      const py = y + 0.5;
      for (let x = xStart; x <= xEnd; x++) {
        const px = x + 0.5;
        let minDist = Infinity;
        for (let i = 0; i < steps; i++) {
          const [ax, ay, ar] = pts[i];
          const [bx, by, br] = pts[i + 1];
          const vx = bx - ax;
          const vy = by - ay;
          const len2 = vx * vx + vy * vy;
          let u = 0;
          if (len2 > 1e-6) {
            u = clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0, 1);
          }
          const dx = px - (ax + vx * u);
          const dy = py - (ay + vy * u);
          const dist = Math.hypot(dx, dy) - lerp(ar, br, u);
          if (dist < minDist) minDist = dist;
        }
        if (minDist < aa) {
          const cov = clamp(0.5 - minDist / (aa * 1.3), 0, 1);
          if (cov > 0) {
            this.blendPixel(x, y, color.r, color.g, color.b, color.a * cov);
          }
        }
      }
    }
  }

  // Draw anti-aliased polyline with round joins/caps and optional tapered widths
  drawPolyline(pts: [number, number, number][], color: RGBA): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py, w] of pts) {
      const r = w * 0.5;
      if (px - r < minX) minX = px - r;
      if (py - r < minY) minY = py - r;
      if (px + r > maxX) maxX = px + r;
      if (py + r > maxY) maxY = py + r;
    }
    const aa = 1.25;
    const xStart = Math.max(0, Math.floor(minX - aa - 1));
    const xEnd = Math.min(this.w - 1, Math.ceil(maxX + aa + 1));
    const yStart = Math.max(0, Math.floor(minY - aa - 1));
    const yEnd = Math.min(this.h - 1, Math.ceil(maxY + aa + 1));

    for (let y = yStart; y <= yEnd; y++) {
      const py = y + 0.5;
      for (let x = xStart; x <= xEnd; x++) {
        const px = x + 0.5;
        let minDist = Infinity;
        for (let i = 0; i < pts.length - 1; i++) {
          const [ax, ay, aw] = pts[i];
          const [bx, by, bw] = pts[i + 1];
          const vx = bx - ax;
          const vy = by - ay;
          const len2 = vx * vx + vy * vy;
          let u = 0;
          if (len2 > 1e-6) {
            u = clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0, 1);
          }
          const dx = px - (ax + vx * u);
          const dy = py - (ay + vy * u);
          const dist = Math.hypot(dx, dy) - lerp(aw, bw, u) * 0.5;
          if (dist < minDist) minDist = dist;
        }
        if (minDist < aa) {
          const cov = clamp(0.5 - minDist / (aa * 1.3), 0, 1);
          if (cov > 0) {
            this.blendPixel(x, y, color.r, color.g, color.b, color.a * cov);
          }
        }
      }
    }
  }

  // Polygon SDF (exact signed distance for crisp cartoon shapes like triangles, stars, ears, lightning)
  drawPolygon(
    verts: [number, number][],
    opts: {
      fill?: (x: number, y: number, d: number) => RGBA | null;
      strokeColor?: RGBA;
      strokeWidth?: number;
      roundRadius?: number;
    },
  ): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [vx, vy] of verts) {
      if (vx < minX) minX = vx;
      if (vy < minY) minY = vy;
      if (vx > maxX) maxX = vx;
      if (vy > maxY) maxY = vy;
    }
    const rr = opts.roundRadius ?? 0;
    const sdf = (x: number, y: number) => sdPolygon(x, y, verts) - rr;
    this.drawSDF([minX - rr, minY - rr, maxX + rr, maxY + rr], sdf, opts);
  }
}

// ============================================================================
// SDF Math Helpers
// ============================================================================

function sdCircle(x: number, y: number, cx: number, cy: number, r: number): number {
  return Math.hypot(x - cx, y - cy) - r;
}

function sdEllipse(x: number, y: number, cx: number, cy: number, rx: number, ry: number, angle = 0): number {
  let dx = x - cx;
  let dy = y - cy;
  if (angle !== 0) {
    const c = Math.cos(-angle);
    const s = Math.sin(-angle);
    const tx = dx * c - dy * s;
    const ty = dx * s + dy * c;
    dx = tx;
    dy = ty;
  }
  const ex = dx / rx;
  const ey = dy / ry;
  const k0 = Math.hypot(ex, ey);
  if (k0 < 1e-6) return -Math.min(rx, ry);
  const k1 = Math.hypot(ex / rx, ey / ry);
  return (k0 * (k0 - 1)) / k1;
}

function sdCapsule(
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r1: number,
  r2 = r1,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 1e-6 ? clamp(((x - ax) * vx + (y - ay) * vy) / len2, 0, 1) : 0;
  return Math.hypot(x - (ax + vx * t), y - (ay + vy * t)) - lerp(r1, r2, t);
}

function sdRoundBox(
  x: number,
  y: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  r: number,
  angle = 0,
): number {
  let dx = x - cx;
  let dy = y - cy;
  if (angle !== 0) {
    const c = Math.cos(-angle);
    const s = Math.sin(-angle);
    const tx = dx * c - dy * s;
    const ty = dx * s + dy * c;
    dx = tx;
    dy = ty;
  }
  const qx = Math.abs(dx) - (hx - r);
  const qy = Math.abs(dy) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdPolygon(px: number, py: number, v: [number, number][]): number {
  const n = v.length;
  let d = Infinity;
  let s = 1;
  for (let i = 0, j = n - 1; i < n; j = i, i++) {
    const ex = v[j][0] - v[i][0];
    const ey = v[j][1] - v[i][1];
    const wx = px - v[i][0];
    const wy = py - v[i][1];
    const b = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey + 1e-12), 0, 1);
    const bx = wx - ex * b;
    const by = wy - ey * b;
    const dist2 = bx * bx + by * by;
    if (dist2 < d) d = dist2;
    const c1 = py >= v[i][1];
    const c2 = py < v[j][1];
    const c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) {
      s = -s;
    }
  }
  return s * Math.sqrt(d);
}

function rotPt(x: number, y: number, cx: number, cy: number, angle: number): [number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

// ============================================================================
// Scene Palette
// ============================================================================

const INK = hex("#221518");
const INK_SOFT = hex("#3A2424");

// ============================================================================
// Layer 1: Cozy Morning Bedroom Background + Sunbeam + Wooden Table
// ============================================================================

function drawBackground(cv: Canvas, rng: () => number): void {
  // Deep cozy twilight-indigo wall transitioning softly to morning warmth on right
  const wallTL = hex("#1A2742");
  const wallBL = hex("#26385B");
  const wallTR = hex("#354A6E");
  const wallBR = hex("#3D4E6D");

  for (let y = 0; y < 745; y++) {
    const ty = y / 745;
    for (let x = 0; x < WIDTH; x++) {
      const tx = x / WIDTH;
      const top = mixColor(wallTL, wallTR, tx);
      const bot = mixColor(wallBL, wallBR, tx);
      const c = mixColor(top, bot, ty);
      // Subtle wallpaper vertical soft stripe texture
      const stripe = Math.sin(x * 0.085) * 0.5 + 0.5;
      const lum = lerp(-4, 4, stripe);
      // Warm morning glow from upper right
      const glowD = Math.hypot((x - 860) / 560, (y - 160) / 480);
      const glow = Math.pow(clamp(1 - glowD, 0, 1), 2.1);
      const r = clamp(c.r + lum + glow * 85, 0, 255);
      const g = clamp(c.g + lum + glow * 64, 0, 255);
      const b = clamp(c.b + lum + glow * 26, 0, 255);
      cv.blendPixel(x, y, r, g, b, 1);
    }
  }

  // Subtle sunlit window frame glow in top-right corner (clean, out-of-focus hint)
  cv.drawSDF(
    [760, -20, 1050, 290],
    (x, y) => sdRoundBox(x, y, 955, 95, 130, 145, 16, -0.06),
    {
      fill: (x, y) => {
        const t = clamp((y + 20) / 260, 0, 1);
        return mixColor(hex("#FFF4C2", 0.34), hex("#FFD57A", 0.14), t);
      },
    },
  );
  // Subtle window mullion bars
  cv.drawQuadStroke(820, 95, 930, 88, 1030, 80, 10, 10, hex("#2A3B5D", 0.32), 16);
  cv.drawQuadStroke(942, -10, 936, 110, 928, 250, 10, 10, hex("#2A3B5D", 0.32), 16);

  // Diagonal warm golden morning sunbeam sweeping from top-right onto the sleeping cat
  for (let y = 0; y < 860; y++) {
    for (let x = 300; x < WIDTH; x++) {
      // Beam centered along line from (920, 0) to (520, 820)
      const beamCenter = 920 - y * 0.45;
      const beamHalfW = 120 + y * 0.24;
      const dist = Math.abs(x - beamCenter) / beamHalfW;
      if (dist < 1.3) {
        const edge = 1 - smoothstep(0.45, 1.25, dist);
        const fadeY = 1 - smoothstep(660, 860, y);
        const alpha = edge * fadeY * 0.14;
        if (alpha > 0.002) {
          cv.addPixel(x, y, 255, 224, 138, alpha);
        }
      }
    }
  }

  // Subtle baseboard molding behind the table
  for (let y = 710; y < 745; y++) {
    const shade = y < 717 ? hex("#4A5D80") : hex("#2A3957");
    for (let x = 0; x < WIDTH; x++) {
      cv.blendPixel(x, y, shade.r, shade.g, shade.b, 1);
    }
  }
  // Molding top ink line
  for (let y = 708; y <= 711; y++) {
    for (let x = 0; x < WIDTH; x++) {
      cv.blendPixel(x, y, INK.r, INK.g, INK.b, 0.45);
    }
  }

  // Warm wooden bedside table / countertop surface
  const woodTop = hex("#8F5A34");
  const woodMid = hex("#764624");
  const woodFront = hex("#4E2B15");

  for (let y = 740; y < HEIGHT; y++) {
    const isFront = y >= 948;
    const t = isFront ? (y - 948) / (HEIGHT - 948) : (y - 740) / 208;
    for (let x = 0; x < WIDTH; x++) {
      const grain =
        Math.sin(y * 0.24 + Math.sin(x * 0.012) * 3.5) * 0.5 +
        Math.sin(y * 0.65 + x * 0.006) * 0.25;
      let c = isFront ? mixColor(woodFront, hex("#361C0D"), t) : mixColor(woodTop, woodMid, t);
      // Sunbeam highlight on right side of table
      const sunX = clamp(1 - Math.abs(x - 700) / 420, 0, 1);
      const sunLift = isFront ? 0 : sunX * sunX * 26;
      const gShift = grain * 7;
      cv.blendPixel(
        x,
        y,
        clamp(c.r + gShift + sunLift, 0, 255),
        clamp(c.g + gShift * 0.7 + sunLift * 0.85, 0, 255),
        clamp(c.b + gShift * 0.4 + sunLift * 0.45, 0, 255),
        1,
      );
    }
  }
  // Table back edge & front bevel lines
  for (let x = 0; x < WIDTH; x++) {
    for (let dy = -2; dy <= 2; dy++) {
      cv.blendPixel(x, 740 + dy, INK.r, INK.g, INK.b, 0.85);
      cv.blendPixel(x, 948 + dy, INK.r, INK.g, INK.b, 0.75);
    }
    cv.blendPixel(x, 944, 210, 152, 98, 0.35);
    cv.blendPixel(x, 945, 210, 152, 98, 0.25);
  }

  // Soft floating golden dust motes in the sunbeam
  for (let i = 0; i < 24; i++) {
    const my = 70 + rng() * 540;
    const center = 920 - my * 0.45;
    const mx = center + (rng() - 0.5) * 260;
    const mr = 2 + rng() * 4.5;
    const a = 0.2 + rng() * 0.35;
    cv.drawSDF([mx - mr - 4, my - mr - 4, mx + mr + 4, my + mr + 4], (x, y) => sdCircle(x, y, mx, my, mr), {
      fill: (x, y, d) => rgb(255, 240, 180, a * smoothstep(0, -mr, d)),
      aa: 2.5,
    });
  }
}

// ============================================================================
// Layer 2: Plush Deep-Teal Cat Pillow (Sinking Under Chonky Cat Weight)
// ============================================================================

function drawPillow(cv: Canvas): void {
  // Cast shadow on tabletop under pillow
  cv.drawSDF(
    [415, 780, 1015, 925],
    (x, y) => sdEllipse(x, y, 718, 856, 275, 56, 0.02),
    {
      fill: (x, y, d) => {
        const s = smoothstep(10, -40, d);
        return rgb(24, 14, 10, s * 0.48);
      },
      aa: 18,
    },
  );

  // Plush pillow SDF: wide squishy cushion deeply indented under heavy chonky cat
  const pillowSdf = (x: number, y: number): number => {
    const dMain = sdEllipse(x, y, 718, 762, 266, 98, 0.01);
    const dLeftPuff = sdCircle(x, y, 496, 756, 84);
    const dRightPuff = sdCircle(x, y, 932, 750, 88);
    let d = smin(dMain, dLeftPuff, 44);
    d = smin(d, dRightPuff, 44);
    // Deep top sag where heavy sleepy cat sinks in
    const dent = sdEllipse(x, y, 715, 640, 178, 44, 0.01);
    d = smax(d, -dent, 34);
    return d;
  };

  const tealHi = hex("#3D92A8");
  const tealMid = hex("#246880");
  const tealLo = hex("#133D50");
  const tealWarm = hex("#58AEB8");

  cv.drawSDF([395, 625, 1024, 900], pillowSdf, {
    fill: (x, y, d) => {
      const ty = clamp((y - 660) / 205, 0, 1);
      let c = mixColor(tealHi, tealMid, smoothstep(0.0, 0.55, ty));
      c = mixColor(c, tealLo, smoothstep(0.55, 1.0, ty));
      // Warm sunlit top-right highlight
      const sun = clamp(1 - Math.hypot((x - 880) / 180, (y - 680) / 90), 0, 1);
      c = mixColor(c, tealWarm, sun * 0.55);
      // Deep AO shadow in the center sag under the cat
      const catAO = clamp(1 - Math.hypot((x - 715) / 195, (y - 712) / 56), 0, 1);
      c = mixColor(c, hex("#0C2736"), catAO * 0.76);
      // Soft pillow rim shading
      const rim = smoothstep(-24, 0, d);
      c = mixColor(c, tealLo, rim * 0.36);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6.5,
  });

  // Pillow piping / squish crease folds on left & right puffs
  cv.drawQuadStroke(448, 764, 488, 782, 534, 788, 5, 2.5, hex("#0F3140", 0.72), 20);
  cv.drawQuadStroke(462, 742, 494, 756, 524, 762, 3.5, 2, hex("#68BFD0", 0.38), 16);
  cv.drawQuadStroke(976, 752, 938, 776, 892, 782, 5, 2.5, hex("#0F3140", 0.72), 20);
  cv.drawQuadStroke(960, 732, 930, 748, 900, 754, 3.5, 2, hex("#68BFD0", 0.38), 16);

  // Subtle quilted stitch button dimples on front of pillow
  for (const bx of [570, 718, 862]) {
    cv.drawSDF([bx - 16, 804, bx + 16, 834], (x, y) => sdCircle(x, y, bx, 818, 8.5), {
      fill: () => hex("#164357"),
      strokeColor: INK_SOFT,
      strokeWidth: 3.5,
    });
    cv.drawSDF([bx - 8, 808, bx + 8, 824], (x, y) => sdCircle(x, y, bx - 2, 815, 3.2), {
      fill: () => hex("#6CC0D0", 0.75),
    });
  }
}

// ============================================================================
// Layer 3: World's Most Useless Alarm Clock (Left — Full Apocalyptic Meltdown!)
// ============================================================================

// Clock transform center & tilt (leaning aggressively toward the cat!)
const CLK_CX = 228;
const CLK_CY = 612;
const CLK_TILT = 0.24; // radians clockwise lean toward the cat!

function toClockLocal(x: number, y: number): [number, number] {
  const dx = x - CLK_CX;
  const dy = y - CLK_CY;
  const c = Math.cos(-CLK_TILT);
  const s = Math.sin(-CLK_TILT);
  return [dx * c - dy * s, dx * s + dy * c];
}

function fromClockLocal(lx: number, ly: number): [number, number] {
  const c = Math.cos(CLK_TILT);
  const s = Math.sin(CLK_TILT);
  return [CLK_CX + lx * c - ly * s, CLK_CY + lx * s + ly * c];
}

function drawClockShadowAndBounce(cv: Canvas): void {
  // Cast shadow on wooden table showing the clock has LEAPT wildly off the surface!
  cv.drawSDF(
    [52, 780, 396, 868],
    (x, y) => sdEllipse(x, y, 218, 822, 136, 26, 0),
    {
      fill: (x, y, d) => rgb(24, 12, 8, smoothstep(8, -22, d) * 0.48),
      aa: 14,
    },
  );

  // Comic bounce dust puffs under its kicking feet
  const puffs: [number, number, number][] = [
    [114, 798, 22],
    [142, 806, 16],
    [276, 808, 21],
    [304, 800, 15],
  ];
  for (const [px, py, pr] of puffs) {
    cv.drawSDF([px - pr - 6, py - pr - 6, px + pr + 6, py + pr + 6], (x, y) => sdCircle(x, y, px, py, pr), {
      fill: (x, y, d) => rgb(255, 240, 210, smoothstep(4, -pr, d) * 0.44),
      aa: 4,
    });
  }

  // Upward bounce motion lines under clock feet
  cv.drawQuadStroke(138, 796, 128, 770, 138, 742, 5, 1.5, hex("#FFE596", 0.85), 16);
  cv.drawQuadStroke(158, 800, 150, 780, 158, 758, 3.8, 1.2, hex("#FFE596", 0.65), 16);
  cv.drawQuadStroke(268, 798, 276, 772, 266, 744, 5, 1.5, hex("#FFE596", 0.85), 16);
  cv.drawQuadStroke(288, 802, 296, 782, 286, 760, 3.8, 1.2, hex("#FFE596", 0.65), 16);

  // Vibrating rattle lines tightly hugging left & lower-right casing!
  const drawRattleArc = (r: number, a0: number, a1: number, w: number, col: RGBA) => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const a = lerp(a0, a1, t);
      const [wx, wy] = fromClockLocal(Math.cos(a) * r, Math.sin(a) * r * 1.04);
      pts.push([wx, wy, w * (0.25 + 0.75 * Math.sin(t * Math.PI))]);
    }
    cv.drawPolyline(pts, col);
  };
  drawRattleArc(146, 2.35, 3.35, 6.5, hex("#FFE680", 0.85));
  drawRattleArc(162, 2.52, 3.22, 4.5, hex("#FFA64D", 0.7));
  drawRattleArc(146, 0.28, 0.92, 6, hex("#FFE680", 0.75));
}

function drawClockPoppedSpringAndGear(cv: Canvas): void {
  // Bent metal spring bursting frantically out the left side of the clock!
  const springPts: [number, number, number][] = [];
  const coils = 5;
  const totalPts = 64;
  for (let i = 0; i <= totalPts; i++) {
    const t = i / totalPts;
    const baseLx = -114 - t * 88;
    const baseLy = -18 - Math.sin(t * Math.PI * 0.75) * 56;
    const coilAngle = t * coils * Math.PI * 2;
    const amp = 13 + t * 8;
    const lx = baseLx + Math.cos(coilAngle) * 7;
    const ly = baseLy + Math.sin(coilAngle) * amp;
    const [wx, wy] = fromClockLocal(lx, ly);
    springPts.push([wx, wy, 5.5]);
  }
  const outlinePts: [number, number, number][] = springPts.map(([x, y, w]) => [x, y, w + 6]);
  cv.drawPolyline(outlinePts, INK);
  cv.drawPolyline(springPts, hex("#DCE2EE"));

  // Flying brass cogwheel popped out near the spring tip!
  const [gx, gy] = fromClockLocal(-210, -76);
  const gearSdf = (x: number, y: number): number => {
    const dx = x - gx;
    const dy = y - gy;
    const dist = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx) + 0.35;
    const teeth = Math.cos(ang * 8) * 5.2;
    const outer = dist - (22 + clamp(teeth, -3.5, 4.5));
    const hole = 7.5 - dist;
    return Math.max(outer, hole);
  };
  cv.drawSDF([gx - 35, gy - 35, gx + 35, gy + 35], gearSdf, {
    fill: (x, y) => {
      const t = clamp((y - (gy - 22)) / 44, 0, 1);
      return mixColor(hex("#FFE07D"), hex("#C9831B"), t);
    },
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Second tiny flying brass screw/nut popping higher left!
  const [nx, ny] = fromClockLocal(-174, -142);
  cv.drawSDF([nx - 18, ny - 18, nx + 18, ny + 18], (x, y) => {
    const d = sdCircle(x, y, nx, ny, 10);
    return Math.max(d, 4 - Math.hypot(x - nx, y - ny));
  }, {
    fill: () => hex("#FFD666"),
    strokeColor: INK,
    strokeWidth: 3.5,
  });
}

function drawClock(cv: Canvas): void {
  drawClockShadowAndBounce(cv);
  drawClockPoppedSpringAndGear(cv);

  // Brass kicking feet (frantic splayed bounce pose!)
  const drawBrassFoot = (lx0: number, ly0: number, lx1: number, ly1: number) => {
    const [ax, ay] = fromClockLocal(lx0, ly0);
    const [bx, by] = fromClockLocal(lx1, ly1);
    cv.drawSDF(
      [Math.min(ax, bx) - 36, Math.min(ay, by) - 36, Math.max(ax, bx) + 36, Math.max(ay, by) + 36],
      (x, y) => {
        const stem = sdCapsule(x, y, ax, ay, bx, by, 14, 16);
        const ball = sdCircle(x, y, bx, by, 21);
        return smin(stem, ball, 6);
      },
      {
        fill: (x, y) => {
          const t = clamp((y - Math.min(ay, by) + 15) / 65, 0, 1);
          return mixColor(hex("#FFE37E"), hex("#B87314"), t);
        },
        strokeColor: INK,
        strokeWidth: 5.5,
      },
    );
  };
  drawBrassFoot(-72, 108, -108, 154);
  drawBrassFoot(74, 106, 114, 148);

  // Twin brass bells (WIDE apart so BOTH bells are 100% unmistakable!)
  const drawBell = (
    bellLx: number,
    bellLy: number,
    bellAng: number,
    alpha: number,
    withStroke: boolean,
    squishY = 1,
  ) => {
    const [bx, by] = fromClockLocal(bellLx, bellLy);
    const totalAng = CLK_TILT + bellAng;
    const bellSdf = (x: number, y: number): number => {
      const dx = x - bx;
      const dy = y - by;
      const c = Math.cos(-totalAng);
      const s = Math.sin(-totalAng);
      const lx = dx * c - dy * s;
      const ly = (dx * s + dy * c) / squishY;
      const dome = sdEllipse(lx, ly, 0, 8, 56, 48, 0);
      const cut = ly - 10;
      const rim = sdRoundBox(lx, ly, 0, 10, 60, 8.5, 6, 0);
      return Math.min(smax(dome, cut, 5), rim);
    };
    cv.drawSDF([bx - 82, by - 82, bx + 82, by + 82], bellSdf, {
      fill: (x, y) => {
        const dx = x - bx;
        const dy = y - by;
        const c = Math.cos(-totalAng);
        const s = Math.sin(-totalAng);
        const lx = dx * c - dy * s;
        const ly = dx * s + dy * c;
        const hi = clamp(1 - Math.hypot((lx + 18) / 28, (ly + 20) / 24), 0, 1);
        const shade = clamp((lx + 45) / 100, 0, 1);
        let col = mixColor(hex("#FFDC66"), hex("#D48A18"), shade);
        col = mixColor(col, hex("#FFF8CF"), hi * 0.82);
        return { ...col, a: alpha };
      },
      strokeColor: withStroke ? { ...INK, a: alpha } : undefined,
      strokeWidth: withStroke ? 5.5 : 0,
    });
  };

  // Left bell vibrating double-exposure ghosts!
  drawBell(-122, -114, -0.88, 0.24, false);
  drawBell(-86, -134, -0.56, 0.24, false);

  // Bell stems
  const drawStem = (lx0: number, ly0: number, lx1: number, ly1: number) => {
    const [ax, ay] = fromClockLocal(lx0, ly0);
    const [bx, by] = fromClockLocal(lx1, ly1);
    cv.drawSDF(
      [Math.min(ax, bx) - 20, Math.min(ay, by) - 20, Math.max(ax, bx) + 20, Math.max(ay, by) + 20],
      (x, y) => sdCapsule(x, y, ax, ay, bx, by, 8.5, 8.5),
      {
        fill: () => hex("#D89422"),
        strokeColor: INK,
        strokeWidth: 4.5,
      },
    );
  };
  drawStem(-74, -92, -104, -120);
  drawStem(80, -86, 114, -108);

  // Center brass snooze plunger button (pressed DOWN under the cat's giant lazy paw!)
  const [px1, py1] = fromClockLocal(0, -142);
  cv.drawSDF([px1 - 52, py1 - 32, px1 + 52, py1 + 55], (x, y) => {
    const [lx, ly] = toClockLocal(x, y);
    const stem = sdCapsule(lx, ly, 0, -108, 0, -134, 11, 11);
    const cap = sdRoundBox(lx, ly, 0, -138, 34, 10, 8, 0);
    return smin(stem, cap, 3);
  }, {
    fill: (x, y) => {
      const [lx] = toClockLocal(x, y);
      return mixColor(hex("#FFF099"), hex("#B87314"), clamp((lx + 32) / 64, 0, 1));
    },
    strokeColor: INK,
    strokeWidth: 5,
  });

  // Frantic vibrating clapper hammer blur slamming the free left bell!
  const [hbX, hbY] = fromClockLocal(-14, -112);
  for (const ang of [-0.52, -0.32, -0.14]) {
    const [hx, hy] = fromClockLocal(-14 + Math.sin(ang) * 70, -112 - Math.cos(ang) * 70);
    cv.drawQuadStroke(hbX, hbY, (hbX + hx) * 0.5, (hbY + hy) * 0.5, hx, hy, 5, 5, hex("#FFE898", 0.35), 10);
    cv.drawSDF([hx - 14, hy - 14, hx + 14, hy + 14], (x, y) => sdCircle(x, y, hx, hy, 9.5), {
      fill: () => hex("#FFD95C", 0.45),
    });
  }
  const [hMainX, hMainY] = fromClockLocal(-56, -162);
  cv.drawQuadStroke(hbX, hbY, (hbX + hMainX) * 0.5, (hbY + hMainY) * 0.5, hMainX, hMainY, 10.5, 9.5, INK, 10);
  cv.drawQuadStroke(hbX, hbY, (hbX + hMainX) * 0.5, (hbY + hMainY) * 0.5, hMainX, hMainY, 5.2, 4.5, hex("#FFE07D"), 10);
  cv.drawSDF([hMainX - 18, hMainY - 18, hMainX + 18, hMainY + 18], (x, y) => sdCircle(x, y, hMainX, hMainY, 12.5), {
    fill: () => hex("#FFF1A8"),
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Left bell (ringing violently!) & Right bell (clearly visible wide right, muffled under the cat's paw!)
  drawBell(-98, -126, -0.7, 1, true, 1.0);
  drawBell(102, -114, 0.72, 1, true, 0.92);

  // Clock Outer Red Casing (dynamic squash-and-stretch shout bulge!)
  const bodySdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    const bulge = 1 + 0.055 * Math.sin((ly + 20) * 0.024);
    return sdEllipse(lx / bulge, ly, 0, 0, 128, 134, 0);
  };

  cv.drawSDF([CLK_CX - 165, CLK_CY - 168, CLK_CX + 165, CLK_CY + 168], bodySdf, {
    fill: (x, y, d) => {
      const [lx, ly] = toClockLocal(x, y);
      const hi = clamp(1 - Math.hypot((lx + 42) / 92, (ly + 52) / 92), 0, 1);
      const shade = clamp((lx + 90) / 220 + (ly + 40) / 300, 0, 1);
      let c = mixColor(hex("#FF3B30"), hex("#B8141A"), smoothstep(0.15, 0.95, shade));
      c = mixColor(c, hex("#FF8B7A"), hi * 0.54);
      // Warm rim highlight along upper-right red casing edge
      const rimGlow = smoothstep(-10, -2, d) * clamp(1 - Math.hypot((lx - 70) / 90, (ly + 65) / 90), 0, 1);
      c = mixColor(c, hex("#FFB58A"), rimGlow * 0.45);
      const rim = smoothstep(-14, 0, d);
      c = mixColor(c, hex("#7D0B10"), rim * 0.45);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7.5,
  });

  // Inner Brass Bezel Ring
  const bezelSdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    return sdEllipse(lx, ly, 6, 2, 108, 114, 0);
  };
  cv.drawSDF([CLK_CX - 135, CLK_CY - 140, CLK_CX + 135, CLK_CY + 140], bezelSdf, {
    fill: (x, y) => {
      const [lx, ly] = toClockLocal(x, y);
      const t = clamp((lx + ly + 160) / 320, 0, 1);
      return mixColor(hex("#FFF0A6"), hex("#B87414"), t);
    },
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Cream Clock Dial Face (NO DIGITS / NO TEXT — pure radial tick marks + 3/4 rightward screaming face!)
  const dialSdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    return sdEllipse(lx, ly, 7, 2, 96, 102, 0);
  };
  cv.drawSDF([CLK_CX - 120, CLK_CY - 125, CLK_CX + 120, CLK_CY + 125], dialSdf, {
    fill: (x, y, d) => {
      const [lx, ly] = toClockLocal(x, y);
      // Crimson flush of desperate overexertion around upper forehead & cheeks
      const flush = clamp(1 - Math.hypot((lx - 10) / 95, (ly + 16) / 86), 0, 1);
      let c = mixColor(hex("#FFFDF2"), hex("#F4E4C8"), clamp((ly + 90) / 190, 0, 1));
      c = mixColor(c, hex("#FFC4B8"), (1 - flush) * 0.48);
      // Subtle glossy vintage glass reflection arc across upper-left dial
      const glassBand = Math.abs((lx + ly * 0.72) + 56);
      if (glassBand < 16 && ly < 20) {
        c = mixColor(c, hex("#FFFFFF"), (1 - glassBand / 16) * 0.24);
      }
      const bevel = smoothstep(-10, 0, d);
      c = mixColor(c, hex("#CFA886"), bevel * 0.55);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Clean 12 radial tick marks around dial perimeter (ZERO numbers!)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const major = i % 3 === 0;
    const r0 = major ? 78 : 84;
    const r1 = 91;
    const [ax, ay] = fromClockLocal(7 + Math.cos(a) * r0, 2 + Math.sin(a) * r0 * 1.05);
    const [bx, by] = fromClockLocal(7 + Math.cos(a) * r1, 2 + Math.sin(a) * r1 * 1.05);
    cv.drawQuadStroke(ax, ay, (ax + bx) * 0.5, (ay + by) * 0.5, bx, by, major ? 6 : 3.5, major ? 6 : 3.5, INK_SOFT, 6);
  }

  // --- SCREAMING CLOCK FACE (Turned 3/4 RIGHTWARD screaming straight at the sleeping cat!) ---

  // 1. Enormous wide-open screaming mouth angled toward the cat
  const mouthSdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    const d1 = sdEllipse(lx, ly, 16, 40, 56, 40, -0.1);
    const d2 = sdEllipse(lx, ly, 38, 30, 34, 30, 0.14);
    return smin(d1, d2, 16);
  };
  cv.drawSDF([CLK_CX - 90, CLK_CY - 35, CLK_CX + 115, CLK_CY + 115], mouthSdf, {
    fill: (x, y) => {
      const [lx, ly] = toClockLocal(x, y);
      let c = mixColor(hex("#5E0B1A"), hex("#26020A"), clamp((lx + 15) / 85, 0, 1));
      // Rolling pink tongue at bottom of screaming mouth
      const tongueD = sdEllipse(lx, ly, 18, 66, 44, 27, -0.1);
      if (tongueD < 0) {
        c = mixColor(hex("#FF6E80"), hex("#D6354E"), clamp((ly - 46) / 34, 0, 1));
        if (Math.abs(lx - 20) < 2.2 && ly > 50) {
          c = hex("#B5243C");
        }
      }
      // Shaking little uvula in back of throat
      const uvulaD = sdCapsule(lx, ly, 20, 10, 24, 26, 4.8, 7.2);
      if (uvulaD < 0) {
        c = hex("#EC5066");
      }
      // Upper white teeth
      const topTeeth = sdRoundBox(lx, ly, 22, 4, 42, 10, 5, -0.1);
      if (topTeeth < 0 && ly < 14) {
        c = hex("#FFFDF7");
      }
      // Lower white teeth hint on right edge
      const botTeeth = sdRoundBox(lx, ly, 26, 79, 28, 7, 4, -0.1);
      if (botTeeth < 0 && ly > 72) {
        c = hex("#FFFDF7");
      }
      return c;
    },
    strokeColor: INK,
    strokeWidth: 5,
  });

  // 2. Huge mismatched bulging bloodshot eyes staring HARD RIGHT at the cat!
  const drawClockEye = (elx: number, ely: number, rx: number, ry: number, plx: number, ply: number, pr: number) => {
    const [ex, ey] = fromClockLocal(elx, ely);
    cv.drawSDF([ex - rx - 14, ey - ry - 14, ex + rx + 14, ey + ry + 14], (x, y) => {
      const [lx, ly] = toClockLocal(x, y);
      return sdEllipse(lx, ly, elx, ely, rx, ry, 0);
    }, {
      fill: (x, y, d) => {
        const [lx, ly] = toClockLocal(x, y);
        let c = hex("#FFFFFF");
        const edge = smoothstep(-8, 0, d);
        c = mixColor(c, hex("#FFBBBB"), edge * 0.78);
        // Tiny crazed pinned pupil staring rightward at the cat
        const pd = sdCircle(lx, ly, plx, ply, pr);
        if (pd < 1.2) {
          c = mixColor(c, INK, clamp(0.5 - pd / 1.4, 0, 1));
        }
        // Crisp glossy highlight dot
        const sd = sdCircle(lx, ly, plx - 3, ply - 3.5, 3);
        if (sd < 1) {
          c = mixColor(c, hex("#FFFFFF"), clamp(0.5 - sd, 0, 1));
        }
        return c;
      },
      strokeColor: INK,
      strokeWidth: 5,
    });
    // Jagged bloodshot red veins inside eye
    const [v0x, v0y] = fromClockLocal(elx - rx * 0.82, ely + 3);
    const [v1x, v1y] = fromClockLocal(elx - rx * 0.42, ely - 3);
    const [v2x, v2y] = fromClockLocal(elx - rx * 0.22, ely + 4);
    cv.drawPolyline([[v0x, v0y, 2.3], [v1x, v1y, 2.0], [v2x, v2y, 1.5]], hex("#E62222", 0.85));
  };

  drawClockEye(-14, -28, 25, 29, -1, -26, 7.6);
  drawClockEye(44, -27, 20, 24, 53, -25, 6.8);

  // 3. Furious Clock-Hand Eyebrows arched CLEANLY ABOVE the eyes (no overlap obscuring sclera!)
  const [pinX, pinY] = fromClockLocal(19, -30);
  const [browLX, browLY] = fromClockLocal(-54, -68);
  const [browRX, browRY] = fromClockLocal(74, -64);
  const [midLX, midLY] = fromClockLocal(-18, -60);
  const [midRX, midRY] = fromClockLocal(48, -56);
  cv.drawQuadStroke(pinX, pinY, midLX, midLY, browLX, browLY, 9.5, 13.5, INK, 18);
  cv.drawQuadStroke(pinX, pinY, midRX, midRY, browRX, browRY, 9.5, 12.5, INK, 18);
  // Brass center pin between furrowed brows
  cv.drawSDF([pinX - 14, pinY - 14, pinX + 14, pinY + 14], (x, y) => sdCircle(x, y, pinX, pinY, 8), {
    fill: () => hex("#FFD95C"),
    strokeColor: INK,
    strokeWidth: 3.5,
  });

  // 4. Flying cartoon sweat drops off the straining red clock!
  const drawSweatDrop = (lx: number, ly: number, ang: number, sz: number) => {
    const [sx, sy] = fromClockLocal(lx, ly);
    const ta = CLK_TILT + ang;
    cv.drawSDF([sx - sz * 2, sy - sz * 2, sx + sz * 2, sy + sz * 2], (x, y) => {
      const dx = x - sx;
      const dy = y - sy;
      const c = Math.cos(-ta);
      const s = Math.sin(-ta);
      const u = dx * c - dy * s;
      const v = dx * s + dy * c;
      return smin(sdCircle(u, v, 0, sz * 0.35, sz * 0.55), sdCapsule(u, v, 0, -sz * 0.85, 0, sz * 0.3, sz * 0.12, sz * 0.52), 2);
    }, {
      fill: (x, y) => {
        const t = clamp((y - (sy - sz)) / (sz * 2), 0, 1);
        return mixColor(hex("#D4F6FF"), hex("#4EB8E8"), t);
      },
      strokeColor: INK,
      strokeWidth: 3.5,
    });
  };
  drawSweatDrop(-152, -62, -0.78, 16);
  drawSweatDrop(-164, -14, -1.12, 12);
  drawSweatDrop(-146, -168, -0.5, 14);
}

// ============================================================================
// Layer 3B: Clock's Desperate Little Cartoon Arm Trying to Push Up Cat's Paw!
// (Drawn AFTER cat's paw so the little straining gloved hand presses right under the forearm!)
// ============================================================================

function drawClockStrainingArm(cv: Canvas): void {
  const [shX, shY] = fromClockLocal(118, 30);
  const [elbX, elbY] = [408, 616];
  const [handX, handY] = [428, 566];

  // Bending straining rubber-hose arm
  cv.drawQuadStroke(shX, shY, elbX, elbY, handX, handY, 24, 20, INK, 20);
  cv.drawQuadStroke(shX, shY, elbX, elbY, handX, handY, 13, 10, hex("#E63229"), 20);

  // Brass wrist cuff ring
  cv.drawSDF([handX - 24, handY - 6, handX + 18, handY + 28], (x, y) =>
    sdEllipse(x, y, handX - 5, handY + 12, 14, 7.5, -0.35), {
    fill: () => hex("#FFD95C"),
    strokeColor: INK,
    strokeWidth: 4,
  });

  // Straining little white cartoon glove pushing UP against the underside of the cat's giant limp arm!
  const gloveSdf = (x: number, y: number): number => {
    const palm = sdEllipse(x, y, handX, handY, 24, 17, -0.35);
    const f1 = sdCircle(x, y, handX - 18, handY - 12, 9.5);
    const f2 = sdCircle(x, y, handX - 4, handY - 18, 9.5);
    const f3 = sdCircle(x, y, handX + 12, handY - 17, 9.5);
    const thumb = sdCircle(x, y, handX + 22, handY - 4, 9);
    let d = smin(palm, f1, 5);
    d = smin(d, f2, 5);
    d = smin(d, f3, 5);
    d = smin(d, thumb, 5);
    return d;
  };
  cv.drawSDF([handX - 42, handY - 40, handX + 42, handY + 34], gloveSdf, {
    fill: (x, y) => mixColor(hex("#FFFDF8"), hex("#D6DCE8"), clamp((y - (handY - 20)) / 42, 0, 1)),
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Crisp knuckle/finger crease lines inside the straining glove
  cv.drawQuadStroke(handX - 11, handY - 15, handX - 8, handY - 7, handX - 6, handY - 2, 3, 2, INK_SOFT, 6);
  cv.drawQuadStroke(handX + 4, handY - 16, handX + 6, handY - 8, handX + 7, handY - 2, 3, 2, INK_SOFT, 6);

  // Little trembling effort lines around the straining elbow + tiny sweat drop!
  cv.drawQuadStroke(434, 608, 444, 618, 438, 632, 4.2, 2, hex("#FFE680", 0.92), 8);
  cv.drawQuadStroke(448, 602, 458, 616, 450, 634, 3.6, 1.8, hex("#FFE680", 0.74), 8);
}

// ============================================================================
// Layer 4: Explosive Acoustic Shockwaves & Musical Chaos (ZERO TEXT!)
// ============================================================================

function drawShockwaves(cv: Canvas): void {
  // Dramatic wide-open sonic blast roaring cleanly ABOVE the cat's arm straight into its flattened left ear!
  const originX = 310;
  const originY = 474;

  const arcs: { r: number; a0: number; a1: number; w: number; col: RGBA; glow: RGBA }[] = [
    { r: 84, a0: -0.82, a1: -0.06, w: 10.5, col: hex("#FFF6B3"), glow: hex("#FF8A2B", 0.55) },
    { r: 136, a0: -0.76, a1: -0.08, w: 12.5, col: hex("#FFD64A"), glow: hex("#FF6B2B", 0.5) },
    { r: 192, a0: -0.68, a1: -0.10, w: 11, col: hex("#FFA136", 0.96), glow: hex("#FF5226", 0.42) },
    { r: 244, a0: -0.58, a1: -0.12, w: 8.5, col: hex("#FFE382", 0.85), glow: hex("#FF6B2B", 0.3) },
  ];

  for (const arc of arcs) {
    const pts: [number, number, number][] = [];
    const inkPts: [number, number, number][] = [];
    const glowPts: [number, number, number][] = [];
    const segs = 28;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const ang = lerp(arc.a0, arc.a1, t);
      const wave = Math.sin(t * Math.PI * 3) * 3.2;
      const rr = arc.r + wave;
      const px = originX + Math.cos(ang) * rr;
      const py = originY + Math.sin(ang) * rr;
      const taper = Math.sin(t * Math.PI);
      const w = arc.w * (0.28 + 0.72 * taper);
      pts.push([px, py, w]);
      inkPts.push([px, py, w + 5.5]);
      glowPts.push([px, py, w + 14]);
    }
    cv.drawPolyline(glowPts, arc.glow);
    cv.drawPolyline(inkPts, { ...INK, a: 0.78 });
    cv.drawPolyline(pts, arc.col);
  }

  // Sharp comic wind-blast speed lines rushing past the cat's left ear!
  cv.drawQuadStroke(426, 368, 480, 356, 536, 354, 4.5, 1.5, hex("#FFF2B8", 0.78), 16);
  cv.drawQuadStroke(452, 412, 496, 404, 540, 404, 4.0, 1.4, hex("#FFE08A", 0.72), 16);

  // Bell-clang golden starburst spikes around the free left bell!
  const [bellX, bellY] = fromClockLocal(-104, -132);
  const burstAngles = [-2.68, -2.26, -1.82, -1.38, -3.08];
  for (let i = 0; i < burstAngles.length; i++) {
    const a = burstAngles[i];
    const r0 = 64;
    const r1 = i % 2 === 0 ? 122 : 98;
    const x0 = bellX + Math.cos(a) * r0;
    const y0 = bellY + Math.sin(a) * r0;
    const x1 = bellX + Math.cos(a) * r1;
    const y1 = bellY + Math.sin(a) * r1;
    cv.drawQuadStroke(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5, x1, y1, 12, 4, INK, 8);
    cv.drawQuadStroke(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5, x1, y1, 7, 2, hex("#FFE870"), 8);
  }

  // Stylized floating musical eighth-notes tumbling through the open blast zone (NO letters!)
  const drawMusicNote = (nx: number, ny: number, scale: number, ang: number, col: RGBA) => {
    const p = (lx: number, ly: number): [number, number] => rotPt(nx + lx * scale, ny + ly * scale, nx, ny, ang);
    const [hx, hy] = p(0, 0);
    const [sx0, sy0] = p(11, -3);
    const [sx1, sy1] = p(11, -46);
    const [fx, fy] = p(29, -30);

    cv.drawQuadStroke(sx0, sy0, (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5, sx1, sy1, 10 * scale, 9 * scale, INK, 10);
    cv.drawQuadStroke(sx1, sy1, p(26, -42)[0], p(26, -42)[1], fx, fy, 11 * scale, 6 * scale, INK, 10);
    cv.drawQuadStroke(sx0, sy0, (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5, sx1, sy1, 5.2 * scale, 4.8 * scale, col, 10);
    cv.drawQuadStroke(sx1, sy1, p(26, -42)[0], p(26, -42)[1], fx, fy, 6 * scale, 2.5 * scale, col, 10);
    cv.drawSDF([hx - 24 * scale, hy - 24 * scale, hx + 24 * scale, hy + 24 * scale], (x, y) =>
      sdEllipse(x, y, hx, hy, 14 * scale, 10.5 * scale, ang - 0.35), {
      fill: () => col,
      strokeColor: INK,
      strokeWidth: 4.2 * scale,
    });
  };

  drawMusicNote(322, 272, 0.96, -0.24, hex("#FFE46B"));
  drawMusicNote(418, 294, 0.84, 0.22, hex("#FF9B42"));
  drawMusicNote(492, 244, 0.74, -0.18, hex("#FFD257"));
  drawMusicNote(128, 308, 0.86, -0.4, hex("#FFE46B"));
}

// ============================================================================
// Layer 5: The Impossibly Sleepy Orange Tabby Cat (Center-Right)
// ============================================================================

function drawOrangeCat(cv: Canvas): void {
  const catBase = hex("#F28E2B");
  const catSun = hex("#FFB85C");
  const catShade = hex("#C25A16");
  const catStripe = hex("#AE4510");
  const catCream = hex("#FFF2DA");
  const pinkEar = hex("#F69CA4");

  // 1. Cat's Giant Liquid-Melted Loaf Body (Sunk luxuriously into the deep teal pillow)
  const bodySdf = (x: number, y: number): number => {
    const rump = sdEllipse(x, y, 804, 624, 166, 140, -0.08);
    const mid = sdEllipse(x, y, 692, 650, 162, 108, 0.07);
    const chest = sdEllipse(x, y, 588, 640, 102, 86, 0.14);
    let d = smin(rump, mid, 50);
    d = smin(d, chest, 42);
    return d;
  };

  cv.drawSDF([450, 455, 1000, 810], bodySdf, {
    fill: (x, y, d) => {
      const sun = clamp(1 - Math.hypot((x - 820) / 240, (y - 510) / 160), 0, 1);
      const bot = smoothstep(630, 770, y);
      let c = mixColor(catBase, catSun, sun * 0.74);
      c = mixColor(c, catShade, bot * 0.66);

      // Creamy soft underside belly patch
      const bellyD = sdEllipse(x, y, 668, 708, 112, 46, 0.07);
      if (bellyD < 14) {
        c = mixColor(c, catCream, smoothstep(14, -18, bellyD) * 0.88);
      }

      // Organic curved orange-tabby back stripes
      const stripeCenters = [715, 772, 830, 886];
      for (const sc of stripeCenters) {
        const curveX = sc + Math.sin((y - 495) * 0.015) * 24;
        const w = 13 + Math.sin((y - 475) * 0.02) * 5;
        const band = 1 - smoothstep(w * 0.45, w * 1.15, Math.abs(x - curveX));
        const yFade = 1 - smoothstep(575, 670, y);
        if (band * yFade > 0.01) {
          c = mixColor(c, catStripe, band * yFade * 0.8);
        }
      }

      // Soft dark ambient occlusion under the cat's head
      const headAO = clamp(1 - Math.hypot((x - 670) / 150, (y - 555) / 80), 0, 1);
      c = mixColor(c, hex("#8F3B0E"), headAO * 0.45);

      // Warm golden sunlight rim highlight along upper back contour
      const topRim = smoothstep(-14, -2, d) * smoothstep(620, 490, y) * smoothstep(660, 860, x);
      c = mixColor(c, hex("#FFE8A6"), topRim * 0.55);

      c = mixColor(c, catShade, smoothstep(-14, 0, d) * 0.25);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 2. Cat's Right Rear Paw peeking lazily at bottom-right (with contact shadow + cute toe lines!)
  cv.drawSDF([846, 738, 976, 796], (x, y) => sdEllipse(x, y, 910, 768, 54, 18, -0.1), {
    fill: (x, y, d) => rgb(14, 34, 46, smoothstep(6, -16, d) * 0.45),
    aa: 8,
  });
  cv.drawSDF([840, 690, 980, 790], (x, y) => sdEllipse(x, y, 908, 740, 56, 33, -0.18), {
    fill: (x, y, d) => {
      let c = mixColor(catSun, catCream, smoothstep(875, 938, x));
      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.22);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6,
  });
  // Cute rear paw toe crease lines
  cv.drawQuadStroke(930, 734, 942, 736, 952, 740, 4, 2.5, INK, 8);
  cv.drawQuadStroke(922, 750, 934, 752, 946, 756, 4, 2.5, INK, 8);

  // 3. THE ULTIMATE GAG — Cat's Chubby Lazy Front Paw Effortlessly Muffling the Clock's RIGHT BELL!
  // Shorter, chubbier, anatomically adorable proportion; leaves BOTH the center snooze/hammer AND the bottom rim of the right bell clearly visible!
  const [bellTopX, bellTopY] = fromClockLocal(98, -138);
  const armSdf = (x: number, y: number): number => {
    const upper = sdCapsule(x, y, 572, 626, 468, 562, 40, 34);
    const forearm = sdCapsule(x, y, 468, 562, bellTopX + 26, bellTopY + 12, 34, 31);
    const pawPad = sdEllipse(x, y, bellTopX + 2, bellTopY + 10, 44, 28, 0.28);
    const toe1 = sdCircle(x, y, bellTopX - 34, bellTopY + 14, 16);
    const toe2 = sdCircle(x, y, bellTopX - 16, bellTopY + 25, 16);
    const toe3 = sdCircle(x, y, bellTopX + 6, bellTopY + 28, 15.5);
    let d = smin(upper, forearm, 26);
    d = smin(d, pawPad, 16);
    d = smin(d, toe1, 8);
    d = smin(d, toe2, 8);
    d = smin(d, toe3, 8);
    return d;
  };

  cv.drawSDF([260, 400, 630, 690], armSdf, {
    fill: (x, y, d) => {
      const topSun = clamp(1 - (y - 430) / 210, 0, 1);
      let c = mixColor(catBase, catSun, topSun * 0.58);
      // Tabby stripes across chubby forearm
      const st = Math.sin((x + y * 0.85) * 0.072);
      if (st > 0.52 && x > bellTopX + 34) {
        c = mixColor(c, catStripe, smoothstep(0.52, 0.78, st) * 0.76);
      }
      // Creamy white sock paw tip!
      const pawDist = Math.hypot(x - (bellTopX - 4), y - (bellTopY + 12));
      if (pawDist < 64) {
        c = mixColor(c, catCream, smoothstep(64, 42, pawDist));
      }
      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.24);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6.5,
  });

  // Cute pink toe-bean peek under the snoozing/muffling paw!
  cv.drawSDF([bellTopX - 50, bellTopY + 4, bellTopX - 18, bellTopY + 32], (x, y) =>
    sdEllipse(x, y, bellTopX - 34, bellTopY + 18, 9.5, 6.8, 0.35), {
    fill: () => hex("#FF9CAA"),
    strokeColor: INK,
    strokeWidth: 3,
  });
  cv.drawSDF([bellTopX - 32, bellTopY + 14, bellTopX + 2, bellTopY + 40], (x, y) =>
    sdEllipse(x, y, bellTopX - 15, bellTopY + 28, 9.5, 6.8, 0.22), {
    fill: () => hex("#FF9CAA"),
    strokeColor: INK,
    strokeWidth: 3,
  });

  // Little downward "effortless squish/muffle" motion tick lines right above the lazy paw!
  cv.drawQuadStroke(bellTopX - 16, bellTopY - 36, bellTopX - 10, bellTopY - 26, bellTopX - 4, bellTopY - 16, 4.2, 1.8, hex("#FFF2D6", 0.82), 8);
  cv.drawQuadStroke(bellTopX + 14, bellTopY - 34, bellTopX + 16, bellTopY - 24, bellTopX + 18, bellTopY - 14, 4.2, 1.8, hex("#FFF2D6", 0.82), 8);

  // 4. Cat's Head (Positioned cleanly at headCX=676, headCY=492 — 100% UNOBSTRUCTED!)
  const headCX = 676;
  const headCY = 492;

  // Left Ear (facing the screaming clock — visibly FOLDED/BLOWN BACK by the sonic wind!)
  const leftEarVerts: [number, number][] = [
    [572, 434],
    [526, 368],
    [624, 386],
  ];
  cv.drawPolygon(leftEarVerts, {
    fill: (x, y) => mixColor(catBase, catShade, clamp((y - 375) / 85, 0, 1) * 0.35),
    strokeColor: INK,
    strokeWidth: 6.5,
    roundRadius: 12,
  });
  cv.drawPolygon(
    [
      [574, 424],
      [546, 384],
      [608, 396],
    ],
    {
      fill: () => pinkEar,
      roundRadius: 6,
    },
  );
  // Crisp wind-flutter motion flicks behind the flattened left ear!
  cv.drawQuadStroke(512, 378, 526, 366, 544, 362, 4, 1.5, hex("#FFE799", 0.85), 10);
  cv.drawQuadStroke(504, 394, 520, 384, 536, 380, 3.4, 1.2, hex("#FFE799", 0.68), 10);

  // Right Ear (cozy upright ear, tucked snugly under the cat's fluffy striped tail-earmuff!)
  const rightEarVerts: [number, number][] = [
    [720, 390],
    [786, 342],
    [804, 452],
  ];
  cv.drawPolygon(rightEarVerts, {
    fill: (x, y) => mixColor(catSun, catBase, clamp((y - 348) / 108, 0, 1)),
    strokeColor: INK,
    strokeWidth: 6.5,
    roundRadius: 12,
  });
  cv.drawPolygon(
    [
      [734, 398],
      [778, 362],
      [790, 434],
    ],
    {
      fill: () => pinkEar,
      roundRadius: 6,
    },
  );

  // Head main shape: plush round cranium + extra-squishy cheeks + wind-ruffled cheek tufts!
  const headSdf = (x: number, y: number): number => {
    const cranium = sdEllipse(x, y, headCX, headCY - 6, 134, 114, 0.06);
    const cheekL = sdEllipse(x, y, headCX - 68, headCY + 30, 74, 58, -0.1);
    const cheekR = sdEllipse(x, y, headCX + 70, headCY + 34, 74, 58, 0.14);
    const tuftL = sdEllipse(x, y, headCX - 128, headCY + 24, 24, 12, -0.35);
    const tuftR = sdEllipse(x, y, headCX + 132, headCY + 32, 22, 12, 0.3);
    let d = smin(cranium, cheekL, 30);
    d = smin(d, cheekR, 30);
    d = smin(d, tuftL, 12);
    d = smin(d, tuftR, 12);
    return d;
  };

  cv.drawSDF([500, 345, 855, 645], headSdf, {
    fill: (x, y, d) => {
      const sun = clamp(1 - Math.hypot((x - 730) / 170, (y - 410) / 130), 0, 1);
      const bot = smoothstep(525, 615, y);
      let c = mixColor(catBase, catSun, sun * 0.68);
      c = mixColor(c, catShade, bot * 0.45);

      // Soft cream muzzle & chin area
      const muzzleD = smin(
        sdEllipse(x, y, headCX - 22, headCY + 44, 46, 36, 0),
        sdEllipse(x, y, headCX + 26, headCY + 46, 46, 36, 0),
        18,
      );
      if (muzzleD < 14) {
        c = mixColor(c, catCream, smoothstep(14, -10, muzzleD) * 0.94);
      }

      // Three soft curved organic forehead tabby stripes (teardrop shapes — NOT a letter!)
      const f1 = sdCapsule(x, y, headCX - 24, headCY - 110, headCX - 28, headCY - 66, 9, 3);
      const f2 = sdCapsule(x, y, headCX + 2, headCY - 114, headCX - 2, headCY - 62, 10, 3);
      const f3 = sdCapsule(x, y, headCX + 28, headCY - 108, headCX + 22, headCY - 66, 9, 3);
      const fStripe = Math.min(f1, f2, f3);
      if (fStripe < 4) {
        c = mixColor(c, catStripe, smoothstep(4, -3, fStripe) * 0.8);
      }

      // Cheek tabby stripes on outer edges
      const csL1 = sdCapsule(x, y, headCX - 138, headCY + 14, headCX - 94, headCY + 20, 7, 2.5);
      const csL2 = sdCapsule(x, y, headCX - 134, headCY + 38, headCX - 92, headCY + 40, 6.5, 2.5);
      const csR1 = sdCapsule(x, y, headCX + 138, headCY + 18, headCX + 96, headCY + 24, 7, 2.5);
      const csR2 = sdCapsule(x, y, headCX + 132, headCY + 42, headCX + 94, headCY + 44, 6.5, 2.5);
      const cs = Math.min(csL1, csL2, csR1, csR2);
      if (cs < 3) {
        c = mixColor(c, catStripe, smoothstep(3, -2, cs) * 0.76);
      }

      // Warm rosy sleeping cheek blushes
      const blushL = clamp(1 - Math.hypot((x - (headCX - 68)) / 32, (y - (headCY + 34)) / 20), 0, 1);
      const blushR = clamp(1 - Math.hypot((x - (headCX + 68)) / 32, (y - (headCY + 36)) / 20), 0, 1);
      c = mixColor(c, hex("#FF7E82"), Math.max(blushL, blushR) * 0.46);

      // Warm sunlit top-right crown rim highlight
      const rimGlow = smoothstep(-10, -2, d) * smoothstep(465, 380, y) * smoothstep(630, 770, x);
      c = mixColor(c, hex("#FFE8A6"), rimGlow * 0.48);

      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.22);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 5. Cat's Deeply Blissful Sleeping Face (BOTH eyes, nose, pink blep, and bubble 100% CLEAR!)
  cv.drawQuadStroke(headCX - 82, headCY + 2, headCX - 54, headCY + 26, headCX - 22, headCY + 8, 8.8, 8.8, INK, 24);
  cv.drawQuadStroke(headCX - 80, headCY + 4, headCX - 86, headCY + 13, headCX - 91, headCY + 16, 4.5, 2, INK, 8);
  cv.drawQuadStroke(headCX - 70, headCY - 12, headCX - 54, headCY - 16, headCX - 36, headCY - 10, 3, 2.5, hex("#B85314", 0.55), 14);

  cv.drawQuadStroke(headCX + 22, headCY + 8, headCX + 56, headCY + 28, headCX + 86, headCY + 10, 8.8, 8.8, INK, 24);
  cv.drawQuadStroke(headCX + 84, headCY + 12, headCX + 90, headCY + 20, headCX + 95, headCY + 23, 4.5, 2, INK, 8);
  cv.drawQuadStroke(headCX + 38, headCY - 10, headCX + 56, headCY - 14, headCX + 72, headCY - 8, 3, 2.5, hex("#B85314", 0.55), 14);

  // Cute coral-pink triangle nose
  cv.drawPolygon(
    [
      [headCX - 14, headCY + 24],
      [headCX + 14, headCY + 25],
      [headCX, headCY + 40],
    ],
    {
      fill: (x, y) => mixColor(hex("#FF9EAA"), hex("#E2687D"), clamp((y - (headCY + 24)) / 18, 0, 1)),
      strokeColor: INK,
      strokeWidth: 4.5,
      roundRadius: 5,
    },
  );

  // Adorable pink tongue BLEP peeking out cleanly under the smiling ":3" mouth!
  cv.drawSDF([headCX - 18, headCY + 44, headCX + 28, headCY + 96], (x, y) =>
    sdEllipse(x, y, headCX + 6, headCY + 68, 16, 20, 0.1), {
    fill: (x, y) => mixColor(hex("#FF8AA0"), hex("#E65C7A"), clamp((y - (headCY + 52)) / 32, 0, 1)),
    strokeColor: INK,
    strokeWidth: 4.5,
  });
  cv.drawQuadStroke(headCX - 28, headCY + 50, headCX - 14, headCY + 64, headCX, headCY + 48, 5.5, 5.5, INK, 16);
  cv.drawQuadStroke(headCX, headCY + 48, headCX + 16, headCY + 66, headCX + 32, headCY + 52, 5.5, 5.5, INK, 16);

  // 6. Clean Expressive Wind-Blown Whiskers!
  // LEFT whiskers (facing the screaming clock): dynamically swept upward & wind-whipped cleanly outside the cheek!
  cv.drawQuadStroke(headCX - 94, headCY + 34, headCX - 134, headCY + 16, headCX - 152, headCY - 10, 4.5, 2.0, INK_SOFT, 20);
  cv.drawQuadStroke(headCX - 98, headCY + 48, headCX - 140, headCY + 40, headCX - 158, headCY + 20, 4.5, 2.0, INK_SOFT, 20);
  cv.drawQuadStroke(headCX - 90, headCY + 60, headCX - 130, headCY + 62, headCX - 146, headCY + 50, 4.0, 1.8, INK_SOFT, 20);
  // RIGHT whiskers: peacefully drooping in total calm
  cv.drawQuadStroke(headCX + 86, headCY + 34, headCX + 126, headCY + 36, headCX + 162, headCY + 48, 4.5, 2, INK_SOFT, 20);
  cv.drawQuadStroke(headCX + 88, headCY + 48, headCX + 124, headCY + 56, headCX + 156, headCY + 70, 4.2, 2, INK_SOFT, 20);

  // 7. THE TAIL-EARMUFF GAG: Cat's fluffy striped orange tail curling smoothly up and draping over its right ear!
  const tailSpine: [number, number, number][] = [
    [934, 622, 34],
    [966, 550, 38],
    [962, 464, 40],
    [918, 394, 39],
    [852, 362, 37],
    [794, 368, 34],
    [756, 386, 28],
  ];
  const tailSdf = (x: number, y: number): number => {
    let d = Infinity;
    for (let i = 0; i < tailSpine.length - 1; i++) {
      const [ax, ay, ar] = tailSpine[i];
      const [bx, by, br] = tailSpine[i + 1];
      const seg = sdCapsule(x, y, ax, ay, bx, by, ar, br);
      d = i === 0 ? seg : smin(d, seg, 14);
    }
    return d;
  };
  cv.drawSDF([710, 308, 1020, 680], tailSdf, {
    fill: (x, y, d) => {
      const tipDist = Math.hypot(x - 758, y - 384);
      const sun = clamp(1 - Math.hypot((x - 890) / 180, (y - 380) / 150), 0, 1);
      let c = mixColor(catBase, catSun, sun * 0.72);
      const ringPhase = Math.sin(x * 0.048 + y * 0.056);
      if (ringPhase > 0.45 && tipDist > 42) {
        c = mixColor(c, catStripe, smoothstep(0.45, 0.72, ringPhase) * 0.78);
      }
      if (tipDist < 48) {
        c = mixColor(c, catCream, smoothstep(48, 26, tipDist));
      }
      const rimGlow = smoothstep(-10, -2, d) * smoothstep(460, 340, y);
      c = mixColor(c, hex("#FFE8A6"), rimGlow * 0.45);
      c = mixColor(c, catShade, smoothstep(-12, 0, d) * 0.25);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 8. Cat's Cozy Tucked Chin Paw (warm sculptural marmalade-to-cream paw with soft toes & shadow)
  cv.drawSDF([586, 672, 718, 722], (x, y) => sdEllipse(x, y, 650, 696, 54, 16, 0.06), {
    fill: (x, y, d) => rgb(115, 48, 12, smoothstep(6, -14, d) * 0.38),
    aa: 8,
  });
  cv.drawSDF([578, 616, 725, 718], (x, y) => {
    const base = sdEllipse(x, y, 652, 668, 54, 34, 0.08);
    const t1 = sdCircle(x, y, 608, 664, 16);
    const t2 = sdCircle(x, y, 622, 678, 16);
    return smin(base, smin(t1, t2, 6), 10);
  }, {
    fill: (x, y, d) => {
      let c = mixColor(catBase, catCream, smoothstep(668, 608, x));
      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.24);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6,
  });
  cv.drawQuadStroke(612, 668, 620, 676, 630, 682, 4, 2.8, INK, 8);
  cv.drawQuadStroke(632, 678, 640, 686, 650, 690, 4, 2.8, INK, 8);

  // 9. Giant Glossy Iridescent Sleep Bubble Inflating from Cat's Left Nostril (CLEAR of pink blep!)
  const bubX = headCX - 48;
  const bubY = headCY + 42;
  const bubR = 39;
  cv.drawSDF([bubX - bubR - 8, bubY - bubR - 8, bubX + bubR + 8, bubY + bubR + 8], (x, y) => {
    const orb = sdCircle(x, y, bubX, bubY, bubR);
    const neck = sdCapsule(x, y, bubX + 26, bubY - 8, headCX - 8, headCY + 34, 9, 4.5);
    return smin(orb, neck, 8);
  }, {
    fill: (x, y, d) => {
      const rim = smoothstep(-20, 0, d);
      const dx = (x - bubX) / bubR;
      const dy = (y - bubY) / bubR;
      let c = mixColor(hex("#EAFAFF"), hex("#AEEAF9"), smoothstep(-0.6, 0.7, dx + dy));
      c = mixColor(c, hex("#FFD1EC"), smoothstep(0.2, 0.9, -dx + dy) * 0.55);
      const alpha = 0.24 + rim * 0.46;
      const specD = sdEllipse(x, y, bubX - 14, bubY - 14, 12, 6.5, -0.7);
      if (specD < 0) {
        return rgb(255, 255, 255, 0.94);
      }
      const specDot = sdCircle(x, y, bubX - 22, bubY - 1, 3.8);
      if (specDot < 0) {
        return rgb(255, 255, 255, 0.88);
      }
      return { ...c, a: alpha };
    },
    strokeColor: hex("#72BBD4", 0.92),
    strokeWidth: 3.5,
  });
}

// ============================================================================
// Layer 6: Cozy Dream Cloud with Peaceful Golden Fish (ZERO TEXT / ZERO ZZZ!)
// ============================================================================

function drawDreamCloud(cv: Canvas): void {
  const trail: [number, number, number][] = [
    [716, 306, 12],
    [744, 264, 18],
  ];
  for (const [bx, by, br] of trail) {
    cv.drawSDF([bx - br - 6, by - br - 6, bx + br + 6, by + br + 6], (x, y) => sdCircle(x, y, bx, by, br), {
      fill: () => hex("#FFF9EC", 0.9),
      strokeColor: hex("#524658", 0.78),
      strokeWidth: 4,
    });
  }

  const cloudSdf = (x: number, y: number): number => {
    const c1 = sdCircle(x, y, 804, 174, 54);
    const c2 = sdCircle(x, y, 864, 144, 62);
    const c3 = sdCircle(x, y, 924, 170, 52);
    const c4 = sdCircle(x, y, 900, 216, 46);
    const c5 = sdCircle(x, y, 832, 218, 48);
    return Math.min(c1, c2, c3, c4, c5);
  };
  cv.drawSDF([734, 68, 994, 282], cloudSdf, {
    fill: (x, y, d) => {
      const rim = smoothstep(-18, 0, d);
      return mixColor(hex("#FFFDF5", 0.94), hex("#E4ECF7", 0.92), rim * 0.55);
    },
    strokeColor: hex("#524658", 0.78),
    strokeWidth: 4.5,
  });

  // Cute blissful little golden fish inside the dream cloud (zero text!)
  const fx = 860;
  const fy = 184;
  cv.drawPolygon(
    [
      [fx + 28, fy],
      [fx + 56, fy - 24],
      [fx + 52, fy + 24],
    ],
    {
      fill: () => hex("#FF8A4C"),
      strokeColor: INK_SOFT,
      strokeWidth: 4,
      roundRadius: 5,
    },
  );
  cv.drawPolygon(
    [
      [fx - 12, fy - 18],
      [fx + 8, fy - 34],
      [fx + 18, fy - 16],
    ],
    {
      fill: () => hex("#FF8A4C"),
      strokeColor: INK_SOFT,
      strokeWidth: 3.5,
      roundRadius: 4,
    },
  );
  cv.drawSDF([fx - 50, fy - 35, fx + 45, fy + 35], (x, y) => sdEllipse(x, y, fx - 2, fy, 36, 22, -0.04), {
    fill: (x, y) => mixColor(hex("#FFD15C"), hex("#FF943D"), clamp((y - (fy - 20)) / 42, 0, 1)),
    strokeColor: INK_SOFT,
    strokeWidth: 4,
  });
  cv.drawQuadStroke(fx - 24, fy - 4, fx - 18, fy - 10, fx - 12, fy - 4, 3.5, 3.5, INK_SOFT, 8);
  cv.drawQuadStroke(fx - 28, fy + 6, fx - 22, fy + 11, fx - 16, fy + 7, 3, 3, INK_SOFT, 8);

  // Two cute tiny rising water bubbles inside the dream cloud beside the fish!
  for (const [bx, by, br] of [[fx - 52, fy - 14, 7.5], [fx - 64, fy - 32, 5.2]] as [number, number, number][]) {
    cv.drawSDF([bx - br - 4, by - br - 4, bx + br + 4, by + br + 4], (x, y) => sdCircle(x, y, bx, by, br), {
      fill: () => hex("#BEEFFF", 0.72),
      strokeColor: hex("#6DA9C7", 0.9),
      strokeWidth: 2.5,
    });
  }
}

// ============================================================================
// Layer 7: Subtle Vignette & Final Warm Polish
// ============================================================================

function applySubtleVignette(cv: Canvas): void {
  for (let y = 0; y < HEIGHT; y++) {
    const ny = (y / HEIGHT - 0.5) * 2;
    for (let x = 0; x < WIDTH; x++) {
      const nx = (x / WIDTH - 0.5) * 2;
      const r2 = nx * nx + ny * ny;
      const vig = smoothstep(0.85, 2.15, r2) * 0.24;
      if (vig > 0.002) {
        cv.blendPixel(x, y, 16, 12, 26, vig);
      }
    }
  }
}

// ============================================================================
// Zero-Dependency PNG Encoder (RGB 8-bit, Adaptive Row Filtering + zlib)
// ============================================================================

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, crcInput, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodePNG(cv: Canvas): Buffer {
  const bpp = 3;
  const rowBytes = cv.w * bpp;
  const raw = Buffer.alloc((rowBytes + 1) * cv.h);

  const curRow = new Uint8Array(rowBytes);
  const prevRow = new Uint8Array(rowBytes);
  const candSub = new Uint8Array(rowBytes);
  const candUp = new Uint8Array(rowBytes);
  const candPaeth = new Uint8Array(rowBytes);

  for (let y = 0; y < cv.h; y++) {
    const srcBase = y * cv.w * 4;
    for (let x = 0; x < cv.w; x++) {
      const si = srcBase + x * 4;
      const di = x * 3;
      curRow[di] = clamp(Math.round(cv.data[si]), 0, 255);
      curRow[di + 1] = clamp(Math.round(cv.data[si + 1]), 0, 255);
      curRow[di + 2] = clamp(Math.round(cv.data[si + 2]), 0, 255);
    }

    let scoreNone = 0;
    let scoreSub = 0;
    let scoreUp = 0;
    let scorePaeth = 0;

    for (let i = 0; i < rowBytes; i++) {
      const v = curRow[i];
      const a = i >= bpp ? curRow[i - bpp] : 0;
      const b = prevRow[i];
      const c = i >= bpp ? prevRow[i - bpp] : 0;

      const sSub = (v - a) & 255;
      const sUp = (v - b) & 255;
      const sPaeth = (v - paethPredictor(a, b, c)) & 255;

      candSub[i] = sSub;
      candUp[i] = sUp;
      candPaeth[i] = sPaeth;

      scoreNone += v < 128 ? v : 256 - v;
      scoreSub += sSub < 128 ? sSub : 256 - sSub;
      scoreUp += sUp < 128 ? sUp : 256 - sUp;
      scorePaeth += sPaeth < 128 ? sPaeth : 256 - sPaeth;
    }

    let bestType = 0;
    let bestBuf = curRow;
    let bestScore = scoreNone;
    if (scoreSub < bestScore) {
      bestType = 1;
      bestBuf = candSub;
      bestScore = scoreSub;
    }
    if (scoreUp < bestScore) {
      bestType = 2;
      bestBuf = candUp;
      bestScore = scoreUp;
    }
    if (scorePaeth < bestScore) {
      bestType = 4;
      bestBuf = candPaeth;
    }

    const dstOffset = y * (rowBytes + 1);
    raw[dstOffset] = bestType;
    raw.set(bestBuf, dstOffset + 1);
    prevRow.set(curRow);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(cv.w, 0);
  ihdr.writeUInt32BE(cv.h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ============================================================================
// Main Entrypoint
// ============================================================================

function main(): void {
  const rng = makeRng(20261219);
  const cv = new Canvas(WIDTH, HEIGHT);

  drawBackground(cv, rng);
  drawPillow(cv);
  drawClock(cv);
  drawShockwaves(cv);
  drawOrangeCat(cv);
  drawClockStrainingArm(cv);
  drawDreamCloud(cv);
  applySubtleVignette(cv);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "entry.png");
  const pngBytes = encodePNG(cv);
  fs.writeFileSync(outPath, pngBytes);
}

main();
