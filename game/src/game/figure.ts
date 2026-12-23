import * as THREE from 'three';

/** Stand-in used only if a character's GLB is missing, so the game stays playable. */
export function standInFigure(tint: number): THREE.Group {
  const g = new THREE.Group();
  const coat = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.9 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xb98a6a, roughness: 0.6 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.8, 6, 12), coat);
  body.position.y = 1.0;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), skin);
  head.position.y = 1.68;
  head.scale.set(0.9, 1.15, 1);
  g.add(body, head);
  g.traverse((o) => ((o as THREE.Mesh).castShadow = true));
  return g;
}
