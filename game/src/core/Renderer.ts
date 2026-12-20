import * as THREE from 'three';
import type { Quality } from '../world/Level';

export function createRenderer(canvas: HTMLCanvasElement, quality: Quality): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: quality === 'high',
    alpha: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = quality !== 'low';
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return renderer;
}

/**
 * Screen effects (vignette, threat pulse, capture flash) are a CSS overlay
 * instead of a post-processing pass: zero extra GPU passes.
 */
export class ScreenFx {
  private readonly el = document.getElementById('fx-overlay');
  private last = { threat: -1, meter: -1, flash: -1 };

  update(threat: number, meter01: number, flash: number): void {
    if (!this.el) return;
    const q = (v: number) => Math.round(v * 50) / 50;
    const t = q(threat);
    const m = q(meter01);
    const f = q(flash);
    if (t === this.last.threat && m === this.last.meter && f === this.last.flash) return;
    this.last = { threat: t, meter: m, flash: f };
    this.el.style.setProperty('--threat', String(t));
    this.el.style.setProperty('--meter', String(m));
    this.el.style.setProperty('--flash', String(f));
    this.el.classList.toggle('danger', Math.max(t, m) > 0.7);
  }
}

export function resizeRenderer(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, maxDpr: number): boolean {
  const canvas = renderer.domElement;
  const width = Math.max(1, Math.floor(canvas.clientWidth));
  const height = Math.max(1, Math.floor(canvas.clientHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const bufferWidth = Math.floor(width * dpr);
  const bufferHeight = Math.floor(height * dpr);
  const needsResize = canvas.width !== bufferWidth || canvas.height !== bufferHeight;
  if (needsResize) {
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  return needsResize;
}
