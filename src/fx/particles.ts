import * as THREE from 'three';

const MAX = 9000;
const STRIDE = 17;
// Layout per particle: x y z | vx vy vz | age life | size0 size1 | r g b a | additive drag gravity
const X = 0, VX = 3, AGE = 6, LIFE = 7, S0 = 8, S1 = 9, R = 10, A = 13, ADD = 14, DRAG = 15, GRAV = 16;

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 iPos;
attribute vec4 iColor;
attribute vec2 iParams; // size, additive
uniform float uFogNear;
uniform float uFogFar;
varying vec2 vUv;
varying vec4 vColor;
varying float vAdd;
varying float vFog;
void main() {
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  mv.xy += position.xy * iParams.x;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
  vFog = smoothstep(uFogNear, uFogFar, length(mv.xyz));
  vUv = uv;
  vColor = iColor;
  vAdd = iParams.y;
}`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform vec3 uFogColor;
varying vec2 vUv;
varying vec4 vColor;
varying float vAdd;
varying float vFog;
void main() {
  #include <logdepthbuf_fragment>
  float a = texture2D(uMap, vUv).a * vColor.a;
  if (a < 0.003) discard;
  vec3 c = mix(vColor.rgb, uFogColor, vFog * (1.0 - vAdd) * 0.8);
  a *= 1.0 - vFog * vAdd * 0.7;
  vec3 o = linearToOutputTexel(vec4(c, 1.0)).rgb;
  // Premultiplied output: vAdd = 1 gives pure additive glow, 0 gives normal smoke.
  gl_FragColor = vec4(o * a, a * (1.0 - vAdd));
}`;

function softDot(): THREE.CanvasTexture {
  const s = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.62)');
  grd.addColorStop(0.7, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Pooled billboard particles (smoke, fire, sparks, flares) in a single draw call. */
export class Particles {
  readonly mesh: THREE.Mesh;
  count = 0;
  /** Colour of the dust thrown up when something hits land; set per world. */
  dust: [number, number, number] = [0.5, 0.5, 0.42];
  private mat: THREE.ShaderMaterial;
  private d = new Float32Array(MAX * STRIDE);
  private aPos: THREE.InstancedBufferAttribute;
  private aColor: THREE.InstancedBufferAttribute;
  private aParams: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;

  constructor() {
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('uv', base.getAttribute('uv'));
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.aColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.aParams = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
    for (const a of [this.aPos, this.aColor, this.aParams]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', this.aPos);
    geo.setAttribute('iColor', this.aColor);
    geo.setAttribute('iParams', this.aParams);
    geo.instanceCount = 0;
    this.geo = geo;

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: softDot() },
        uFogColor: { value: new THREE.Color(0xbcd3e6) },
        uFogNear: { value: 3500 },
        uFogFar: { value: 60000 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mat = mat;
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  /** Match the haze of the current world. */
  setFog(color: THREE.Color, near: number, far: number): void {
    const u = this.mat.uniforms;
    (u.uFogColor.value as THREE.Color).copy(color);
    u.uFogNear.value = near;
    u.uFogFar.value = far;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size0: number, size1: number,
    r: number, g: number, b: number, a: number,
    additive: number, drag = 0, gravity = 0,
  ): void {
    if (this.count >= MAX) return;
    const d = this.d;
    const o = this.count++ * STRIDE;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + VX] = vx; d[o + VX + 1] = vy; d[o + VX + 2] = vz;
    d[o + AGE] = 0; d[o + LIFE] = life;
    d[o + S0] = size0; d[o + S1] = size1;
    d[o + R] = r; d[o + R + 1] = g; d[o + R + 2] = b; d[o + A] = a;
    d[o + ADD] = additive; d[o + DRAG] = drag; d[o + GRAV] = gravity;
  }

  update(dt: number): void {
    const d = this.d;
    const pos = this.aPos.array as Float32Array;
    const col = this.aColor.array as Float32Array;
    const par = this.aParams.array as Float32Array;
    let i = 0;
    while (i < this.count) {
      const o = i * STRIDE;
      const age = d[o + AGE] + dt;
      if (age >= d[o + LIFE]) {
        // Swap-remove: pull the last live particle into this slot and re-test it.
        const last = (this.count - 1) * STRIDE;
        if (last !== o) d.copyWithin(o, last, last + STRIDE);
        this.count--;
        continue;
      }
      d[o + AGE] = age;
      const k = Math.max(0, 1 - d[o + DRAG] * dt);
      d[o + VX] *= k;
      d[o + VX + 1] = d[o + VX + 1] * k - d[o + GRAV] * dt;
      d[o + VX + 2] *= k;
      d[o + X] += d[o + VX] * dt;
      d[o + X + 1] += d[o + VX + 1] * dt;
      d[o + X + 2] += d[o + VX + 2] * dt;

      const t = age / d[o + LIFE];
      const f = 1 - t;
      pos[i * 3] = d[o + X];
      pos[i * 3 + 1] = d[o + X + 1];
      pos[i * 3 + 2] = d[o + X + 2];
      col[i * 4] = d[o + R];
      col[i * 4 + 1] = d[o + R + 1];
      col[i * 4 + 2] = d[o + R + 2];
      col[i * 4 + 3] = d[o + A] * Math.min(1, t * 12) * f * Math.sqrt(f);
      par[i * 2] = d[o + S0] + (d[o + S1] - d[o + S0]) * Math.sqrt(t);
      par[i * 2 + 1] = d[o + ADD];
      i++;
    }
    this.geo.instanceCount = this.count;
    this.aPos.needsUpdate = true;
    this.aColor.needsUpdate = true;
    this.aParams.needsUpdate = true;
  }

  clear(): void {
    this.count = 0;
    this.geo.instanceCount = 0;
  }

  // ---- emitters -----------------------------------------------------------

  explosion(p: THREE.Vector3, v: THREE.Vector3, scale = 1): void {
    const R1 = (): number => Math.random() * 2 - 1;
    for (let i = 0; i < 26; i++) {
      const sp = 28 * scale;
      this.spawn(
        p.x + R1() * 4 * scale, p.y + R1() * 4 * scale, p.z + R1() * 4 * scale,
        v.x * 0.3 + R1() * sp, v.y * 0.3 + R1() * sp, v.z * 0.3 + R1() * sp,
        0.5 + Math.random() * 0.7, 10 * scale, (38 + Math.random() * 30) * scale,
        1.0, 0.52 + Math.random() * 0.3, 0.14, 0.9, 1, 2.2, 0,
      );
    }
    for (let i = 0; i < 22; i++) {
      const sp = 20 * scale;
      const g = 0.1 + Math.random() * 0.14;
      this.spawn(
        p.x + R1() * 6 * scale, p.y + R1() * 6 * scale, p.z + R1() * 6 * scale,
        v.x * 0.25 + R1() * sp, v.y * 0.25 + R1() * sp + 6, v.z * 0.25 + R1() * sp,
        2.4 + Math.random() * 2.6, 16 * scale, (60 + Math.random() * 50) * scale,
        g, g, g * 1.05, 0.62, 0, 1.2, -1.5,
      );
    }
    for (let i = 0; i < 30; i++) {
      const sp = 150 * scale;
      this.spawn(
        p.x, p.y, p.z,
        v.x * 0.5 + R1() * sp, v.y * 0.5 + R1() * sp, v.z * 0.5 + R1() * sp,
        0.6 + Math.random() * 1.1, 3.2 * scale, 1.2,
        1.0, 0.8, 0.4, 1, 1, 0.8, 22,
      );
    }
  }

  hitSpark(p: THREE.Vector3, v: THREE.Vector3): void {
    for (let i = 0; i < 7; i++) {
      this.spawn(
        p.x, p.y, p.z,
        v.x + (Math.random() * 2 - 1) * 55, v.y + (Math.random() * 2 - 1) * 55, v.z + (Math.random() * 2 - 1) * 55,
        0.2 + Math.random() * 0.3, 1.5, 0.5,
        1.0, 0.85, 0.5, 1, 1, 1, 10,
      );
    }
    this.spawn(p.x, p.y, p.z, v.x, v.y, v.z, 0.5, 2.5, 8, 0.3, 0.3, 0.3, 0.4, 0, 2, 0);
  }

  groundPuff(p: THREE.Vector3, water: boolean): void {
    const [r, g, b] = water ? [0.92, 0.92, 0.98] : this.dust;
    for (let i = 0; i < 3; i++) {
      this.spawn(
        p.x, p.y + 1, p.z,
        (Math.random() * 2 - 1) * 6, 14 + Math.random() * 18, (Math.random() * 2 - 1) * 6,
        0.7 + Math.random() * 0.6, 4, 16,
        r, g, b, 0.55, 0, 1.4, 14,
      );
    }
  }

  /** Catapult steam: a low white puff that hangs over the deck. */
  steam(x: number, y: number, z: number, scale = 1): void {
    const g = 0.9 + Math.random() * 0.1;
    this.spawn(
      x + (Math.random() * 2 - 1) * 1.5, y, z + (Math.random() * 2 - 1) * 1.5,
      (Math.random() * 2 - 1) * 3, 1.5 + Math.random() * 3, (Math.random() * 2 - 1) * 3,
      1.2 + Math.random() * 1.4, 2.5 * scale, (9 + Math.random() * 7) * scale,
      g, g, g, 0.42, 0, 0.8, -0.6,
    );
  }

  splash(p: THREE.Vector3, scale = 1): void {
    for (let i = 0; i < 26; i++) {
      this.spawn(
        p.x + (Math.random() * 2 - 1) * 12, 2, p.z + (Math.random() * 2 - 1) * 12,
        (Math.random() * 2 - 1) * 26 * scale, (40 + Math.random() * 70) * scale, (Math.random() * 2 - 1) * 26 * scale,
        1.6 + Math.random() * 1.4, 14 * scale, 46 * scale,
        0.93, 0.96, 1.0, 0.7, 0, 0.6, 30,
      );
    }
  }

  missileSmoke(x: number, y: number, z: number): void {
    const g = 0.86 + Math.random() * 0.1;
    this.spawn(
      x, y, z,
      (Math.random() * 2 - 1) * 2.5, (Math.random() * 2 - 1) * 2.5 + 1, (Math.random() * 2 - 1) * 2.5,
      2.2 + Math.random() * 1.3, 2.6, 15 + Math.random() * 7,
      g, g, g, 0.5, 0, 0.3, 0,
    );
  }

  missileFlame(x: number, y: number, z: number): void {
    this.spawn(x, y, z, 0, 0, 0, 0.09, 9, 4, 1.0, 0.75, 0.35, 1, 1);
  }

  contrail(x: number, y: number, z: number, alpha: number, life = 3.2, size = 7): void {
    this.spawn(x, y, z, 0, 0, 0, life, 1.8, size, 0.95, 0.97, 1.0, alpha, 0, 0, 0);
  }

  damageSmoke(p: THREE.Vector3, heavy: boolean): void {
    const g = heavy ? 0.1 : 0.28;
    this.spawn(
      p.x + (Math.random() * 2 - 1) * 2, p.y + (Math.random() * 2 - 1) * 2, p.z + (Math.random() * 2 - 1) * 2,
      (Math.random() * 2 - 1) * 4, 2 + Math.random() * 4, (Math.random() * 2 - 1) * 4,
      1.8 + Math.random() * 1.6, 5, heavy ? 34 : 20,
      g, g, g, heavy ? 0.6 : 0.38, 0, 0.4, -1,
    );
  }

  fire(p: THREE.Vector3, v: THREE.Vector3): void {
    this.spawn(
      p.x + (Math.random() * 2 - 1) * 3, p.y + (Math.random() * 2 - 1) * 3, p.z + (Math.random() * 2 - 1) * 3,
      v.x * 0.6, v.y * 0.6, v.z * 0.6,
      0.3 + Math.random() * 0.3, 12, 5,
      1.0, 0.5 + Math.random() * 0.25, 0.12, 0.85, 1, 1.5, 0,
    );
  }

  flare(p: THREE.Vector3): void {
    this.spawn(p.x, p.y, p.z, 0, 0, 0, 0.12, 20, 9, 1.0, 0.95, 0.8, 1, 1);
    if (Math.random() < 0.6) {
      this.spawn(
        p.x, p.y, p.z,
        (Math.random() * 2 - 1) * 3, 3, (Math.random() * 2 - 1) * 3,
        1.6, 3, 12,
        0.9, 0.9, 0.9, 0.34, 0, 0.3, 0,
      );
    }
  }
}
