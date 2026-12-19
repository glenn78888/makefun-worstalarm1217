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
    [390, 770, 995, 915],
    (x, y) => sdEllipse(x, y, 695, 845, 285, 58, 0.02),
    {
      fill: (x, y, d) => {
        const s = smoothstep(10, -40, d);
        return rgb(24, 14, 10, s * 0.48);
      },
      aa: 18,
    },
  );

  // Plush pillow SDF: wide squishy cushion pinched slightly in the middle where cat weighs it down
  const pillowSdf = (x: number, y: number): number => {
    const dMain = sdEllipse(x, y, 695, 748, 272, 104, 0.01);
    const dLeftPuff = sdCircle(x, y, 472, 744, 88);
    const dRightPuff = sdCircle(x, y, 912, 738, 92);
    let d = smin(dMain, dLeftPuff, 46);
    d = smin(d, dRightPuff, 46);
    // Gentle top dent where heavy cat rests
    const dent = sdEllipse(x, y, 685, 628, 175, 42, 0.02);
    d = smax(d, -dent, 34);
    return d;
  };

  const tealHi = hex("#3A8CA3");
  const tealMid = hex("#23667D");
  const tealLo = hex("#133D50");
  const tealWarm = hex("#4DA2B2");

  cv.drawSDF([370, 610, 1015, 890], pillowSdf, {
    fill: (x, y, d) => {
      const ty = clamp((y - 645) / 215, 0, 1);
      let c = mixColor(tealHi, tealMid, smoothstep(0.0, 0.55, ty));
      c = mixColor(c, tealLo, smoothstep(0.55, 1.0, ty));
      // Warm sunlit top-right highlight
      const sun = clamp(1 - Math.hypot((x - 860) / 180, (y - 670) / 90), 0, 1);
      c = mixColor(c, tealWarm, sun * 0.55);
      // Deep AO shadow in the center sag under the cat
      const catAO = clamp(1 - Math.hypot((x - 690) / 195, (y - 698) / 56), 0, 1);
      c = mixColor(c, hex("#0C2736"), catAO * 0.72);
      // Soft pillow rim shading
      const rim = smoothstep(-24, 0, d);
      c = mixColor(c, tealLo, rim * 0.35);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6.5,
  });

  // Pillow piping / seam crease lines on left & right puffs
  cv.drawQuadStroke(426, 754, 460, 772, 505, 778, 5, 3, hex("#113545", 0.7), 20);
  cv.drawQuadStroke(958, 742, 920, 766, 872, 772, 5, 3, hex("#113545", 0.7), 20);
  // Subtle quilted stitch button dimples on front of pillow
  for (const bx of [545, 695, 840]) {
    cv.drawSDF([bx - 16, 792, bx + 16, 822], (x, y) => sdCircle(x, y, bx, 806, 9), {
      fill: () => hex("#164357"),
      strokeColor: INK_SOFT,
      strokeWidth: 3.5,
    });
    cv.drawSDF([bx - 8, 796, bx + 8, 812], (x, y) => sdCircle(x, y, bx - 2, 803, 3.5), {
      fill: () => hex("#63B6C6", 0.7),
    });
  }
}

// ============================================================================
// Layer 3: World's Most Useless Alarm Clock (Left — Full Apocalyptic Meltdown!)
// ============================================================================

// Clock transform center & tilt (leaning aggressively toward the cat!)
const CLK_CX = 250;
const CLK_CY = 576;
const CLK_TILT = 0.28; // radians clockwise lean toward the cat!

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
  // Cast shadow on wooden table showing the clock has LEAPT off the table!
  cv.drawSDF(
    [70, 755, 420, 845],
    (x, y) => sdEllipse(x, y, 232, 796, 138, 28, 0),
    {
      fill: (x, y, d) => rgb(24, 12, 8, smoothstep(8, -22, d) * 0.45),
      aa: 14,
    },
  );

  // Comic bounce dust puffs under its kicking feet
  const puffs: [number, number, number][] = [
    [138, 774, 22],
    [164, 782, 16],
    [296, 784, 20],
    [322, 776, 14],
  ];
  for (const [px, py, pr] of puffs) {
    cv.drawSDF([px - pr - 6, py - pr - 6, px + pr + 6, py + pr + 6], (x, y) => sdCircle(x, y, px, py, pr), {
      fill: (x, y, d) => rgb(255, 240, 210, smoothstep(4, -pr, d) * 0.42),
      aa: 4,
    });
  }

  // Upward bounce motion lines under clock feet
  cv.drawQuadStroke(162, 768, 152, 745, 160, 720, 4.5, 1.5, hex("#FFE596", 0.78), 16);
  cv.drawQuadStroke(182, 774, 174, 754, 180, 734, 3.5, 1.2, hex("#FFE596", 0.6), 16);
  cv.drawQuadStroke(288, 770, 294, 746, 284, 722, 4.5, 1.5, hex("#FFE596", 0.78), 16);
  cv.drawQuadStroke(306, 776, 314, 756, 304, 736, 3.5, 1.2, hex("#FFE596", 0.6), 16);
}

function drawClockPoppedSpringAndGear(cv: Canvas): void {
  // A bent metal spring bursting frantically out the left side of the clock!
  const springPts: [number, number, number][] = [];
  const start = fromClockLocal(-112, -20);
  const coils = 5;
  const totalPts = 64;
  for (let i = 0; i <= totalPts; i++) {
    const t = i / totalPts;
    const baseLx = -112 - t * 92;
    const baseLy = -20 - Math.sin(t * Math.PI * 0.7) * 58;
    const coilAngle = t * coils * Math.PI * 2;
    const amp = 14 + t * 8;
    const lx = baseLx + Math.cos(coilAngle) * 7;
    const ly = baseLy + Math.sin(coilAngle) * amp;
    const [wx, wy] = fromClockLocal(lx, ly);
    springPts.push([wx, wy, 5.5]);
  }
  // Ink outline of spring
  const outlinePts: [number, number, number][] = springPts.map(([x, y, w]) => [x, y, w + 6]);
  cv.drawPolyline(outlinePts, INK);
  cv.drawPolyline(springPts, hex("#D8DCE6"));

  // Flying brass cogwheel popped out near the spring tip!
  const [gx, gy] = fromClockLocal(-212, -78);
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
  drawBrassFoot(-70, 108, -104, 154);
  drawBrassFoot(74, 106, 110, 148);

  // Vibrating motion-blur ghost bell on the LEFT (rattling wildly!)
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
      // Half-dome bell shape
      const dome = sdEllipse(lx, ly, 0, 8, 56, 48, 0);
      const cut = ly - 10; // keep upper half (ly <= 10)
      const rim = sdRoundBox(lx, ly, 0, 10, 59, 8, 6, 0);
      return Math.min(smax(dome, cut, 5), rim);
    };
    cv.drawSDF([bx - 80, by - 80, bx + 80, by + 80], bellSdf, {
      fill: (x, y) => {
        const dx = x - bx;
        const dy = y - by;
        const c = Math.cos(-totalAng);
        const s = Math.sin(-totalAng);
        const lx = dx * c - dy * s;
        const ly = dx * s + dy * c;
        const hi = clamp(1 - Math.hypot((lx + 18) / 30, (ly + 20) / 26), 0, 1);
        const shade = clamp((lx + 45) / 100, 0, 1);
        let col = mixColor(hex("#FFDC66"), hex("#D48A18"), shade);
        col = mixColor(col, hex("#FFF8CF"), hi * 0.78);
        return { ...col, a: alpha };
      },
      strokeColor: withStroke ? { ...INK, a: alpha } : undefined,
      strokeWidth: withStroke ? 5.5 : 0,
    });
  };

  // Left bell vibrating ghosts!
  drawBell(-108, -124, -0.78, 0.25, false);
  drawBell(-78, -138, -0.52, 0.25, false);

  // Bell stems
  const drawStem = (lx0: number, ly0: number, lx1: number, ly1: number) => {
    const [ax, ay] = fromClockLocal(lx0, ly0);
    const [bx, by] = fromClockLocal(lx1, ly1);
    cv.drawSDF(
      [Math.min(ax, bx) - 20, Math.min(ay, by) - 20, Math.max(ax, bx) + 20, Math.max(ay, by) + 20],
      (x, y) => sdCapsule(x, y, ax, ay, bx, by, 8, 8),
      {
        fill: () => hex("#D89422"),
        strokeColor: INK,
        strokeWidth: 4.5,
      },
    );
  };
  drawStem(-68, -96, -92, -126);
  drawStem(72, -96, 94, -124);

  // Center snooze button plunger (being pressed ALL the way down by the cat's paw!)
  const [px0, py0] = fromClockLocal(0, -116);
  const [px1, py1] = fromClockLocal(0, -142);
  cv.drawSDF([px1 - 45, py1 - 30, px1 + 45, py0 + 25], (x, y) => {
    const [lx, ly] = toClockLocal(x, y);
    const stem = sdCapsule(lx, ly, 0, -110, 0, -138, 10, 10);
    const cap = sdRoundBox(lx, ly, 0, -144, 32, 10, 8, 0);
    return smin(stem, cap, 3);
  }, {
    fill: (x, y) => {
      const [lx] = toClockLocal(x, y);
      return mixColor(hex("#FFF099"), hex("#B87314"), clamp((lx + 30) / 60, 0, 1));
    },
    strokeColor: INK,
    strokeWidth: 5,
  });

  // Frantic vibrating clapper hammer blur between bells (centered slightly left where it's slamming the free bell!)
  const [hbX, hbY] = fromClockLocal(-8, -112);
  for (const ang of [-0.42, -0.22, -0.02, 0.16]) {
    const [hx, hy] = fromClockLocal(-8 + Math.sin(ang) * 66, -112 - Math.cos(ang) * 66);
    cv.drawQuadStroke(hbX, hbY, (hbX + hx) * 0.5, (hbY + hy) * 0.5, hx, hy, 5, 5, hex("#FFE898", 0.35), 10);
    cv.drawSDF([hx - 14, hy - 14, hx + 14, hy + 14], (x, y) => sdCircle(x, y, hx, hy, 9.5), {
      fill: () => hex("#FFD95C", 0.45),
    });
  }
  // Sharp primary clapper hitting the left bell
  const [hMainX, hMainY] = fromClockLocal(-46, -162);
  cv.drawQuadStroke(hbX, hbY, (hbX + hMainX) * 0.5, (hbY + hMainY) * 0.5, hMainX, hMainY, 10, 9, INK, 10);
  cv.drawQuadStroke(hbX, hbY, (hbX + hMainX) * 0.5, (hbY + hMainY) * 0.5, hMainX, hMainY, 5, 4.5, hex("#FFE07D"), 10);
  cv.drawSDF([hMainX - 18, hMainY - 18, hMainX + 18, hMainY + 18], (x, y) => sdCircle(x, y, hMainX, hMainY, 12), {
    fill: () => hex("#FFF1A8"),
    strokeColor: INK,
    strokeWidth: 4.5,
  });

  // Actual Left Bell (ringing violently!) & Right Bell (slightly squished down!)
  drawBell(-94, -130, -0.66, 1, true, 1.0);
  drawBell(95, -122, 0.68, 1, true, 0.88);

  // Clock Outer Red Casing (slightly squashed/stretched with shouting fury!)
  const bodySdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    // Subtle squash-and-stretch bulge: wider at screaming cheeks, taller overall
    const bulge = 1 + 0.045 * Math.sin(ly * 0.025);
    return sdEllipse(lx / bulge, ly, 0, 0, 128, 134, 0);
  };

  cv.drawSDF([CLK_CX - 160, CLK_CY - 165, CLK_CX + 160, CLK_CY + 165], bodySdf, {
    fill: (x, y, d) => {
      const [lx, ly] = toClockLocal(x, y);
      const hi = clamp(1 - Math.hypot((lx + 42) / 92, (ly + 52) / 92), 0, 1);
      const shade = clamp((lx + 90) / 220 + (ly + 40) / 300, 0, 1);
      let c = mixColor(hex("#FF3B30"), hex("#B8141A"), smoothstep(0.15, 0.95, shade));
      c = mixColor(c, hex("#FF8B7A"), hi * 0.52);
      // Warm brass-red rim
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
    return sdEllipse(lx, ly, 4, 2, 108, 114, 0);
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

  // Cream Clock Dial Face (NO DIGITS / NO TEXT — pure radial tick marks + hyper-expressive screaming face!)
  const dialSdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    return sdEllipse(lx, ly, 5, 2, 96, 102, 0);
  };
  cv.drawSDF([CLK_CX - 120, CLK_CY - 125, CLK_CX + 120, CLK_CY + 125], dialSdf, {
    fill: (x, y, d) => {
      const [lx, ly] = toClockLocal(x, y);
      // Subtle crimson flush of rage around top/cheeks of clock face!
      const flush = clamp(1 - Math.hypot((lx - 4) / 96, (ly + 18) / 86), 0, 1);
      let c = mixColor(hex("#FFFDF2"), hex("#F4E4C8"), clamp((ly + 90) / 190, 0, 1));
      c = mixColor(c, hex("#FFCCC2"), (1 - flush) * 0.42);
      // Soft inner bevel shadow along dial rim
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
    const r0 = major ? 77 : 83;
    const r1 = 91;
    const [ax, ay] = fromClockLocal(5 + Math.cos(a) * r0, 2 + Math.sin(a) * r0 * 1.05);
    const [bx, by] = fromClockLocal(5 + Math.cos(a) * r1, 2 + Math.sin(a) * r1 * 1.05);
    cv.drawQuadStroke(ax, ay, (ax + bx) * 0.5, (ay + by) * 0.5, bx, by, major ? 6.5 : 3.8, major ? 6.5 : 3.8, INK_SOFT, 6);
  }

  // --- SCREAMING CLOCK FACE EXPRESSION ---

  // 1. Massive wide-open screaming mouth across lower dial
  const mouthSdf = (x: number, y: number): number => {
    const [lx, ly] = toClockLocal(x, y);
    // Kidney/bean screaming mouth wider on the right (facing the cat!)
    const d1 = sdEllipse(lx, ly, 12, 42, 54, 38, -0.08);
    const d2 = sdEllipse(lx, ly, 24, 36, 36, 30, 0.1);
    return smin(d1, d2, 16);
  };
  cv.drawSDF([CLK_CX - 90, CLK_CY - 30, CLK_CX + 100, CLK_CY + 115], mouthSdf, {
    fill: (x, y) => {
      const [lx, ly] = toClockLocal(x, y);
      // Dark crimson throat interior
      let c = mixColor(hex("#5E0B1A"), hex("#2B030C"), clamp((lx + 20) / 80, 0, 1));
      // Vibrating pink arched tongue in bottom of mouth
      const tongueD = sdEllipse(lx, ly, 10, 68, 42, 26, -0.06);
      if (tongueD < 0) {
        c = mixColor(hex("#FF6B7B"), hex("#D6354E"), clamp((ly - 48) / 34, 0, 1));
        // Tongue center groove
        if (Math.abs(lx - 10) < 2.2 && ly > 52) {
          c = hex("#B5243C");
        }
      }
      // Little shaking uvula hanging at the back of the throat!
      const uvulaD = sdCapsule(lx, ly, 16, 12, 18, 28, 5, 7.5);
      if (uvulaD < 0) {
        c = hex("#E84D62");
      }
      // Top white teeth row
      const teethD = sdRoundBox(lx, ly, 12, 6, 38, 10, 5, -0.06);
      if (teethD < 0 && ly < 16) {
        c = hex("#FFFDF7");
      }
      return c;
    },
    strokeColor: INK,
    strokeWidth: 5,
  });

  // 2. Huge mismatched bulging panicked eyes staring straight at the cat!
  const drawClockEye = (elx: number, ely: number, rx: number, ry: number, plx: number, ply: number, pr: number) => {
    const [ex, ey] = fromClockLocal(elx, ely);
    cv.drawSDF([ex - rx - 14, ey - ry - 14, ex + rx + 14, ey + ry + 14], (x, y) => {
      const [lx, ly] = toClockLocal(x, y);
      return sdEllipse(lx, ly, elx, ely, rx, ry, 0);
    }, {
      fill: (x, y, d) => {
        const [lx, ly] = toClockLocal(x, y);
        let c = hex("#FFFFFF");
        // Subtle bloodshot pinkish rim of pure exhaustion!
        const edge = smoothstep(-8, 0, d);
        c = mixColor(c, hex("#FFC4C4"), edge * 0.72);
        // Tiny frantic pinned pupil staring rightward at the cat
        const pd = sdCircle(lx, ly, plx, ply, pr);
        if (pd < 1.2) {
          const pc = clamp(0.5 - pd / 1.4, 0, 1);
          c = mixColor(c, INK, pc);
        }
        // Crisp glossy eye specular dot
        const sd = sdCircle(lx, ly, plx - 3.5, ply - 4, 3.2);
        if (sd < 1) {
          c = mixColor(c, hex("#FFFFFF"), clamp(0.5 - sd, 0, 1));
        }
        return c;
      },
      strokeColor: INK,
      strokeWidth: 5,
    });
    // Tiny jagged bloodshot red squiggle lines inside sclera
    const [v0x, v0y] = fromClockLocal(elx - rx * 0.85, ely + 2);
    const [v1x, v1y] = fromClockLocal(elx - rx * 0.45, ely - 3);
    const [v2x, v2y] = fromClockLocal(elx - rx * 0.28, ely + 4);
    cv.drawPolyline([[v0x, v0y, 2.2], [v1x, v1y, 2.0], [v2x, v2y, 1.5]], hex("#E02828", 0.8));
  };

  // Left eye HUGE, right eye slightly smaller & squished for wild unhinged cartoon energy!
  drawClockEye(-26, -26, 26, 30, -14, -24, 8.2);
  drawClockEye(34, -24, 21, 25, 42, -22, 7.2);

  // 3. Clock Hands transformed into FURIOUS V-shaped eyebrows meeting at the brass center pin!
  const [pinX, pinY] = fromClockLocal(6, -12);
  const [browLX, browLY] = fromClockLocal(-60, -56);
  const [browRX, browRY] = fromClockLocal(64, -52);
  // Thick dark clock-hand eyebrows
  cv.drawQuadStroke(pinX, pinY, (pinX + browLX) * 0.5, (pinY + browLY) * 0.5 - 6, browLX, browLY, 10, 14, INK, 16);
  cv.drawQuadStroke(pinX, pinY, (pinX + browRX) * 0.5, (pinY + browRY) * 0.5 - 6, browRX, browRY, 10, 13, INK, 16);
  // Brass center pin nose-bridge
  cv.drawSDF([pinX - 14, pinY - 14, pinX + 14, pinY + 14], (x, y) => sdCircle(x, y, pinX, pinY, 8.5), {
    fill: () => hex("#FFD95C"),
    strokeColor: INK,
    strokeWidth: 3.5,
  });

  // 4. Flying cartoon sweat drops off the clock's straining red head!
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
      // Teardrop: circle at bottom + tapered capsule tip pointing up
      return smin(sdCircle(u, v, 0, sz * 0.35, sz * 0.55), sdCapsule(u, v, 0, -sz * 0.85, 0, sz * 0.3, sz * 0.12, sz * 0.52), 2);
    }, {
      fill: (x, y) => {
        const t = clamp((y - (sy - sz)) / (sz * 2), 0, 1);
        return mixColor(hex("#C9F3FF"), hex("#5BC0EB"), t);
      },
      strokeColor: INK,
      strokeWidth: 3.5,
    });
  };
  drawSweatDrop(-146, -68, -0.75, 16);
  drawSweatDrop(-158, -22, -1.1, 12);
  drawSweatDrop(-130, -172, -0.45, 14);
}

// ============================================================================
// Layer 4: Explosive Acoustic Shockwaves & Musical Chaos (ZERO TEXT!)
// ============================================================================

function drawShockwaves(cv: Canvas): void {
  // Concentric curved golden-orange sonic blast arcs radiating from clock's mouth & left bell toward the cat!
  const originX = 330;
  const originY = 480;

  const arcs: { r: number; a0: number; a1: number; w: number; col: RGBA; glow: RGBA }[] = [
    { r: 85, a0: -0.68, a1: 0.48, w: 9, col: hex("#FFE875"), glow: hex("#FF8A2B", 0.45) },
    { r: 132, a0: -0.62, a1: 0.42, w: 11, col: hex("#FFD147"), glow: hex("#FF6B2B", 0.42) },
    { r: 184, a0: -0.54, a1: 0.36, w: 9, col: hex("#FF9F38", 0.92), glow: hex("#FF5226", 0.35) },
    { r: 236, a0: -0.44, a1: 0.28, w: 6.5, col: hex("#FFE07D", 0.72), glow: hex("#FF6B2B", 0.25) },
  ];

  for (const arc of arcs) {
    const pts: [number, number, number][] = [];
    const glowPts: [number, number, number][] = [];
    const segs = 28;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const ang = lerp(arc.a0, arc.a1, t);
      // Slight wavy vibration along the sound wave!
      const wave = Math.sin(t * Math.PI * 5) * 4.5;
      const rr = arc.r + wave;
      const px = originX + Math.cos(ang) * rr;
      const py = originY + Math.sin(ang) * rr;
      const taper = Math.sin(t * Math.PI);
      pts.push([px, py, arc.w * (0.25 + 0.75 * taper)]);
      glowPts.push([px, py, (arc.w + 10) * (0.25 + 0.75 * taper)]);
    }
    cv.drawPolyline(glowPts, arc.glow);
    cv.drawPolyline(pts, arc.col);
  }

  // Bell-clang impact bursts around the free left bell!
  const [bellX, bellY] = fromClockLocal(-96, -138);
  const burstAngles = [-2.55, -2.1, -1.65, -1.25, -2.95];
  for (let i = 0; i < burstAngles.length; i++) {
    const a = burstAngles[i];
    const r0 = 62;
    const r1 = i % 2 === 0 ? 112 : 92;
    const x0 = bellX + Math.cos(a) * r0;
    const y0 = bellY + Math.sin(a) * r0;
    const x1 = bellX + Math.cos(a) * r1;
    const y1 = bellY + Math.sin(a) * r1;
    cv.drawQuadStroke(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5, x1, y1, 11, 4, INK, 8);
    cv.drawQuadStroke(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5, x1, y1, 6.5, 2, hex("#FFE46B"), 8);
  }

  // Stylized floating musical eighth-notes tumbling in the blast (pure graphical music symbols, NO letters!)
  const drawMusicNote = (nx: number, ny: number, scale: number, ang: number, col: RGBA) => {
    const p = (lx: number, ly: number): [number, number] => rotPt(nx + lx * scale, ny + ly * scale, nx, ny, ang);
    const [hx, hy] = p(0, 0);
    const [sx0, sy0] = p(11, -3);
    const [sx1, sy1] = p(11, -46);
    const [fx, fy] = p(29, -30);

    // Stem + flag (ink first, then color)
    cv.drawQuadStroke(sx0, sy0, (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5, sx1, sy1, 10 * scale, 9 * scale, INK, 10);
    cv.drawQuadStroke(sx1, sy1, p(26, -42)[0], p(26, -42)[1], fx, fy, 11 * scale, 6 * scale, INK, 10);
    cv.drawQuadStroke(sx0, sy0, (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5, sx1, sy1, 5.2 * scale, 4.8 * scale, col, 10);
    cv.drawQuadStroke(sx1, sy1, p(26, -42)[0], p(26, -42)[1], fx, fy, 6 * scale, 2.5 * scale, col, 10);
    // Oval note head
    cv.drawSDF([hx - 24 * scale, hy - 24 * scale, hx + 24 * scale, hy + 24 * scale], (x, y) =>
      sdEllipse(x, y, hx, hy, 14 * scale, 10.5 * scale, ang - 0.35), {
      fill: () => col,
      strokeColor: INK,
      strokeWidth: 4.2 * scale,
    });
  };

  drawMusicNote(350, 290, 0.92, -0.25, hex("#FFE066"));
  drawMusicNote(438, 342, 0.78, 0.22, hex("#FF9B42"));
  drawMusicNote(155, 292, 0.85, -0.42, hex("#FFE066"));
}

// ============================================================================
// Layer 5: The Impossibly Sleepy Orange Tabby Cat (Center-Right)
// ============================================================================

function drawOrangeCat(cv: Canvas): void {
  const catBase = hex("#F28E2B");
  const catSun = hex("#FFB354");
  const catShade = hex("#C25A16");
  const catStripe = hex("#B04712");
  const catCream = hex("#FFF0D6");
  const pinkEar = hex("#F69CA4");

  // 1. Cat's Giant Liquid-Melted Loaf Body (Curled luxuriously into the teal pillow)
  const bodySdf = (x: number, y: number): number => {
    const rump = sdEllipse(x, y, 765, 608, 178, 145, -0.1);
    const mid = sdEllipse(x, y, 650, 635, 165, 112, 0.08);
    const chest = sdEllipse(x, y, 540, 622, 104, 88, 0.14);
    let d = smin(rump, mid, 52);
    d = smin(d, chest, 44);
    return d;
  };

  cv.drawSDF([410, 430, 970, 790], bodySdf, {
    fill: (x, y, d) => {
      // Base marmalade gradient (sunlit top-right, deep cozy underside shadow)
      const sun = clamp(1 - Math.hypot((x - 790) / 240, (y - 490) / 160), 0, 1);
      const bot = smoothstep(610, 755, y);
      let c = mixColor(catBase, catSun, sun * 0.72);
      c = mixColor(c, catShade, bot * 0.65);

      // Creamy soft underside belly patch peeking on the lower left
      const bellyD = sdEllipse(x, y, 622, 692, 110, 48, 0.08);
      if (bellyD < 14) {
        c = mixColor(c, catCream, smoothstep(14, -18, bellyD) * 0.85);
      }

      // Organic curved orange-tabby back stripes (rich burnt sienna)
      const stripeCenters = [665, 725, 785, 845];
      for (const sc of stripeCenters) {
        const curveX = sc + Math.sin((y - 480) * 0.015) * 26;
        const w = 13 + Math.sin((y - 460) * 0.02) * 5;
        const band = 1 - smoothstep(w * 0.45, w * 1.15, Math.abs(x - curveX));
        const yFade = 1 - smoothstep(555, 655, y); // stripes fade smoothly down the sides
        if (band * yFade > 0.01) {
          c = mixColor(c, catStripe, band * yFade * 0.78);
        }
      }

      // Soft dark ambient occlusion under the cat's head
      const headAO = clamp(1 - Math.hypot((x - 595) / 150, (y - 555) / 80), 0, 1);
      c = mixColor(c, hex("#8F3B0E"), headAO * 0.45);

      // Rim shading near outline
      c = mixColor(c, catShade, smoothstep(-14, 0, d) * 0.25);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 2. Cat's Right Rear Paw peeking lazily at bottom-right
  cv.drawSDF([815, 675, 955, 775], (x, y) => sdEllipse(x, y, 882, 725, 58, 34, -0.18), {
    fill: (x, y) => mixColor(catSun, catCream, smoothstep(855, 920, x)),
    strokeColor: INK,
    strokeWidth: 6,
  });

  // 3. Cat's Head (Big, gloriously round, squishy, tilted peacefully into pillow)
  const headCX = 596;
  const headCY = 516;

  // Left Ear (facing the screaming clock — slightly flattened/blown back by the noise!)
  const leftEarVerts: [number, number][] = [
    [486, 466],
    [442, 374],
    [548, 412],
  ];
  cv.drawPolygon(leftEarVerts, {
    fill: (x, y) => mixColor(catBase, catShade, clamp((y - 385) / 95, 0, 1) * 0.35),
    strokeColor: INK,
    strokeWidth: 6.5,
    roundRadius: 12,
  });
  // Left inner ear pink
  cv.drawPolygon(
    [
      [488, 452],
      [462, 396],
      [528, 420],
    ],
    {
      fill: () => pinkEar,
      roundRadius: 6,
    },
  );

  // Right Ear (upright, about to be snuggled under the cat's own fluffy tail-earmuff!)
  const rightEarVerts: [number, number][] = [
    [640, 412],
    [712, 358],
    [728, 474],
  ];
  cv.drawPolygon(rightEarVerts, {
    fill: (x, y) => mixColor(catSun, catBase, clamp((y - 365) / 110, 0, 1)),
    strokeColor: INK,
    strokeWidth: 6.5,
    roundRadius: 12,
  });
  cv.drawPolygon(
    [
      [656, 420],
      [702, 380],
      [712, 454],
    ],
    {
      fill: () => pinkEar,
      roundRadius: 6,
    },
  );

  // Head main shape: chubby oval with extra-squishy wide cheeks!
  const headSdf = (x: number, y: number): number => {
    const cranium = sdEllipse(x, y, headCX, headCY - 6, 134, 114, 0.08);
    const cheekL = sdEllipse(x, y, headCX - 68, headCY + 32, 76, 60, -0.1);
    const cheekR = sdEllipse(x, y, headCX + 70, headCY + 38, 76, 60, 0.14);
    let d = smin(cranium, cheekL, 32);
    d = smin(d, cheekR, 32);
    return d;
  };

  cv.drawSDF([430, 370, 770, 665], headSdf, {
    fill: (x, y, d) => {
      const sun = clamp(1 - Math.hypot((x - 650) / 170, (y - 430) / 130), 0, 1);
      const bot = smoothstep(545, 635, y);
      let c = mixColor(catBase, catSun, sun * 0.65);
      c = mixColor(c, catShade, bot * 0.45);

      // Soft cream muzzle & chin area
      const muzzleD = smin(
        sdEllipse(x, y, headCX - 22, headCY + 44, 46, 36, 0),
        sdEllipse(x, y, headCX + 26, headCY + 46, 46, 36, 0),
        18,
      );
      if (muzzleD < 14) {
        c = mixColor(c, catCream, smoothstep(14, -10, muzzleD) * 0.92);
      }

      // Three soft curved organic forehead tabby stripes (teardrop shapes — NOT a letter!)
      const f1 = sdCapsule(x, y, headCX - 24, headCY - 110, headCX - 28, headCY - 66, 9, 3);
      const f2 = sdCapsule(x, y, headCX + 2, headCY - 114, headCX - 2, headCY - 62, 10, 3);
      const f3 = sdCapsule(x, y, headCX + 28, headCY - 108, headCX + 22, headCY - 66, 9, 3);
      const fStripe = Math.min(f1, f2, f3);
      if (fStripe < 4) {
        c = mixColor(c, catStripe, smoothstep(4, -3, fStripe) * 0.78);
      }

      // Cheek tabby stripes on outer edges
      const csL1 = sdCapsule(x, y, headCX - 138, headCY + 14, headCX - 94, headCY + 20, 7, 2.5);
      const csL2 = sdCapsule(x, y, headCX - 134, headCY + 38, headCX - 92, headCY + 40, 6.5, 2.5);
      const csR1 = sdCapsule(x, y, headCX + 138, headCY + 18, headCX + 96, headCY + 24, 7, 2.5);
      const csR2 = sdCapsule(x, y, headCX + 132, headCY + 42, headCX + 94, headCY + 44, 6.5, 2.5);
      const cs = Math.min(csL1, csL2, csR1, csR2);
      if (cs < 3) {
        c = mixColor(c, catStripe, smoothstep(3, -2, cs) * 0.75);
      }

      // Warm rosy sleeping cheek blushes
      const blushL = clamp(1 - Math.hypot((x - (headCX - 66)) / 32, (y - (headCY + 34)) / 20), 0, 1);
      const blushR = clamp(1 - Math.hypot((x - (headCX + 66)) / 32, (y - (headCY + 38)) / 20), 0, 1);
      c = mixColor(c, hex("#FF7E82"), Math.max(blushL, blushR) * 0.42);

      // Subtle rim darkening
      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.22);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 4. Cat's Deeply Blissful Sleeping Face
  // Deep relaxed closed happy crescent eyes (U-curved peaceful slumber!)
  // Left closed eye
  cv.drawQuadStroke(headCX - 82, headCY + 4, headCX - 54, headCY + 26, headCX - 22, headCY + 8, 8.5, 8.5, INK, 24);
  // Subtle cozy closed-eyelash flicks
  cv.drawQuadStroke(headCX - 80, headCY + 6, headCX - 86, headCY + 14, headCX - 90, headCY + 16, 4.5, 2, INK, 8);
  // Right closed eye
  cv.drawQuadStroke(headCX + 22, headCY + 10, headCX + 56, headCY + 30, headCX + 86, headCY + 12, 8.5, 8.5, INK, 24);
  cv.drawQuadStroke(headCX + 84, headCY + 14, headCX + 90, headCY + 22, headCX + 94, headCY + 24, 4.5, 2, INK, 8);

  // Cute tiny coral-pink triangle nose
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

  // Adorable tiny pink tongue BLEP sticking out under a cozy ":3" smiling mouth!
  cv.drawSDF([headCX - 20, headCY + 44, headCX + 26, headCY + 94], (x, y) =>
    sdEllipse(x, y, headCX + 3, headCY + 66, 15, 19, 0.08), {
    fill: (x, y) => mixColor(hex("#FF8AA0"), hex("#E65C7A"), clamp((y - (headCY + 52)) / 32, 0, 1)),
    strokeColor: INK,
    strokeWidth: 4.5,
  });
  // Smiling ":3" mouth arcs sitting right over the blep
  cv.drawQuadStroke(headCX - 28, headCY + 50, headCX - 14, headCY + 64, headCX, headCY + 48, 5.5, 5.5, INK, 16);
  cv.drawQuadStroke(headCX, headCY + 48, headCX + 16, headCY + 66, headCX + 30, headCY + 52, 5.5, 5.5, INK, 16);

  // 5. Wind-Blown Whiskers!
  // LEFT whiskers (facing the screaming clock): blown WILDLY backward/upward by the sound blast!
  cv.drawQuadStroke(headCX - 86, headCY + 26, headCX - 54, headCY + 2, headCX - 12, headCY - 22, 4.5, 2, INK_SOFT, 20);
  cv.drawQuadStroke(headCX - 88, headCY + 42, headCX - 48, headCY + 26, headCX - 8, headCY + 14, 4.5, 2, INK_SOFT, 20);
  cv.drawQuadStroke(headCX - 82, headCY + 56, headCX - 46, headCY + 52, headCX - 10, headCY + 48, 4.2, 2, INK_SOFT, 20);
  // RIGHT whiskers: peacefully drooping in total calm
  cv.drawQuadStroke(headCX + 86, headCY + 34, headCX + 124, headCY + 36, headCX + 158, headCY + 48, 4.5, 2, INK_SOFT, 20);
  cv.drawQuadStroke(headCX + 88, headCY + 48, headCX + 122, headCY + 56, headCX + 152, headCY + 70, 4.2, 2, INK_SOFT, 20);

  // 6. THE TAIL-EARMUFF GAG: Cat's big fluffy striped orange tail curling gracefully up and OVER its right ear!
  const tailSpine: [number, number, number][] = [
    [905, 610, 38],
    [942, 545, 42],
    [938, 462, 44],
    [892, 396, 44],
    [820, 366, 44],
    [744, 370, 46],
    [688, 392, 44],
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
  cv.drawSDF([620, 300, 1005, 675], tailSdf, {
    fill: (x, y, d) => {
      // Fluffy cream tail tip snugly covering the right ear!
      const tipDist = Math.hypot(x - 692, y - 392);
      const sun = clamp(1 - Math.hypot((x - 860) / 180, (y - 380) / 150), 0, 1);
      let c = mixColor(catBase, catSun, sun * 0.7);
      // Tabby tail rings along the curve
      const ringPhase = Math.sin((x * 0.045 + y * 0.055));
      if (ringPhase > 0.45 && tipDist > 54) {
        c = mixColor(c, catStripe, smoothstep(0.45, 0.72, ringPhase) * 0.78);
      }
      if (tipDist < 62) {
        c = mixColor(c, catCream, smoothstep(62, 36, tipDist));
      }
      c = mixColor(c, catShade, smoothstep(-12, 0, d) * 0.25);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 7,
  });

  // 7. Cat's Cozy Tucked Chin Paw (resting peacefully on pillow under cheek)
  cv.drawSDF([480, 600, 625, 700], (x, y) => sdEllipse(x, y, 554, 650, 56, 36, 0.12), {
    fill: (x, y) => mixColor(catBase, catCream, smoothstep(575, 515, x)),
    strokeColor: INK,
    strokeWidth: 6,
  });
  // Toe crease lines on tucked paw
  cv.drawQuadStroke(518, 652, 526, 660, 536, 666, 4, 3, INK, 8);
  cv.drawQuadStroke(538, 660, 546, 668, 556, 672, 4, 3, INK, 8);

  // 8. THE ULTIMATE GAG — Cat's Lazy Outstretched Front Paw Effortlessly Pressing Down the Alarm Clock's Top Snooze Button & Right Bell!
  // Arm stretches from cat's upper shoulder/chest across to right on top of the clock's top plunger!
  const [snoozeX, snoozeY] = fromClockLocal(14, -152);
  const armSdf = (x: number, y: number): number => {
    const upper = sdCapsule(x, y, 495, 576, 404, 488, 42, 34);
    const forearm = sdCapsule(x, y, 404, 488, snoozeX + 16, snoozeY + 8, 34, 32);
    const pawPad = sdEllipse(x, y, snoozeX - 6, snoozeY + 12, 44, 29, 0.24);
    const toe1 = sdCircle(x, y, snoozeX - 42, snoozeY + 16, 17);
    const toe2 = sdCircle(x, y, snoozeX - 24, snoozeY + 26, 17);
    const toe3 = sdCircle(x, y, snoozeX - 2, snoozeY + 29, 16);
    let d = smin(upper, forearm, 24);
    d = smin(d, pawPad, 16);
    d = smin(d, toe1, 8);
    d = smin(d, toe2, 8);
    d = smin(d, toe3, 8);
    return d;
  };

  cv.drawSDF([210, 360, 560, 640], armSdf, {
    fill: (x, y, d) => {
      const topSun = clamp(1 - (y - 400) / 210, 0, 1);
      let c = mixColor(catBase, catSun, topSun * 0.55);
      // Tabby stripes across forearm
      const st = Math.sin((x + y) * 0.07);
      if (st > 0.52 && x > snoozeX + 26) {
        c = mixColor(c, catStripe, smoothstep(0.52, 0.78, st) * 0.75);
      }
      // Creamy white sock paw tip!
      const pawDist = Math.hypot(x - (snoozeX - 10), y - (snoozeY + 14));
      if (pawDist < 66) {
        c = mixColor(c, catCream, smoothstep(66, 44, pawDist));
      }
      // Subtle underside shadow
      c = mixColor(c, catShade, smoothstep(-10, 0, d) * 0.22);
      return c;
    },
    strokeColor: INK,
    strokeWidth: 6.5,
  });

  // Cute pink toe-bean peek under the snoozing paw!
  cv.drawSDF([snoozeX - 58, snoozeY + 6, snoozeX - 26, snoozeY + 34], (x, y) =>
    sdEllipse(x, y, snoozeX - 42, snoozeY + 20, 10, 7, 0.35), {
    fill: () => hex("#FF9CAA"),
    strokeColor: INK,
    strokeWidth: 3,
  });
  cv.drawSDF([snoozeX - 40, snoozeY + 16, snoozeX - 6, snoozeY + 42], (x, y) =>
    sdEllipse(x, y, snoozeX - 23, snoozeY + 30, 10, 7, 0.2), {
    fill: () => hex("#FF9CAA"),
    strokeColor: INK,
    strokeWidth: 3,
  });

  // 9. Giant Glossy Iridescent Sleep Bubble Inflating from Cat's Nose!
  const bubX = headCX - 34;
  const bubY = headCY + 48;
  const bubR = 42;
  cv.drawSDF([bubX - bubR - 8, bubY - bubR - 8, bubX + bubR + 8, bubY + bubR + 8], (x, y) =>
    sdCircle(x, y, bubX, bubY, bubR), {
    fill: (x, y, d) => {
      const rim = smoothstep(-22, 0, d);
      const dx = (x - bubX) / bubR;
      const dy = (y - bubY) / bubR;
      // Soft iridescent cyan/pink translucent soap-bubble fill
      let c = mixColor(hex("#E8FAFF"), hex("#B2EBF9"), smoothstep(-0.6, 0.7, dx + dy));
      c = mixColor(c, hex("#FFD1EC"), smoothstep(0.2, 0.9, -dx + dy) * 0.55);
      const alpha = 0.22 + rim * 0.45;
      // Bright crisp crescent specular highlight in upper-left of bubble
      const specD = sdEllipse(x, y, bubX - 15, bubY - 15, 13, 7, -0.7);
      if (specD < 0) {
        return rgb(255, 255, 255, 0.92);
      }
      const specDot = sdCircle(x, y, bubX - 24, bubY - 2, 4);
      if (specDot < 0) {
        return rgb(255, 255, 255, 0.85);
      }
      return { ...c, a: alpha };
    },
    strokeColor: hex("#72BBD4", 0.9),
    strokeWidth: 3.5,
  });
}

// ============================================================================
// Layer 6: Cozy Dream Cloud with Peaceful Golden Fish (ZERO TEXT / ZERO ZZZ!)
// ============================================================================

function drawDreamCloud(cv: Canvas): void {
  // Trailing small dream bubbles rising from cat's head to upper-right cloud
  const trail: [number, number, number][] = [
    [682, 318, 12],
    [714, 276, 18],
  ];
  for (const [bx, by, br] of trail) {
    cv.drawSDF([bx - br - 6, by - br - 6, bx + br + 6, by + br + 6], (x, y) => sdCircle(x, y, bx, by, br), {
      fill: () => hex("#FFF9EC", 0.88),
      strokeColor: hex("#524658", 0.75),
      strokeWidth: 4,
    });
  }

  // Fluffy scalloped dream cloud
  const cloudSdf = (x: number, y: number): number => {
    const c1 = sdCircle(x, y, 795, 182, 54);
    const c2 = sdCircle(x, y, 855, 152, 62);
    const c3 = sdCircle(x, y, 916, 178, 52);
    const c4 = sdCircle(x, y, 892, 224, 46);
    const c5 = sdCircle(x, y, 824, 226, 48);
    return Math.min(c1, c2, c3, c4, c5);
  };
  cv.drawSDF([725, 75, 985, 290], cloudSdf, {
    fill: (x, y, d) => {
      const rim = smoothstep(-18, 0, d);
      return mixColor(hex("#FFFDF5", 0.92), hex("#E4ECF7", 0.9), rim * 0.55);
    },
    strokeColor: hex("#524658", 0.75),
    strokeWidth: 4.5,
  });

  // Cute blissful little golden fish inside the dream cloud (zero text!)
  const fx = 848;
  const fy = 190;
  // Tail fin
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
  // Top dorsal fin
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
  // Fish body
  cv.drawSDF([fx - 50, fy - 35, fx + 45, fy + 35], (x, y) => sdEllipse(x, y, fx - 2, fy, 36, 22, -0.04), {
    fill: (x, y) => mixColor(hex("#FFD15C"), hex("#FF943D"), clamp((y - (fy - 20)) / 42, 0, 1)),
    strokeColor: INK_SOFT,
    strokeWidth: 4,
  });
  // Happy curved closed fish eye + tiny smile
  cv.drawQuadStroke(fx - 24, fy - 4, fx - 18, fy - 10, fx - 12, fy - 4, 3.5, 3.5, INK_SOFT, 8);
  cv.drawQuadStroke(fx - 28, fy + 6, fx - 22, fy + 11, fx - 16, fy + 7, 3, 3, INK_SOFT, 8);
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
  drawDreamCloud(cv);
  applySubtleVignette(cv);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "entry.png");
  const pngBytes = encodePNG(cv);
  fs.writeFileSync(outPath, pngBytes);
}

main();
