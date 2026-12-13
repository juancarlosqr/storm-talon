import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math.ts';
import type { Noise2D } from '../core/noise.ts';

export type WorldId = 'islands' | 'desert' | 'polar' | 'coast';

export interface SkyDef {
  /** Direction pointing toward the sun. */
  sunDir: THREE.Vector3;
  horizon: THREE.Color;
  zenith: THREE.Color;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogNear: number;
  fogFar: number;
}

export interface OceanDef {
  color: number;
  roughness: number;
  metalness: number;
  normalScale: number;
  /** Slightly see-through, so the sea floor tints the shallows. */
  opacity: number;
  /** Sea-floor colour at the waterline. Deliberately over-bright: only a little of it shows through. */
  shallow: [number, number, number];
  /** Depth in metres at which the floor stops showing. */
  shallowDepth: number;
}

export interface CloudDef {
  seed: number;
  clusters: number;
  minY: number;
  maxY: number;
  /** Noise threshold for where cloud banks may form; lower means more sky is covered. */
  cover: number;
  size: number;
  lit: THREE.Color;
  shade: THREE.Color;
}

export interface WorldDef {
  id: WorldId;
  name: string;
  blurb: string;
  /** Shown over the launch sequence. */
  station: string;
  seed: number;
  /** Where the carrier sits. Heading 0 = north (-Z), clockwise positive. */
  carrier: { x: number; z: number; heading: number };
  sky: SkyDef;
  ocean: OceanDef;
  clouds: CloudDef;
  /** Colour of the dust kicked up when rounds hit land. */
  dust: [number, number, number];
  props: 'none' | 'icebergs' | 'city';
  /** Terrain height in metres; negative is sea floor. */
  height(x: number, z: number, n: Noise2D): number;
  /** Surface colour for a point above the waterline. */
  color(h: number, slope: number, tint: number, x: number, z: number, n: Noise2D, out: THREE.Color): void;
}

const col = (hex: number): THREE.Color => new THREE.Color(hex);
const _c = new THREE.Color();

/** Cheap repeatable 0..1 value per integer cell, for field patchworks. */
const cellHash = (ix: number, iz: number): number => {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

// ---------------------------------------------------------------------------
// Archipelago
// ---------------------------------------------------------------------------

const I_SAND = col(0xcbb98a);
const I_GRASS = col(0x6a913f);
const I_FOREST = col(0x2f5b2c);
const I_ROCK = col(0x77706a);
const I_SNOW = col(0xf1f4f7);

const ISLANDS: WorldDef = {
  id: 'islands',
  name: 'Archipelago',
  blurb: 'Green islands, tall peaks',
  station: 'Talon Reach',
  seed: 11,
  carrier: { x: 0, z: 15500, heading: 0 },
  sky: {
    sunDir: new THREE.Vector3(-0.42, 0.4, -0.81).normalize(),
    horizon: col(0xbcd3e6),
    zenith: col(0x1b58ad),
    sunColor: new THREE.Color(1.0, 0.92, 0.78),
    sunIntensity: 3.2,
    hemiSky: 0xc4dcff,
    hemiGround: 0x4c5a52,
    hemiIntensity: 1.25,
    fogNear: 3500,
    fogFar: 60000,
  },
  ocean: {
    color: 0x0f4368,
    roughness: 0.3,
    metalness: 0.35,
    normalScale: 0.32,
    opacity: 0.88,
    shallow: [0.3, 1.25, 1.15],
    shallowDepth: 34,
  },
  clouds: {
    seed: 4242,
    clusters: 150,
    minY: 1700,
    maxY: 4000,
    cover: 0.02,
    size: 1,
    lit: new THREE.Color(1.0, 0.985, 0.955),
    shade: new THREE.Color(0.6, 0.67, 0.78),
  },
  dust: [0.5, 0.5, 0.42],
  props: 'none',
  height(x, z, n) {
    const r = Math.hypot(x, z);
    const mask = 1 - smoothstep(18500, 26500, r);
    const base = n.fbm(x / 10500 + 3.1, z / 10500 - 7.7, 4) * 1.55 + 0.04;
    let h: number;
    if (base > 0) {
      const m = smoothstep(0.02, 0.5, base);
      const ridge = n.ridged(x / 4300 + 11.3, z / 4300 + 5.9, 5);
      const detail = n.fbm(x / 1250, z / 1250, 3);
      h = base * 420 + m * m * ridge * 2500 + detail * 70 * (0.25 + m);
      h = Math.max(h, 1.5);
    } else {
      h = base * 700;
    }
    return h * mask - (1 - mask) * 220;
  },
  color(h, slope, tint, _x, _z, _n, out) {
    if (h < 8) {
      out.copy(I_SAND);
    } else if (h < 320) {
      out.copy(I_GRASS).lerp(I_FOREST, smoothstep(30, 320, h) * 0.75 + tint * 0.25);
    } else if (h < 1150) {
      out.copy(I_FOREST).lerp(I_ROCK, smoothstep(380, 1150, h + tint * 220));
    } else {
      out.copy(I_ROCK).lerp(I_SNOW, smoothstep(1350, 1750, h + tint * 260));
    }
    if (h >= 8 && h < 1500) out.lerp(I_ROCK, smoothstep(0.42, 0.9, slope) * 0.7);
  },
};

// ---------------------------------------------------------------------------
// Red desert: a dune sea, mesa country cut by a canyon, and a far mountain wall
// ---------------------------------------------------------------------------

const D_BEACH = col(0xe6d6aa);
const D_SAND = col(0xdcb777);
const D_ORANGE = col(0xc98a4a);
const D_ROCK = col(0x9c5a3a);
const D_ROCK2 = col(0x74412e);
const D_PALE = col(0xbda88e);
const D_SALT = col(0xece4d2);

/** 0 in rock country, 1 in the dune sea. Shared by the height and colour functions. */
const ergAt = (x: number, z: number, n: Noise2D): number =>
  smoothstep(0.3, 0.6, n.fbm(x / 9000 - 3.3, z / 9000 + 6.1, 2) * 0.5 + 0.5);

const DESERT: WorldDef = {
  id: 'desert',
  name: 'Red Desert',
  blurb: 'Dune sea, mesas, a slot canyon',
  station: 'Gulf of Embers',
  seed: 73,
  carrier: { x: 0, z: 16000, heading: 0 },
  sky: {
    sunDir: new THREE.Vector3(0.38, 0.7, -0.6).normalize(),
    horizon: col(0xe8d6b8),
    zenith: col(0x2c6cc2),
    sunColor: new THREE.Color(1.0, 0.95, 0.84),
    sunIntensity: 3.3,
    hemiSky: 0xd6e2f2,
    hemiGround: 0x8c6f4d,
    hemiIntensity: 1.1,
    fogNear: 3000,
    fogFar: 48000,
  },
  ocean: {
    color: 0x0e4f74,
    roughness: 0.28,
    metalness: 0.35,
    normalScale: 0.3,
    opacity: 0.88,
    shallow: [0.4, 1.25, 1.1],
    shallowDepth: 30,
  },
  clouds: {
    seed: 911,
    clusters: 34,
    minY: 4200,
    maxY: 6200,
    cover: 0.22,
    size: 0.85,
    lit: new THREE.Color(1.0, 0.975, 0.93),
    shade: new THREE.Color(0.78, 0.74, 0.7),
  },
  dust: [0.78, 0.62, 0.42],
  props: 'none',
  height(x, z, n) {
    const r = Math.hypot(x, z);
    const edge = 1 - smoothstep(21500, 26800, r);
    // The gulf pushes in from the south; everything north of it is land.
    const gulf = smoothstep(5200, 10500, z + n.fbm(x / 7000 + 2.2, 9.1, 2) * 2400);
    let land = 0.46 + n.fbm(x / 13000 + 5.3, z / 13000 - 1.7, 3) * 0.3 - gulf * 1.3;
    land = land * edge - (1 - edge) * 0.5;
    if (land <= 0) return Math.max(land * 1100, -240);

    const inland = smoothstep(0.02, 0.2, land);
    const erg = ergAt(x, z, n);
    const base = 2 + smoothstep(0, 0.08, land) * 10 + inland * 30 + smoothstep(0.15, 0.75, land) * 150;

    // Megadunes: long crests with sharp tops, warped so they wander.
    const warp = n.fbm(x / 5200 + 1.1, z / 5200 + 8.4, 2) * 2.4;
    const crest = 1 - Math.abs(Math.sin(((x * 0.94 + z * 0.34) / 1250 + warp) * Math.PI));
    const dune = (Math.pow(crest, 1.3) * 100 + n.fbm(x / 800, z / 800, 2) * 10) * erg;

    // Mesas: noise quantised into two flat-topped tiers.
    const t = n.fbm(x / 4200 + 17.7, z / 4200 - 4.2, 4);
    const mesa = (smoothstep(0.1, 0.16, t) * 250 + smoothstep(0.3, 0.35, t) * 190) * (1 - erg);

    const range = smoothstep(-5500, -14000, z + n.fbm(x / 8000 + 0.7, 3.3, 2) * 3000);
    const mtn = n.ridged(x / 5200 + 9.9, z / 5200 + 2.2, 5) * 1900 * range * range;

    let h = base + (dune + mesa + mtn) * inland;
    // A winding canyon follows the zero line of a slow noise and slices through the high ground.
    const cn = Math.abs(n.fbm(x / 7500 - 8.8, z / 7500 + 13.1, 2));
    const cut = (1 - smoothstep(0.02, 0.07, cn)) * (1 - erg) * inland;
    h -= cut * clamp(h - base * 0.4 - 8, 0, 460);
    return h;
  },
  color(h, slope, tint, x, z, n, out) {
    if (h < 5) {
      out.copy(D_BEACH);
      return;
    }
    const erg = ergAt(x, z, n);
    out.copy(D_SAND).lerp(D_ORANGE, clamp(tint * 0.6 + erg * 0.45, 0, 1));
    // Bare rock where it is steep or high; dune faces stay sand unless they are cliffs.
    const steep = smoothstep(0.22, 0.6, slope) * (1 - erg * (1 - smoothstep(0.5, 0.9, slope)));
    const rocky = Math.max(steep, smoothstep(650, 1250, h));
    _c.copy(D_ROCK).lerp(D_ROCK2, 0.5 + 0.5 * Math.sin(h / 23 + tint * 2));
    out.lerp(_c, rocky);
    out.lerp(D_PALE, smoothstep(1300, 2000, h) * 0.6);
    // Salt pans on the low flats.
    const pan =
      smoothstep(0.6, 0.78, n.fbm(x / 5200 + 21.5, z / 5200 - 30.2, 2) * 0.5 + 0.5) *
      (1 - smoothstep(70, 150, h)) *
      (1 - smoothstep(0.02, 0.09, slope));
    out.lerp(D_SALT, pan * 0.8);
  },
};

// ---------------------------------------------------------------------------
// Ice shelf: an ice cap with mountains, pack ice breaking into floes, open sea
// ---------------------------------------------------------------------------

const P_FLOE = col(0xe9f1f6);
const P_FLOE2 = col(0xcddfe9);
const P_SNOW = col(0xf6f9fc);
const P_SNOW2 = col(0xdde9f3);
const P_ICE = col(0x8fbdd6);
const P_ROCK = col(0x474c55);

const POLAR: WorldDef = {
  id: 'polar',
  name: 'Ice Shelf',
  blurb: 'Pack ice, glaciers, icebergs',
  station: 'Frostmark Sound',
  seed: 207,
  carrier: { x: 0, z: 15500, heading: 0 },
  sky: {
    sunDir: new THREE.Vector3(-0.62, 0.26, -0.74).normalize(),
    horizon: col(0xd6e5ee),
    zenith: col(0x4a80b4),
    sunColor: new THREE.Color(1.0, 0.88, 0.74),
    sunIntensity: 3.4,
    hemiSky: 0xcfe3ff,
    hemiGround: 0xa9bccd,
    hemiIntensity: 1.6,
    fogNear: 2600,
    fogFar: 44000,
  },
  ocean: {
    color: 0x0a2f47,
    roughness: 0.26,
    metalness: 0.4,
    normalScale: 0.26,
    opacity: 0.88,
    shallow: [0.6, 1.3, 1.6],
    shallowDepth: 60,
  },
  clouds: {
    seed: 1307,
    clusters: 150,
    minY: 2400,
    maxY: 4400,
    cover: -0.03,
    size: 1.15,
    lit: new THREE.Color(0.98, 0.985, 1.0),
    shade: new THREE.Color(0.62, 0.69, 0.78),
  },
  dust: [0.95, 0.97, 1.0],
  props: 'icebergs',
  height(x, z, n) {
    const r = Math.hypot(x, z);
    const edge = 1 - smoothstep(22000, 26800, r);
    // The ice front runs east to west and wanders north and south.
    const front = -3200 + n.fbm(x / 9000 + 4.4, 1.3, 3) * 3600;
    const inland = (front - z) * edge - (1 - edge) * 6000;
    if (inland > 0) {
      const rise = smoothstep(0, 9000, inland);
      const peaks = smoothstep(2200, 9500, inland + n.fbm(x / 6000 + 7.1, z / 6000 - 2.2, 2) * 2600);
      return (
        46 +
        rise * 260 +
        n.ridged(x / 4800 + 3.3, z / 4800 - 6.6, 5) * 2300 * peaks * peaks +
        n.fbm(x / 1500, z / 1500, 3) * 34 * smoothstep(250, 2600, inland)
      );
    }
    // Pack ice hugs the front and breaks up into floes, split by leads of open water.
    const pack = 1 - smoothstep(600, 8000, -inland);
    const floe = n.fbm(x / 2600 + 9.1, z / 2600 + 2.7, 3) + (pack - 0.5) * 1.5;
    const lead = Math.abs(n.noise(x / 1700 - 3.1, z / 1700 + 8.8));
    return floe > 0 && lead > 0.06 && edge > 0.5 ? 1.6 : -110;
  },
  color(h, slope, tint, _x, _z, _n, out) {
    if (h < 4) {
      out.copy(P_FLOE).lerp(P_FLOE2, tint);
      return;
    }
    out.copy(P_SNOW).lerp(P_SNOW2, tint * 0.5);
    // Glacier faces show blue ice low down; steep mountain walls shed their snow.
    out.lerp(P_ICE, smoothstep(0.16, 0.5, slope) * (1 - smoothstep(250, 900, h)) * 0.85);
    out.lerp(P_ROCK, smoothstep(0.55, 0.95, slope) * smoothstep(200, 600, h) * 0.85);
  },
};

// ---------------------------------------------------------------------------
// Bay city: a beach front, a skyline on the coastal plain, hills behind
// ---------------------------------------------------------------------------

/** Footprint of the city. The terrain is levelled inside it and props.ts fills it with buildings. */
export const CITY = { x: -400, z: 1500, rx: 4300, rz: 2500 };

/** 1 well inside the city, falling to 0 at its edge. */
export function cityMask(x: number, z: number): number {
  const dx = (x - CITY.x) / CITY.rx;
  const dz = (z - CITY.z) / CITY.rz;
  return 1 - smoothstep(0.72, 1, Math.hypot(dx, dz));
}

const C_WET = col(0xb9a67c);
const C_SAND = col(0xeadbb0);
const C_FOREST = col(0x2e5a2d);
const C_ROCK = col(0x7b736b);
const C_SNOW = col(0xf1f4f7);
const C_URBAN = col(0x8a8b89);
const C_FIELDS = [col(0x6f9a41), col(0x86a84a), col(0x5a8a3c), col(0xb9ad62), col(0x9a8552), col(0x74a04e)];

const COAST: WorldDef = {
  id: 'coast',
  name: 'Bay City',
  blurb: 'Skyline, beaches, a harbour',
  station: 'Saffron Bay',
  seed: 419,
  carrier: { x: 0, z: 16000, heading: 0 },
  sky: {
    sunDir: new THREE.Vector3(-0.72, 0.34, 0.12).normalize(),
    horizon: col(0xeedcc4),
    zenith: col(0x2a63b4),
    sunColor: new THREE.Color(1.0, 0.87, 0.68),
    sunIntensity: 3.3,
    hemiSky: 0xc2d6ff,
    hemiGround: 0x5f5a4c,
    hemiIntensity: 1.3,
    fogNear: 3200,
    fogFar: 54000,
  },
  ocean: {
    color: 0x0d4a70,
    roughness: 0.28,
    metalness: 0.35,
    normalScale: 0.3,
    opacity: 0.86,
    shallow: [0.35, 1.5, 1.35],
    shallowDepth: 42,
  },
  clouds: {
    seed: 77,
    clusters: 105,
    minY: 2200,
    maxY: 4400,
    cover: 0.08,
    size: 1,
    lit: new THREE.Color(1.0, 0.97, 0.92),
    shade: new THREE.Color(0.66, 0.68, 0.76),
  },
  dust: [0.6, 0.57, 0.5],
  props: 'city',
  height(x, z, n) {
    const r = Math.hypot(x, z);
    const edge = 1 - smoothstep(21500, 26800, r);
    // The shoreline runs east to west, with a wide bay scooped out in front of the city.
    const coastZ = 6600 - 2300 * Math.exp(-(((x + 400) / 5200) ** 2)) + n.fbm(x / 8000 + 1.9, 4.4, 3) * 1100;
    const inland = (coastZ - z) * edge - (1 - edge) * 3000;
    if (inland <= 0) {
      // Gently shelving sea floor, with a few rocky islets well offshore.
      const isl = n.fbm(x / 2600 + 31.4, z / 2600 - 12.8, 3) - 0.42;
      const offshore = smoothstep(1200, 2600, -inland);
      return Math.max(Math.max(inland * 0.055, -230), isl * 1400 * offshore - 25);
    }
    const beach = smoothstep(0, 420, inland) * 8;
    let h = beach + smoothstep(250, 2600, inland) * 12;
    h += n.fbm(x / 1100, z / 1100, 3) * 14 * smoothstep(600, 3000, inland);
    const hills = smoothstep(3200, 9000, inland + n.fbm(x / 7000 - 5.1, z / 7000 + 2.3, 2) * 2600);
    h += (n.fbm(x / 3600 + 6.2, z / 3600 - 9.4, 4) * 0.5 + 0.5) * 560 * hills;
    const high = smoothstep(7500, 16000, inland);
    h += n.ridged(x / 5000 + 2.1, z / 5000 + 7.7, 5) * 1750 * high * high;
    // Level the ground under the city so the streets are flat.
    const flat = beach + smoothstep(250, 1500, inland) * 8;
    return lerp(h, flat, cityMask(x, z));
  },
  color(h, slope, tint, x, z, _n, out) {
    if (h < 7.5) {
      out.copy(C_WET).lerp(C_SAND, smoothstep(0.5, 3, h));
    } else {
      // Farmland patchwork on the plain, forest on the hills, rock and a little snow up high.
      const field = C_FIELDS[Math.floor(cellHash(Math.floor(x / 640), Math.floor(z / 640)) * C_FIELDS.length)];
      out.copy(field).lerp(C_FOREST, clamp(smoothstep(70, 260, h) + tint * 0.15, 0, 1));
      out.lerp(C_ROCK, Math.max(smoothstep(700, 1300, h + tint * 200), smoothstep(0.42, 0.9, slope) * 0.75));
      out.lerp(C_SNOW, smoothstep(1500, 1850, h + tint * 220));
    }
    if (h > 4) out.lerp(C_URBAN, cityMask(x, z) * 0.92);
  },
};

export const WORLDS: readonly WorldDef[] = [ISLANDS, DESERT, POLAR, COAST];
