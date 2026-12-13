import * as THREE from 'three';
import type { SkyDef } from './worlds.ts';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uSunColor;
uniform float uSunDisc;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, 1.0 - pow(1.0 - h, 3.2));
  float s = max(dot(d, uSunDir), 0.0);
  float haze = pow(1.0 - h, 6.0);
  col += uSunColor * (pow(s, 10.0) * 0.14 * (0.35 + haze) + pow(s, 90.0) * 0.16 + pow(s, 900.0) * 0.5);
  col += uSunColor * smoothstep(0.99989, 0.99996, s) * uSunDisc;
  // Below the horizon the dome matches the fog, so far ocean blends into it.
  col = mix(uHorizon, col, smoothstep(-0.015, 0.004, d.y));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function skyMaterial(sky: SkyDef, sunDisc: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sky.sunDir },
      uHorizon: { value: sky.horizon },
      uZenith: { value: sky.zenith },
      uSunColor: { value: sky.sunColor },
      uSunDisc: { value: sunDisc },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
}

/** Sky dome. Keep it centred on the camera every frame. */
export function createSky(sky: SkyDef): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMaterial(sky, 8));
  mesh.scale.setScalar(5000);
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;
  return mesh;
}

/** Bakes the sky into a prefiltered environment map for reflections on jets and water. */
export function createEnvironment(renderer: THREE.WebGLRenderer, sky: SkyDef): THREE.WebGLRenderTarget {
  const envScene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMaterial(sky, 2));
  dome.scale.setScalar(50);
  envScene.add(dome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0, 0.1, 200);
  pmrem.dispose();
  dome.geometry.dispose();
  (dome.material as THREE.Material).dispose();
  return rt;
}

export function createLights(sky: SkyDef): THREE.Group {
  const group = new THREE.Group();
  const sun = new THREE.DirectionalLight(sky.sunColor, sky.sunIntensity);
  sun.position.copy(sky.sunDir).multiplyScalar(1000);
  group.add(sun, new THREE.HemisphereLight(sky.hemiSky, sky.hemiGround, sky.hemiIntensity));
  return group;
}
