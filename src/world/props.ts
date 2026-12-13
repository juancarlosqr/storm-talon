import * as THREE from 'three';
import { clamp } from '../core/math.ts';
import { mulberry32 } from '../core/noise.ts';
import { bergProfile, bergRadius, type Berg, type Obstacles } from './obstacles.ts';
import type { Terrain } from './terrain.ts';
import { CITY, cityMask } from './worlds.ts';

// ---------------------------------------------------------------------------
// Icebergs
// ---------------------------------------------------------------------------

const RINGS = [0, 0.34, 0.6, 0.8, 0.905, 0.955, 1];
const SEGS = 22;

/** Scatters icebergs over open water and registers each one for collision. */
export function buildIcebergs(terrain: Terrain, obstacles: Obstacles): THREE.Mesh {
  const rnd = mulberry32(5150);
  const bergs: Berg[] = [];
  let tries = 0;
  while (bergs.length < 64 && tries < 5000) {
    tries++;
    const ang = rnd() * Math.PI * 2;
    const rad = Math.sqrt(rnd()) * 22500;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    const tabular = rnd() < 0.58;
    const R = tabular ? 260 + rnd() ** 2 * 760 : 120 + rnd() * 260;
    const H = tabular ? 26 + rnd() * 44 : 60 + rnd() * 120;

    // Deep, ice-free water under the whole footprint, and well clear of the carrier's launch lane.
    if (terrain.laneDistance(x, z) < 2100 + R) continue;
    let open = terrain.heightAt(x, z) < -40;
    for (let k = 0; k < 8 && open; k++) {
      const a = (k / 8) * Math.PI * 2;
      open = terrain.heightAt(x + Math.cos(a) * R * 1.25, z + Math.sin(a) * R * 1.25) < -40;
    }
    if (!open) continue;
    if (bergs.some((b) => Math.hypot(b.x - x, b.z - z) < (b.R + R) * 1.5)) continue;

    bergs.push({
      x,
      z,
      R,
      H,
      tabular,
      a2: 0.1 + rnd() * 0.14,
      a3: 0.05 + rnd() * 0.1,
      a5: 0.02 + rnd() * 0.05,
      p2: rnd() * 6.283,
      p3: rnd() * 6.283,
      p5: rnd() * 6.283,
    });
  }

  const perBerg = 1 + (RINGS.length - 1) * SEGS;
  const pos = new Float32Array(bergs.length * perBerg * 3);
  const col = new Float32Array(bergs.length * perBerg * 3);
  const idx: number[] = [];
  const snow = new THREE.Color(0xf7fafc);
  const face = new THREE.Color(0x9fcbe0);
  const water = new THREE.Color(0x5fa9c9);
  const c = new THREE.Color();

  bergs.forEach((b, bi) => {
    obstacles.addBerg(b);
    const base = bi * perBerg;
    const put = (i: number, x: number, y: number, z: number, tone: THREE.Color): void => {
      const shade = 0.94 + rnd() * 0.1;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      col[i * 3] = tone.r * shade;
      col[i * 3 + 1] = tone.g * shade;
      col[i * 3 + 2] = tone.b * shade;
    };
    put(base, b.x, bergProfile(b, 0, 0), b.z, snow);
    for (let r = 1; r < RINGS.length; r++) {
      for (let s = 0; s < SEGS; s++) {
        const th = (s / SEGS) * Math.PI * 2;
        const d = RINGS[r];
        const rr = bergRadius(b, th) * d;
        // The outline dips under the surface so no gap shows at the waterline.
        const y = d >= 1 ? -5 : bergProfile(b, th, d);
        const up = clamp(y / b.H, 0, 1);
        // White on top, blue on the cliffs, deeper blue where the sea washes it.
        if (d >= 1) c.copy(water);
        else if (b.tabular) c.copy(d > 0.85 ? face : snow);
        else c.copy(face).lerp(snow, clamp(up * 1.6, 0, 1));
        put(base + 1 + (r - 1) * SEGS + s, b.x + Math.cos(th) * rr, y, b.z + Math.sin(th) * rr, c);
      }
    }
    for (let s = 0; s < SEGS; s++) {
      const s1 = (s + 1) % SEGS;
      idx.push(base, base + 1 + s1, base + 1 + s);
      for (let r = 1; r < RINGS.length - 1; r++) {
        const a = base + 1 + (r - 1) * SEGS;
        const o = a + SEGS;
        idx.push(a + s, a + s1, o + s, a + s1, o + s1, o + s);
      }
    }
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.55,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  );
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------
// City
// ---------------------------------------------------------------------------

const BAY = 3.6; // metres per window bay
const FLOOR = 3.4; // metres per storey
const TILE = 4; // the facade texture holds a 4 x 4 block of windows

/** A small tile of windows, repeated across every wall. */
function facadeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const s = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  const rnd = mulberry32(606);
  g.fillStyle = '#dcdcd8';
  g.fillRect(0, 0, s, s);
  const glass = ['#22303d', '#2c3f50', '#1b2731', '#3b556b', '#5f7f99', '#2a3a48'];
  const step = s / TILE;
  for (let j = 0; j < TILE; j++) {
    for (let i = 0; i < TILE; i++) {
      g.fillStyle = glass[Math.floor(rnd() * glass.length)];
      g.fillRect(i * step + 4, j * step + 6, step - 8, step - 11);
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

const CONCRETE = [0xbcb7ad, 0xa9a59d, 0x8f969d, 0xc9c2b4, 0x9d9288, 0xb3a898, 0x7f8790];
const GLASS = [0x6f93b0, 0x7fa3b8, 0x55768f, 0x8fb0bd, 0x4a657a, 0x9aa8b4, 0x5f8a9a];

/** Fills the city footprint with blocks of buildings and registers each one for collision. */
export function buildCity(terrain: Terrain, obstacles: Obstacles, maxAnisotropy: number): THREE.Group {
  const rnd = mulberry32(2024);
  const wallPos: number[] = [];
  const wallUv: number[] = [];
  const wallCol: number[] = [];
  const flatPos: number[] = [];
  const flatCol: number[] = [];
  const c = new THREE.Color();

  const quad = (
    out: number[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
  ): void => {
    out.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  };
  const tint = (out: number[], color: THREE.Color, k: number): void => {
    for (let i = 0; i < 6; i++) out.push(color.r * k, color.g * k, color.b * k);
  };

  /** One box: four textured walls and a plain roof. `plain` drops the windows (piers, podiums). */
  const block = (x: number, z: number, w: number, d: number, y0: number, y1: number, hex: number, plain = false): void => {
    const x0 = x - w / 2;
    const x1 = x + w / 2;
    const z0 = z - d / 2;
    const z1 = z + d / 2;
    c.set(hex);
    const sides: [number, number, number, number, number][] = [
      [x0, z1, x1, z1, w],
      [x1, z1, x1, z0, d],
      [x1, z0, x0, z0, w],
      [x0, z0, x0, z1, d],
    ];
    for (const [ax, az, bx, bz, len] of sides) {
      if (plain) {
        quad(flatPos, ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az);
        tint(flatCol, c, 0.9);
        continue;
      }
      quad(wallPos, ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az);
      const u = len / (BAY * TILE);
      const v = (y1 - y0) / (FLOOR * TILE);
      wallUv.push(0, 0, u, 0, u, v, 0, 0, u, v, 0, v);
      tint(wallCol, c, 1);
    }
    quad(flatPos, x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0);
    tint(flatCol, c, plain ? 1 : 0.55);
    obstacles.addBox(x, z, w / 2, d / 2, y1);
  };

  const PITCH = 150;
  const LOT = 116;
  const core = { x: CITY.x + 350, z: CITY.z + 700 };
  const second = { x: CITY.x - 2300, z: CITY.z + 250 };
  const nx = Math.ceil(CITY.rx / PITCH);
  const nz = Math.ceil(CITY.rz / PITCH);

  for (let iz = -nz; iz <= nz; iz++) {
    for (let ix = -nx; ix <= nx; ix++) {
      // Two wide boulevards cross at the centre: open lanes to fly down.
      if (ix === 0 || iz === 0) continue;
      const bx = CITY.x + ix * PITCH;
      const bz = CITY.z + iz * PITCH;
      const mask = cityMask(bx, bz);
      if (mask < 0.2) continue;
      const ground = terrain.heightAt(bx, bz);
      if (ground < 5 || ground > 60) continue;
      let level = true;
      for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        if (Math.abs(terrain.heightAt(bx + ox * LOT * 0.5, bz + oz * LOT * 0.5) - ground) > 5) level = false;
      }
      if (!level) continue;

      const d1 = Math.hypot(bx - core.x, bz - core.z);
      const d2 = Math.hypot(bx - second.x, bz - second.z);
      const density = Math.exp(-((d1 / 820) ** 2)) + 0.55 * Math.exp(-((d2 / 520) ** 2));
      const y0 = ground - 6;

      if (density > 0.42) {
        // Downtown: one tower per block, on a podium, sometimes with a setback crown.
        const w = 54 + rnd() * 34;
        const d = 54 + rnd() * 34;
        const h = Math.min(90 + density * (150 + rnd() * 190), 390);
        const hex = GLASS[Math.floor(rnd() * GLASS.length)];
        block(bx, bz, LOT, LOT, y0, ground + 10 + rnd() * 8, CONCRETE[Math.floor(rnd() * CONCRETE.length)]);
        if (rnd() < 0.45) {
          block(bx, bz, w, d, y0, ground + h * 0.72, hex);
          block(bx, bz, w * 0.62, d * 0.62, ground + h * 0.72, ground + h, hex);
        } else {
          block(bx, bz, w, d, y0, ground + h, hex);
        }
      } else if (density > 0.1 || mask > 0.8) {
        // Mid-rise: four lots to a block.
        for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          if (rnd() < 0.18) continue;
          const w = 40 + rnd() * 12;
          const d = 40 + rnd() * 12;
          const h = 18 + rnd() * 46 + density * 150 * rnd();
          const palette = rnd() < 0.3 + density ? GLASS : CONCRETE;
          block(bx + ox * LOT * 0.25, bz + oz * LOT * 0.25, w, d, y0, ground + h, palette[Math.floor(rnd() * palette.length)]);
        }
      } else {
        // Outskirts: low buildings with gaps between them.
        for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          if (rnd() < 0.45) continue;
          const w = 26 + rnd() * 22;
          const d = 26 + rnd() * 22;
          block(bx + ox * LOT * 0.25, bz + oz * LOT * 0.25, w, d, y0, ground + 7 + rnd() * 14, CONCRETE[Math.floor(rnd() * CONCRETE.length)]);
        }
      }
    }
  }

  // A landmark supertall in the heart of downtown, topped with a needle.
  const sx = CITY.x + 3 * PITCH;
  const sz = CITY.z + 5 * PITCH;
  const sg = terrain.heightAt(sx, sz);
  if (sg > 5) {
    block(sx, sz, 44, 44, sg - 6, sg + 430, 0x8fb0bd);
    block(sx, sz, 7, 7, sg + 430, sg + 500, 0xd8dde2, true);
  }

  // Harbour piers running out from the waterfront.
  for (const px of [CITY.x - 1500, CITY.x - 900, CITY.x - 300]) {
    let z = CITY.z;
    while (z < CITY.z + 6000 && terrain.heightAt(px, z) > 0.5) z += 20;
    block(px, z + 190, 30, 440, -10, 4.5, 0xa39f97, true);
  }

  const walls = new THREE.BufferGeometry();
  walls.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
  walls.setAttribute('uv', new THREE.Float32BufferAttribute(wallUv, 2));
  walls.setAttribute('color', new THREE.Float32BufferAttribute(wallCol, 3));
  walls.computeVertexNormals();
  const flats = new THREE.BufferGeometry();
  flats.setAttribute('position', new THREE.Float32BufferAttribute(flatPos, 3));
  flats.setAttribute('color', new THREE.Float32BufferAttribute(flatCol, 3));
  flats.computeVertexNormals();

  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(
      walls,
      new THREE.MeshStandardMaterial({
        map: facadeTexture(maxAnisotropy),
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.3,
      }),
    ),
    new THREE.Mesh(flats, new THREE.MeshLambertMaterial({ vertexColors: true })),
  );
  for (const m of group.children) m.frustumCulled = false;
  return group;
}
