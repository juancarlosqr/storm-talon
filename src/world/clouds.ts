import * as THREE from 'three';
import { mulberry32, Noise2D } from '../core/noise.ts';
import type { CloudDef, SkyDef } from './worlds.ts';

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 iOffset;
attribute vec2 iData; // size, brightness
uniform float uFogNear;
uniform float uFogFar;
varying vec2 vUv;
varying float vFog;
varying float vFade;
varying float vLight;
varying float vBright;
void main() {
  vec4 mv = viewMatrix * vec4(iOffset, 1.0);
  vec2 p = position.xy * iData.x;
  mv.xy += p;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
  float d = length(mv.xyz);
  vFog = smoothstep(uFogNear, uFogFar, d);
  vFade = smoothstep(80.0, 700.0, d);
  // How far up (in world space) this corner sits, so tops stay lit when the camera rolls.
  vLight = (viewMatrix[1][0] * p.x + viewMatrix[1][1] * p.y) / iData.x + 0.5;
  vBright = iData.y;
  vUv = uv;
}`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform vec3 uFogColor;
uniform vec3 uLit;
uniform vec3 uShade;
varying vec2 vUv;
varying float vFog;
varying float vFade;
varying float vLight;
varying float vBright;
void main() {
  #include <logdepthbuf_fragment>
  float a = texture2D(uMap, vUv).a * vFade * 0.88;
  if (a < 0.006) discard;
  vec3 col = mix(uShade, uLit, smoothstep(0.1, 0.85, vLight)) * vBright;
  col = mix(col, uFogColor, vFog * 0.85);
  a *= 1.0 - vFog * 0.6;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function puffTexture(): THREE.CanvasTexture {
  const s = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  const rnd = mulberry32(21);
  const blob = (x: number, y: number, r: number, a: number): void => {
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(255,255,255,${a})`);
    grd.addColorStop(0.55, `rgba(255,255,255,${a * 0.55})`);
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  blob(s / 2, s / 2, s * 0.46, 0.75);
  for (let i = 0; i < 16; i++) {
    const ang = rnd() * Math.PI * 2;
    const rad = rnd() * s * 0.24;
    blob(s / 2 + Math.cos(ang) * rad, s / 2 + Math.sin(ang) * rad, s * (0.12 + rnd() * 0.14), 0.4);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  // Built once and reused by every world.
  tex.userData.shared = true;
  return tex;
}

let puff: THREE.CanvasTexture | null = null;

/** A scattered deck of cumulus built from camera-facing puffs in one draw call. */
export function createClouds(def: CloudDef, sky: SkyDef): THREE.Mesh {
  const rnd = mulberry32(def.seed);
  const noise = new Noise2D(def.seed + 35);
  const offsets: number[] = [];
  const data: number[] = [];

  const SPAN = 34000;
  let tries = 0;
  let clusters = 0;
  while (clusters < def.clusters && tries < 6000) {
    tries++;
    const cx = (rnd() * 2 - 1) * SPAN;
    const cz = (rnd() * 2 - 1) * SPAN;
    // Group clouds into banks with clear lanes between them.
    if (noise.fbm(cx / 9000, cz / 9000, 2) < def.cover) continue;
    clusters++;
    const cy = def.minY + rnd() * (def.maxY - def.minY);
    const spread = (500 + rnd() * 1100) * def.size;
    const puffs = 6 + Math.floor(rnd() * 9);
    for (let i = 0; i < puffs; i++) {
      const ox = (rnd() * 2 - 1) * spread;
      const oz = (rnd() * 2 - 1) * spread;
      const edge = Math.hypot(ox, oz) / (spread * 1.4);
      const oy = (rnd() - 0.25) * 260 * def.size * (1 - edge);
      offsets.push(cx + ox, cy + oy, cz + oz);
      data.push((650 + rnd() * 900) * def.size * (1.15 - edge * 0.5), 0.9 + rnd() * 0.14);
    }
  }

  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  geo.setAttribute('iOffset', new THREE.InstancedBufferAttribute(new Float32Array(offsets), 3));
  geo.setAttribute('iData', new THREE.InstancedBufferAttribute(new Float32Array(data), 2));
  geo.instanceCount = data.length / 2;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: (puff ??= puffTexture()) },
      uFogColor: { value: sky.horizon },
      uFogNear: { value: sky.fogNear },
      uFogFar: { value: sky.fogFar },
      uLit: { value: def.lit },
      uShade: { value: def.shade },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}
