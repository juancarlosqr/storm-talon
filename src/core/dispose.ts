import * as THREE from 'three';

/**
 * Frees the GPU resources of everything under `root`. Textures tagged with
 * `userData.shared` are cached elsewhere and left alone.
 */
export function disposeTree(root: THREE.Object3D): void {
  const seen = new Set<object>();
  const once = (o: object): boolean => {
    if (seen.has(o)) return false;
    seen.add(o);
    return true;
  };
  const freeTexture = (t: unknown): void => {
    if (t instanceof THREE.Texture && !t.userData.shared && once(t)) t.dispose();
  };
  const freeMaterial = (m: THREE.Material): void => {
    if (!once(m)) return;
    for (const value of Object.values(m)) freeTexture(value);
    if (m instanceof THREE.ShaderMaterial) {
      for (const u of Object.values(m.uniforms)) freeTexture(u.value);
    }
    m.dispose();
  };
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && once(mesh.geometry)) mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach(freeMaterial);
    else if (mat) freeMaterial(mat);
  });
}
