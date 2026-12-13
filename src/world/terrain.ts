import * as THREE from 'three';
import { Noise2D, mulberry32 } from '../core/noise.ts';
import { lerp, smoothstep } from '../core/math.ts';
import type { OceanDef, WorldDef } from './worlds.ts';

/** Radius of the combat area. Beyond it the player is told to turn back. */
export const WORLD_RADIUS = 22000;

/** How far ahead of the carrier the sea is kept clear for the launch. */
const LANE_AHEAD = 5500;
const LANE_ASTERN = 700;

/**
 * Procedural height field for one world. Heights live in a grid that is both
 * the render mesh and the collision surface, so what you see is what you hit.
 */
export class Terrain {
  readonly size = 56000;
  readonly segs = 336;
  readonly cell: number;
  readonly heights: Float32Array;
  readonly def: WorldDef;
  private noise: Noise2D;
  // The carrier's launch lane, as a segment in the XZ plane.
  private ax: number;
  private az: number;
  private bx: number;
  private bz: number;

  constructor(def: WorldDef) {
    this.def = def;
    this.noise = new Noise2D(def.seed);
    const c = def.carrier;
    const fx = Math.sin(c.heading);
    const fz = -Math.cos(c.heading);
    this.ax = c.x - fx * LANE_ASTERN;
    this.az = c.z - fz * LANE_ASTERN;
    this.bx = c.x + fx * LANE_AHEAD;
    this.bz = c.z + fz * LANE_AHEAD;

    this.cell = this.size / this.segs;
    const n1 = this.segs + 1;
    const half = this.size / 2;
    this.heights = new Float32Array(n1 * n1);
    for (let iz = 0; iz < n1; iz++) {
      for (let ix = 0; ix < n1; ix++) {
        this.heights[iz * n1 + ix] = this.sample(-half + ix * this.cell, -half + iz * this.cell);
      }
    }
  }

  /** Distance from a point to the carrier's launch lane. */
  laneDistance(x: number, z: number): number {
    const dx = this.bx - this.ax;
    const dz = this.bz - this.az;
    let t = ((x - this.ax) * dx + (z - this.az) * dz) / (dx * dx + dz * dz);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(x - (this.ax + dx * t), z - (this.az + dz * t));
  }

  /** Analytic height field, sampled once per grid vertex. */
  private sample(x: number, z: number): number {
    const h = this.def.height(x, z, this.noise);
    // Whatever the world wants to put there, the carrier and its launch lane stay open water.
    const k = smoothstep(1700, 4200, this.laneDistance(x, z));
    return k < 1 ? lerp(Math.min(h, -70), h, k) : h;
  }

  /** Height of the mesh surface at (x, z). Negative means under the sea. */
  heightAt(x: number, z: number): number {
    const half = this.size / 2;
    const fx = (x + half) / this.cell;
    const fz = (z + half) / this.cell;
    if (fx < 0 || fz < 0 || fx >= this.segs || fz >= this.segs) return -220;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const n1 = this.segs + 1;
    const h = this.heights;
    const a = h[iz * n1 + ix];
    const d = h[iz * n1 + ix + 1];
    const b = h[(iz + 1) * n1 + ix];
    const c = h[(iz + 1) * n1 + ix + 1];
    // Same diagonal split as the render triangles.
    return tx + tz <= 1 ? a + (d - a) * tx + (b - a) * tz : c + (b - c) * (1 - tx) + (d - c) * (1 - tz);
  }

  /** Solid surface height: terrain or sea level, whichever is higher. */
  groundAt = (x: number, z: number): number => Math.max(0, this.heightAt(x, z));

  buildMesh(): THREE.Mesh {
    const def = this.def;
    const n1 = this.segs + 1;
    const half = this.size / 2;
    const pos = new Float32Array(n1 * n1 * 3);
    const col = new Float32Array(n1 * n1 * 3);
    const rnd = mulberry32(99);

    const c = new THREE.Color();
    const deep = new THREE.Color(def.ocean.color);
    const [sr, sg, sb] = def.ocean.shallow;
    const H = (ix: number, iz: number): number =>
      this.heights[Math.min(n1 - 1, Math.max(0, iz)) * n1 + Math.min(n1 - 1, Math.max(0, ix))];

    for (let iz = 0; iz < n1; iz++) {
      for (let ix = 0; ix < n1; ix++) {
        const i = iz * n1 + ix;
        const x = -half + ix * this.cell;
        const z = -half + iz * this.cell;
        const h = this.heights[i];
        pos[i * 3] = x;
        pos[i * 3 + 1] = h;
        pos[i * 3 + 2] = z;

        if (h <= 0) {
          // Sea floor: bright in the shallows so it tints the water above, fading to the deep colour.
          const k = smoothstep(0, def.ocean.shallowDepth, -h);
          col[i * 3] = lerp(sr, deep.r, k);
          col[i * 3 + 1] = lerp(sg, deep.g, k);
          col[i * 3 + 2] = lerp(sb, deep.b, k);
          continue;
        }
        const slope =
          Math.hypot(H(ix + 1, iz) - H(ix - 1, iz), H(ix, iz + 1) - H(ix, iz - 1)) / (2 * this.cell);
        const tint = this.noise.noise(x / 900 + 40, z / 900 - 12) * 0.5 + 0.5;
        def.color(h, slope, tint, x, z, this.noise, c);
        const shade = 0.9 + rnd() * 0.2;
        col[i * 3] = c.r * shade;
        col[i * 3 + 1] = c.g * shade;
        col[i * 3 + 2] = c.b * shade;
      }
    }

    const idx = new Uint32Array(this.segs * this.segs * 6);
    let k = 0;
    for (let iz = 0; iz < this.segs; iz++) {
      for (let ix = 0; ix < this.segs; ix++) {
        const a = iz * n1 + ix;
        const d = a + 1;
        const b = a + n1;
        const cc = b + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = b;
        idx[k++] = cc;
        idx[k++] = d;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }
}

/** Tileable ripple normal map so the sea catches the sun in broken glints. */
function rippleNormalMap(size = 256): THREE.DataTexture {
  const rnd = mulberry32(5);
  const waves: { kx: number; ky: number; amp: number; ph: number }[] = [];
  for (let i = 0; i < 22; i++) {
    const kx = Math.round((rnd() * 2 - 1) * 9);
    const ky = Math.round((rnd() * 2 - 1) * 9);
    if (kx === 0 && ky === 0) continue;
    waves.push({ kx, ky, amp: 1 / (1 + Math.hypot(kx, ky)), ph: rnd() * Math.PI * 2 });
  }
  const data = new Uint8Array(size * size * 4);
  const tau = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let dx = 0;
      let dy = 0;
      const u = x / size;
      const v = y / size;
      for (const w of waves) {
        const cs = Math.cos(tau * (w.kx * u + w.ky * v) + w.ph) * w.amp;
        dx += cs * w.kx;
        dy += cs * w.ky;
      }
      const nx = -dx * 0.16;
      const ny = -dy * 0.16;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 4;
      data[i] = (nx * inv * 0.5 + 0.5) * 255;
      data[i + 1] = (ny * inv * 0.5 + 0.5) * 255;
      data[i + 2] = (inv * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  // Built once and reused by every world.
  tex.userData.shared = true;
  return tex;
}

let ripples: THREE.DataTexture | null = null;

export interface Ocean {
  group: THREE.Group;
  update(dt: number): void;
}

export function createOcean(def: OceanDef, maxAnisotropy: number): Ocean {
  const span = 400000;
  const normalMap = (ripples ??= rippleNormalMap());
  normalMap.repeat.set(span / 520, span / 520);
  normalMap.anisotropy = maxAnisotropy;

  const geo = new THREE.PlaneGeometry(span, span, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: def.color,
    roughness: def.roughness,
    metalness: def.metalness,
    normalMap,
    normalScale: new THREE.Vector2(def.normalScale, def.normalScale),
    transparent: def.opacity < 1,
    opacity: def.opacity,
  });
  const surface = new THREE.Mesh(geo, mat);
  surface.frustumCulled = false;
  // Always drawn before the other see-through things (flames, tracers, smoke) so it never paints over them.
  surface.renderOrder = -1;

  // A floor below everything, so the slightly see-through sea has the same
  // colour behind it out past the edge of the terrain mesh.
  const floor = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: def.color }));
  floor.position.y = -300;
  floor.frustumCulled = false;

  const group = new THREE.Group();
  group.add(floor, surface);
  return {
    group,
    update(dt: number): void {
      normalMap.offset.x += dt * 0.004;
      normalMap.offset.y += dt * 0.0026;
    },
  };
}
