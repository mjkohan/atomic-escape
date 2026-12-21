import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/**
 * Procedural PBR texture kit, painted on canvas at load time so the download
 * stays tiny. Each set has albedo, normal (from a height field) and roughness.
 */
export interface PbrSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

type Painter = (ctx: CanvasRenderingContext2D, h: CanvasRenderingContext2D, r: CanvasRenderingContext2D, s: number, rnd: () => number) => void;

let anisotropy = 4;
export function setTextureAnisotropy(value: number): void {
  anisotropy = value;
}

function canvas(w: number, h = w): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  return [c, ctx];
}

function tex(c: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function heightToNormal(h: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const w = h.width;
  const hh = h.height;
  const src = h.getContext('2d')!.getImageData(0, 0, w, hh).data;
  const [out, octx] = canvas(w, hh);
  const img = octx.createImageData(w, hh);
  const at = (x: number, y: number) => src[(((y + hh) % hh) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = (1 / len) * 255;
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

function noise(ctx: CanvasRenderingContext2D, s: number, rnd: () => number, count: number, size: number, color: (v: number) => string): void {
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = color(rnd());
    const r = size * (0.3 + rnd());
    ctx.fillRect(rnd() * s, rnd() * s, r, r);
  }
}

function blotches(ctx: CanvasRenderingContext2D, s: number, rnd: () => number, count: number, radius: number, color: string): void {
  for (let i = 0; i < count; i++) {
    const x = rnd() * s;
    const y = rnd() * s;
    const r = radius * (0.4 + rnd());
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function make(size: number, seed: number, normalStrength: number, paint: Painter, w = size, hgt = size): PbrSet {
  const [ac, a] = canvas(w, hgt);
  const [hc, h] = canvas(w, hgt);
  const [rc, r] = canvas(w, hgt);
  h.fillStyle = '#808080';
  h.fillRect(0, 0, w, hgt);
  r.fillStyle = '#b0b0b0';
  r.fillRect(0, 0, w, hgt);
  paint(a, h, r, size, createSeededRandom(seed));
  return {
    map: tex(ac, true),
    normalMap: tex(heightToNormal(hc, normalStrength), false),
    roughnessMap: tex(rc, false),
  };
}

/** Iranian "mosaic" terrazzo floor: 40 cm tiles, 1 tile set = 1.6 m. */
export function terrazzoFloor(size: number): PbrSet {
  return make(size, 11, 6, (a, h, r, s, rnd) => {
    const tiles = 4;
    const t = s / tiles;
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const tone = 150 + rnd() * 18;
        a.fillStyle = `rgb(${tone},${tone - 6},${tone - 16})`;
        a.fillRect(tx * t, ty * t, t, t);
        r.fillStyle = `rgb(${120 + rnd() * 40},0,0)`;
        r.fillRect(tx * t, ty * t, t, t);
      }
    }
    noise(a, s, rnd, s * 22, s / 260, (v) => (v < 0.45 ? `rgba(60,55,50,0.8)` : v < 0.75 ? `rgba(225,220,205,0.8)` : v < 0.9 ? `rgba(120,85,60,0.7)` : `rgba(30,40,45,0.7)`));
    blotches(a, s, rnd, 26, s / 6, 'rgba(40,30,20,0.12)');
    r.globalCompositeOperation = 'source-over';
    blotches(r, s, rnd, 20, s / 5, 'rgba(90,90,90,0.5)');
    a.strokeStyle = 'rgba(55,50,45,0.9)';
    h.strokeStyle = '#2a2a2a';
    r.strokeStyle = '#f0f0f0';
    for (const ctx of [a, h, r]) {
      ctx.lineWidth = Math.max(2, s / 200);
      for (let i = 0; i <= tiles; i++) {
        ctx.beginPath();
        ctx.moveTo(i * t, 0);
        ctx.lineTo(i * t, s);
        ctx.moveTo(0, i * t);
        ctx.lineTo(s, i * t);
        ctx.stroke();
      }
    }
  });
}

/**
 * School wall: oil-painted lower dado (Iranian school green), dark stripe,
 * off-white plaster above. Texture spans 2 m wide x 3.2 m tall.
 */
export function schoolWall(size: number, dado = '#6f8f86', stripe = '#3b4f4a'): PbrSet {
  const w = size;
  const hgt = size * 2;
  return make(size, 23, 3, (a, h, r, _s, rnd) => {
    const dadoTop = hgt * (1 - 1.35 / 3.2);
    a.fillStyle = '#d9d3c4';
    a.fillRect(0, 0, w, dadoTop);
    blotches(a, w, rnd, 30, w / 5, 'rgba(120,105,80,0.10)');
    for (let i = 0; i < 6; i++) {
      const x = rnd() * w;
      const grd = a.createLinearGradient(x, 0, x, dadoTop);
      grd.addColorStop(0, 'rgba(90,80,60,0.12)');
      grd.addColorStop(1, 'rgba(90,80,60,0)');
      a.fillStyle = grd;
      a.fillRect(x, 0, 6 + rnd() * 20, dadoTop);
    }
    a.fillStyle = dado;
    a.fillRect(0, dadoTop, w, hgt - dadoTop);
    blotches(a, w, rnd, 14, w / 7, 'rgba(255,255,255,0.05)');
    noise(a, w, rnd, 900, 2, () => 'rgba(0,0,0,0.12)');
    for (let i = 0; i < 40; i++) {
      a.strokeStyle = `rgba(30,30,30,${0.1 + rnd() * 0.25})`;
      a.lineWidth = 1 + rnd() * 2;
      const x = rnd() * w;
      const y = dadoTop + (hgt - dadoTop) * (0.4 + rnd() * 0.6);
      a.beginPath();
      a.moveTo(x, y);
      a.lineTo(x + (rnd() - 0.5) * 60, y + (rnd() - 0.5) * 8);
      a.stroke();
    }
    a.fillStyle = stripe;
    a.fillRect(0, dadoTop - hgt * 0.012, w, hgt * 0.024);
    const skirt = hgt * (1 - 0.12 / 3.2);
    a.fillStyle = '#3a3836';
    a.fillRect(0, skirt, w, hgt - skirt);
    // height: plaster bumps, raised stripe, skirting
    noise(h, w, rnd, 6000, 2, (v) => `rgba(${v > 0.5 ? 255 : 0},${v > 0.5 ? 255 : 0},${v > 0.5 ? 255 : 0},0.08)`);
    h.fillStyle = '#9a9a9a';
    h.fillRect(0, dadoTop - hgt * 0.012, w, hgt * 0.024);
    h.fillStyle = '#b0b0b0';
    h.fillRect(0, skirt, w, hgt - skirt);
    r.fillStyle = '#e6e6e6';
    r.fillRect(0, 0, w, dadoTop);
    r.fillStyle = '#6a6a6a';
    r.fillRect(0, dadoTop, w, hgt - dadoTop);
    blotches(r, w, rnd, 20, w / 6, 'rgba(200,200,200,0.4)');
  }, w, hgt);
}

export function plasterCeiling(size: number): PbrSet {
  return make(size, 31, 2, (a, h, r, s, rnd) => {
    a.fillStyle = '#cfcabd';
    a.fillRect(0, 0, s, s);
    blotches(a, s, rnd, 18, s / 4, 'rgba(110,95,70,0.12)');
    noise(a, s, rnd, 1600, 2, () => 'rgba(0,0,0,0.06)');
    noise(h, s, rnd, 5000, 2, (v) => (v > 0.5 ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'));
    r.fillStyle = '#ececec';
    r.fillRect(0, 0, s, s);
  });
}

/** Yellow Tehran "3 cm" brick facade. */
export function brickWall(size: number): PbrSet {
  return make(size, 41, 5, (a, h, r, s, rnd) => {
    a.fillStyle = '#a6957a';
    a.fillRect(0, 0, s, s);
    h.fillStyle = '#303030';
    h.fillRect(0, 0, s, s);
    r.fillStyle = '#f5f5f5';
    r.fillRect(0, 0, s, s);
    const rows = 24;
    const bh = s / rows;
    const bw = s / 4;
    for (let y = 0; y < rows; y++) {
      const off = y % 2 ? bw / 2 : 0;
      for (let x = -1; x < 5; x++) {
        const tone = rnd();
        a.fillStyle = `rgb(${190 + tone * 30},${160 + tone * 25},${110 + tone * 20})`;
        a.fillRect(x * bw + off + 2, y * bh + 1.5, bw - 4, bh - 3);
        h.fillStyle = `rgb(${170 + tone * 50},${170 + tone * 50},${170 + tone * 50})`;
        h.fillRect(x * bw + off + 2, y * bh + 1.5, bw - 4, bh - 3);
        r.fillStyle = `rgb(${190 + tone * 40},0,0)`;
        r.fillRect(x * bw + off + 2, y * bh + 1.5, bw - 4, bh - 3);
      }
    }
    noise(a, s, rnd, 2500, 2, () => 'rgba(60,40,20,0.15)');
    blotches(a, s, rnd, 10, s / 4, 'rgba(30,25,20,0.18)');
  });
}

export function snowGround(size: number): PbrSet {
  return make(size, 53, 4, (a, h, r, s, rnd) => {
    a.fillStyle = '#d7dde6';
    a.fillRect(0, 0, s, s);
    blotches(a, s, rnd, 40, s / 5, 'rgba(160,175,195,0.25)');
    blotches(a, s, rnd, 14, s / 10, 'rgba(90,95,100,0.18)');
    noise(a, s, rnd, 3000, 2, () => 'rgba(255,255,255,0.4)');
    blotches(h, s, rnd, 60, s / 6, 'rgba(255,255,255,0.18)');
    blotches(h, s, rnd, 60, s / 8, 'rgba(0,0,0,0.12)');
    // a trail of old footprints
    for (let i = 0; i < 18; i++) {
      const x = s * 0.3 + Math.sin(i * 0.5) * s * 0.08 + (i % 2) * 14;
      const y = (i / 18) * s;
      h.fillStyle = 'rgba(0,0,0,0.35)';
      h.beginPath();
      h.ellipse(x, y, 6, 12, 0.2, 0, Math.PI * 2);
      h.fill();
      a.fillStyle = 'rgba(150,165,185,0.35)';
      a.beginPath();
      a.ellipse(x, y, 6, 12, 0.2, 0, Math.PI * 2);
      a.fill();
    }
    r.fillStyle = '#9a9a9a';
    r.fillRect(0, 0, s, s);
    noise(r, s, rnd, 2000, 2, () => 'rgba(30,30,30,0.6)');
  });
}

export function asphalt(size: number): PbrSet {
  return make(size, 61, 4, (a, h, r, s, rnd) => {
    a.fillStyle = '#3c3d40';
    a.fillRect(0, 0, s, s);
    noise(a, s, rnd, 9000, 2, (v) => `rgba(${v > 0.5 ? 120 : 20},${v > 0.5 ? 120 : 20},${v > 0.5 ? 125 : 25},0.5)`);
    blotches(a, s, rnd, 20, s / 4, 'rgba(200,210,225,0.22)');
    noise(h, s, rnd, 9000, 2, (v) => (v > 0.5 ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.3)'));
    r.fillStyle = '#c8c8c8';
    r.fillRect(0, 0, s, s);
    blotches(r, s, rnd, 16, s / 5, 'rgba(40,40,40,0.5)');
  });
}

export function woodPanel(size: number): PbrSet {
  return make(size, 71, 2, (a, h, r, s, rnd) => {
    a.fillStyle = '#6b4a2f';
    a.fillRect(0, 0, s, s);
    for (let i = 0; i < 120; i++) {
      a.strokeStyle = `rgba(${40 + rnd() * 30},${25 + rnd() * 20},10,${0.2 + rnd() * 0.3})`;
      a.lineWidth = 1 + rnd() * 2;
      const y = rnd() * s;
      a.beginPath();
      a.moveTo(0, y);
      a.bezierCurveTo(s * 0.3, y + (rnd() - 0.5) * 10, s * 0.6, y + (rnd() - 0.5) * 10, s, y);
      a.stroke();
    }
    noise(h, s, rnd, 3000, 2, () => 'rgba(0,0,0,0.1)');
    r.fillStyle = '#8a8a8a';
    r.fillRect(0, 0, s, s);
  });
}

/** Flat canvas texture with Persian text (signs, posters). RTL is native to canvas when direction = 'rtl'. */
/** Largest font size (up to `max`) at which every line fits in `maxW` pixels. */
function fitFont(ctx: CanvasRenderingContext2D, lines: string[], max: number, maxW: number, weight: number): number {
  let fs = max;
  for (; fs > 10; fs -= 2) {
    ctx.font = `${weight} ${fs}px Vazirmatn, Tahoma, sans-serif`;
    if (lines.every((line) => ctx.measureText(line).width <= maxW)) break;
  }
  return fs;
}

export function textSign(
  lines: string[],
  opts: { w?: number; h?: number; bg?: string; fg?: string; border?: string; font?: number; weight?: number } = {},
): THREE.CanvasTexture {
  const w = opts.w ?? 512;
  const hh = opts.h ?? 128;
  const [c, ctx] = canvas(w, hh);
  ctx.fillStyle = opts.bg ?? '#f1ead6';
  ctx.fillRect(0, 0, w, hh);
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = Math.max(4, w / 64);
    ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, w - ctx.lineWidth, hh - ctx.lineWidth);
  }
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = opts.fg ?? '#1d2b28';
  // smaller than the line slot, then shrunk until the widest line fits inside the border
  const weight = opts.weight ?? 700;
  const fs = fitFont(ctx, lines, opts.font ?? Math.floor((hh / (lines.length + 1)) * 0.78), w * 0.84, weight);
  ctx.font = `${weight} ${fs}px Vazirmatn, Tahoma, sans-serif`;
  lines.forEach((line, i) => {
    ctx.fillText(line, w / 2, (hh / (lines.length + 1)) * (i + 1));
  });
  // paper age
  const rnd = createSeededRandom(lines.join('').length * 13 + w);
  blotches(ctx, Math.max(w, hh), rnd, 6, Math.max(w, hh) / 5, 'rgba(120,90,40,0.08)');
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

export function chalkboardTexture(lines: string[]): THREE.CanvasTexture {
  const [c, ctx] = canvas(1024, 410);
  ctx.fillStyle = '#25402f';
  ctx.fillRect(0, 0, 1024, 410);
  const rnd = createSeededRandom(5);
  blotches(ctx, 1024, rnd, 30, 140, 'rgba(220,230,220,0.06)');
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(235,240,230,0.85)';
  // keep text clear of the atom drawing on the left
  const fs = fitFont(ctx, lines, 38, 620, 600);
  ctx.font = `600 ${fs}px Vazirmatn, Tahoma, sans-serif`;
  lines.forEach((line, i) => ctx.fillText(line, 980, 80 + i * 66));
  ctx.strokeStyle = 'rgba(235,240,230,0.5)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(200, 220, 90, 0, Math.PI * 2);
  ctx.moveTo(110, 220);
  ctx.lineTo(290, 220);
  ctx.stroke();
  ctx.font = '500 30px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText('E = mc²', 300, 360);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function snowflakeSprite(): THREE.CanvasTexture {
  const [c, ctx] = canvas(64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.5)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function glowSprite(color = '255,240,210'): THREE.CanvasTexture {
  const [c, ctx] = canvas(128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, `rgba(${color},0.9)`);
  g.addColorStop(0.25, `rgba(${color},0.35)`);
  g.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
