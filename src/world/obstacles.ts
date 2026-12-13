import { clamp } from '../core/math.ts';

/** A floating iceberg, described well enough to build both its mesh and its collision surface. */
export interface Berg {
  x: number;
  z: number;
  /** Mean radius and peak height above the sea, in metres. */
  R: number;
  H: number;
  /** Flat-topped slab, or a peaked spire. */
  tabular: boolean;
  // Lobes that make the outline irregular: amplitude and phase per harmonic.
  a2: number;
  a3: number;
  a5: number;
  p2: number;
  p3: number;
  p5: number;
}

/** Outline radius of a berg in the direction `th`. */
export function bergRadius(b: Berg, th: number): number {
  return b.R * (1 + b.a2 * Math.sin(2 * th + b.p2) + b.a3 * Math.sin(3 * th + b.p3) + b.a5 * Math.sin(5 * th + b.p5));
}

/** Height of a berg's surface, by direction and by distance from the centre as a fraction of the outline. */
export function bergProfile(b: Berg, th: number, d: number): number {
  if (d >= 1) return 0;
  if (b.tabular) {
    const edge = clamp((1 - d) / 0.085, 0, 1);
    const top = 1 - 0.1 * d * d + 0.06 * Math.sin(4 * th + b.p3) * d;
    return b.H * Math.pow(edge, 0.55) * top;
  }
  const skirt = clamp((1 - d) / 0.1, 0, 1) * 0.14;
  const spire = Math.pow(1 - d, 1.2) * (0.82 + 0.18 * Math.sin(3 * th + b.p2));
  return b.H * Math.max(skirt, spire);
}

interface Box {
  x: number;
  z: number;
  /** Half extents across and along the box's own heading. */
  hx: number;
  hz: number;
  cos: number;
  sin: number;
  top: number;
}

/**
 * Solid things standing on the terrain or the sea: buildings, the carrier,
 * icebergs. Stored in a coarse grid so a height query only looks at what is nearby.
 */
export class Obstacles {
  private readonly cell = 250;
  private readonly half: number;
  private readonly n: number;
  /** Per grid cell: indices into `boxes` (>= 0) or `bergs` (encoded as -index - 1). */
  private cells: (number[] | undefined)[];
  private roof: Float32Array;
  private boxes: Box[] = [];
  private bergs: Berg[] = [];

  constructor(half = 28000) {
    this.half = half;
    this.n = Math.ceil((half * 2) / this.cell);
    this.cells = new Array<number[] | undefined>(this.n * this.n);
    this.roof = new Float32Array(this.n * this.n);
  }

  /** A box footprint with a flat top at height `top`. `heading` 0 points its length north. */
  addBox(x: number, z: number, hx: number, hz: number, top: number, heading = 0): void {
    this.boxes.push({ x, z, hx, hz, cos: Math.cos(heading), sin: Math.sin(heading), top });
    this.insert(this.boxes.length - 1, x, z, Math.hypot(hx, hz), top);
  }

  addBerg(b: Berg): void {
    this.bergs.push(b);
    this.insert(-this.bergs.length, b.x, b.z, b.R * 1.3, b.H);
  }

  private insert(id: number, x: number, z: number, radius: number, top: number): void {
    const { cell, half, n } = this;
    const x0 = clamp(Math.floor((x - radius + half) / cell), 0, n - 1);
    const x1 = clamp(Math.floor((x + radius + half) / cell), 0, n - 1);
    const z0 = clamp(Math.floor((z - radius + half) / cell), 0, n - 1);
    const z1 = clamp(Math.floor((z + radius + half) / cell), 0, n - 1);
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const i = iz * n + ix;
        (this.cells[i] ??= []).push(id);
        // Every obstacle also raises the cells around it, so a path sampled at wide intervals cannot step over one.
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const jx = ix + dx;
            const jz = iz + dz;
            if (jx < 0 || jz < 0 || jx >= n || jz >= n) continue;
            const j = jz * n + jx;
            if (top > this.roof[j]) this.roof[j] = top;
          }
        }
      }
    }
  }

  private index(x: number, z: number): number {
    const ix = Math.floor((x + this.half) / this.cell);
    const iz = Math.floor((z + this.half) / this.cell);
    if (ix < 0 || iz < 0 || ix >= this.n || iz >= this.n) return -1;
    return iz * this.n + ix;
  }

  /** Top of whatever stands at (x, z), or 0 if nothing does. */
  heightAt(x: number, z: number): number {
    const i = this.index(x, z);
    if (i < 0) return 0;
    const list = this.cells[i];
    if (!list) return 0;
    let h = 0;
    for (const id of list) {
      if (id >= 0) {
        const b = this.boxes[id];
        if (b.top <= h) continue;
        const dx = x - b.x;
        const dz = z - b.z;
        if (Math.abs(dx * b.cos + dz * b.sin) <= b.hx && Math.abs(dx * b.sin - dz * b.cos) <= b.hz) h = b.top;
      } else {
        const b = this.bergs[-id - 1];
        const dx = x - b.x;
        const dz = z - b.z;
        const dist = Math.hypot(dx, dz);
        if (dist > b.R * 1.3) continue;
        const th = Math.atan2(dz, dx);
        const y = bergProfile(b, th, dist / bergRadius(b, th));
        if (y > h) h = y;
      }
    }
    return h;
  }

  /** The tallest thing anywhere near (x, z). Conservative: for pilots who must not hit anything. */
  roofAt(x: number, z: number): number {
    const i = this.index(x, z);
    return i < 0 ? 0 : this.roof[i];
  }
}
