import * as THREE from 'three';

/** The player's phone: lies on Sediq's desk, then becomes the held light. Origin at the centre, screen facing +Z. */
export function buildPhone(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'Phone';
  const shell = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.35, metalness: 0.5 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.155, 0.009), shell);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.068, 0.144), new THREE.MeshBasicMaterial({ map: screenTexture() }));
  screen.position.z = 0.0051;
  screen.name = 'screen';
  const camera = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.028, 0.004), shell);
  camera.position.set(0.018, 0.056, -0.006);
  const led = new THREE.Mesh(new THREE.CircleGeometry(0.005, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  led.rotation.y = Math.PI;
  led.position.set(0.018, 0.056, -0.0085);
  led.name = 'lens';
  g.add(body, screen, camera, led);
  return g;
}

function screenTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 136;
  c.height = 288;
  const ctx = c.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 0, 288);
  bg.addColorStop(0, '#1b3350');
  bg.addColorStop(1, '#0a121e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 136, 288);
  ctx.fillStyle = '#cfe2f5';
  ctx.textAlign = 'center';
  ctx.font = '700 34px Vazirmatn, sans-serif';
  ctx.fillText('۱۲:۱۷', 68, 74);
  ctx.fillStyle = 'rgba(207,226,245,0.25)';
  for (let i = 0; i < 3; i++) ctx.fillRect(16, 110 + i * 34, 104, 24);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
