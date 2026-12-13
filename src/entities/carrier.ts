import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/noise.ts';
import type { Obstacles } from '../world/obstacles.ts';
import { buildJet, paint, triSoup } from './jetModel.ts';

/**
 * Carrier-local space matches the aircraft convention: the bow points down -Z,
 * +X is starboard, +Y is up, and the origin sits on the waterline amidships.
 */

/** Height of the flight deck above the sea. */
export const DECK_Y = 19.5;
/** Where a jet waits on catapult one, and how far the shuttle runs toward the bow. */
export const CAT_X = 8;
export const CAT_Z = -64;
export const CAT_LENGTH = 96;

const HULL = 0x5f6a74;
const SLAB = 0x474d54;
const ISLAND = 0x7d8790;
const DARK = 0x23282e;
const WHITE = 0xe6eaee;

/** Flight deck planform as (x, z), with the angled landing deck bulging out to port. */
const DECK: [number, number][] = [
  [-9, -166],
  [13, -166],
  [22, -120],
  [37, -70],
  [39, -30],
  [39, 110],
  [30, 150],
  [26, 166],
  [-22, 166],
  [-30, 140],
  [-42, 95],
  [-45, 20],
  [-43, -45],
  [-27, -75],
  [-20, -125],
];

export interface Carrier {
  group: THREE.Group;
  pos: THREE.Vector3;
  heading: number;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  /** Converts a carrier-local point to world space. */
  toWorld(local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
  update(time: number): void;
}

/** A painted box as loose triangles, ready to merge with the rest of the ship. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  geo.deleteAttribute('uv');
  geo.translate(x, y, z);
  return paint(geo, hex);
}

function hullGeometry(): THREE.BufferGeometry {
  const TOP = DECK_Y - 2.6;
  const KEEL = -9;
  // z, half width at the waterline, half width under the deck, how far aft the waterline is raked
  const stations: [number, number, number, number][] = [
    [-163, 0.4, 7, 14],
    [-140, 8, 14, 6],
    [-105, 15, 18.5, 2],
    [-50, 19.5, 20.5, 0],
    [90, 19.5, 20.5, 0],
    [140, 17.5, 20, 0],
    [164, 15, 19, -2],
  ];
  const rings = stations.map(([z, wl, top, rake]) => [
    new THREE.Vector3(-top, TOP, z),
    new THREE.Vector3(-wl, 0, z + rake),
    new THREE.Vector3(-wl * 0.7, KEEL, z + rake),
    new THREE.Vector3(wl * 0.7, KEEL, z + rake),
    new THREE.Vector3(wl, 0, z + rake),
    new THREE.Vector3(top, TOP, z),
  ]);
  const tris: THREE.Vector3[][] = [];
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i];
    const B = rings[i + 1];
    for (let j = 0; j < 5; j++) tris.push([A[j], B[j], B[j + 1]], [A[j], B[j + 1], A[j + 1]]);
  }
  for (const ring of [rings[0], rings[rings.length - 1]]) {
    for (let j = 1; j < 5; j++) tris.push([ring[0], ring[j], ring[j + 1]]);
  }
  return paint(triSoup(tris), HULL);
}

function deckShape(): THREE.Shape {
  // Shape space is (x, -z): rotating the result by -90 degrees about X lays it flat with the bow at -Z.
  const shape = new THREE.Shape();
  DECK.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)));
  shape.closePath();
  return shape;
}

/** Deck paint: catapult tracks, the angled landing strip, elevators and wear. */
function deckTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const W = 512;
  const H = 2048;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const X = (x: number): number => ((x + 50) / 100) * W;
  const Y = (z: number): number => ((z + 170) / 340) * H;
  const M = W / 100; // pixels per metre
  const rnd = mulberry32(8);

  g.fillStyle = '#383d43';
  g.fillRect(0, 0, W, H);
  // Wear: faint streaks running fore and aft.
  for (let i = 0; i < 1100; i++) {
    g.fillStyle = rnd() < 0.6 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.03)';
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 10, 20 + rnd() * 220);
  }

  const line = (x0: number, z0: number, x1: number, z1: number, color: string, width: number, dash: number[] = []): void => {
    g.strokeStyle = color;
    g.lineWidth = width * M;
    g.setLineDash(dash.map((d) => d * M));
    g.beginPath();
    g.moveTo(X(x0), Y(z0));
    g.lineTo(X(x1), Y(z1));
    g.stroke();
    g.setLineDash([]);
  };

  // Rubber laid down in the landing area.
  g.save();
  g.translate(X(-18), Y(70));
  g.rotate(Math.atan2(-23 * M, 206 * (H / 340)));
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(0,0,0,${0.04 + rnd() * 0.08})`;
    g.fillRect((rnd() * 2 - 1) * 9 * M, (rnd() * 2 - 1) * 520, 0.5 * M, 60 + rnd() * 260);
  }
  g.restore();

  // Angled landing strip: side lines and a dashed centreline.
  line(-8, 162, -31, -44, '#c9a227', 0.7);
  line(-8, 162, -31, -44, '#e8e8e2', 0.5, [7, 7]);
  line(5, 162, -18, -44, '#e8e8e2', 0.45);
  line(-21, 162, -44, -44, '#e8e8e2', 0.45);

  // Catapult tracks.
  for (const [x0, z0, x1, z1] of [
    [CAT_X, CAT_Z + 6, CAT_X, -164],
    [-6, -52, -9, -164],
    [-30, 44, -38, -40],
  ]) {
    line(x0, z0, x1, z1, '#8d9399', 1.5);
    line(x0, z0, x1, z1, '#17191c', 0.9);
  }

  // Foul line keeping parked aircraft clear, and the elevator outlines.
  line(24, -112, 24, 152, '#b3271d', 0.5, [3, 3]);
  g.strokeStyle = '#d6b22b';
  g.lineWidth = 0.4 * M;
  for (const [x0, z0, x1, z1] of [
    [27, -46, 38, -22],
    [27, 74, 38, 98],
  ]) {
    g.strokeRect(X(x0), Y(z0), X(x1) - X(x0), Y(z1) - Y(z0));
  }

  // Deck edge.
  g.strokeStyle = '#d9d9d2';
  g.lineWidth = 0.45 * M;
  g.beginPath();
  DECK.forEach(([x, z], i) => {
    const px = X(-3 + (x + 3) * 0.965);
    const py = Y(z * 0.991);
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  });
  g.closePath();
  g.stroke();

  // Hull number at the bow, read from astern.
  g.fillStyle = '#d9d9d2';
  g.font = '700 150px "Avenir Next Condensed", "Arial Narrow", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('07', X(1.5), Y(-128));

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/** Churned water trailing astern, as a soft alpha texture stretched over a fan-shaped strip. */
function wakeMesh(): THREE.Mesh {
  const W = 128;
  const H = 512;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const rnd = mulberry32(31);
  for (let i = 0; i < 900; i++) {
    const v = rnd() ** 1.6;
    // Foam gathers down the middle and along the two outer arms.
    const lane = rnd();
    const u = lane < 0.5 ? 0.5 + (rnd() - 0.5) * 0.3 : lane < 0.75 ? 0.08 + rnd() * 0.1 : 0.82 + rnd() * 0.1;
    const r = 4 + rnd() * 12;
    const a = (1 - v) ** 1.5 * (lane < 0.5 ? 0.3 : 0.16);
    const grd = g.createRadialGradient(u * W, v * H, 0, u * W, v * H, r);
    grd.addColorStop(0, `rgba(255,255,255,${a})`);
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(u * W - r, v * H - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;

  const rows = 14;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const half = 24 + t * 130;
    const z = 150 + t * 1050;
    pos.push(-half, 0.4, z, half, 0.4, z);
    uv.push(0, t, 1, t);
    if (i < rows) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  );
  mesh.renderOrder = -0.5;
  return mesh;
}

export function buildCarrier(
  spot: { x: number; z: number; heading: number },
  obstacles: Obstacles,
  maxAnisotropy: number,
): Carrier {
  const parts: THREE.BufferGeometry[] = [hullGeometry()];

  // Flight deck slab, overhanging the hull.
  const slab = new THREE.ExtrudeGeometry(deckShape(), { depth: 2.6, bevelEnabled: false });
  slab.rotateX(-Math.PI / 2);
  slab.translate(0, DECK_Y - 2.6, 0);
  const slabGeo = slab.index ? slab.toNonIndexed() : slab;
  slabGeo.deleteAttribute('uv');
  parts.push(paint(slabGeo, SLAB));

  // Island: stacked decks, bridge windows, funnel, mast.
  const y = DECK_Y;
  parts.push(
    box(12, 14, 40, 31, y + 7, 41, ISLAND),
    box(11, 6, 26, 31, y + 17, 38, ISLAND),
    box(12.6, 4.6, 18, 30.6, y + 22.3, 34, ISLAND),
    box(12.9, 1.5, 18.3, 30.6, y + 22.9, 34, DARK),
    box(8, 3.4, 12, 31, y + 26.3, 36, ISLAND),
    box(6, 6, 9, 31.5, y + 23, 54, DARK),
    box(1.3, 20, 1.3, 31, y + 38, 39, ISLAND),
    box(10, 0.5, 0.5, 31, y + 41, 39, ISLAND),
    box(6, 0.5, 0.5, 31, y + 45, 39, ISLAND),
  );
  for (const [x, yy, z, r] of [
    [31, y + 30.4, 46, 2.3],
    [33, y + 21.5, 23, 1.4],
    [-36, y + 1.6, 118, 1.5],
    [20, y + 1.6, -150, 1.5],
  ]) {
    const dome = new THREE.SphereGeometry(r, 10, 7).toNonIndexed();
    dome.deleteAttribute('uv');
    dome.translate(x, yy, z);
    parts.push(paint(dome, WHITE));
  }

  // Jet blast deflector raised behind catapult one.
  const jbd = new THREE.BoxGeometry(13, 5.6, 0.4).toNonIndexed();
  jbd.deleteAttribute('uv');
  jbd.rotateX(0.75);
  jbd.translate(CAT_X, y + 1.9, CAT_Z + 16);
  parts.push(paint(jbd, DARK));

  const group = new THREE.Group();
  const shipMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.72,
    metalness: 0.25,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(mergeGeometries(parts, false)!, shipMat));

  // Painted deck surface, a hair above the slab.
  const top = new THREE.ShapeGeometry(deckShape());
  top.rotateX(-Math.PI / 2);
  top.translate(0, DECK_Y + 0.04, 0);
  const tp = top.getAttribute('position');
  const tuv = top.getAttribute('uv');
  for (let i = 0; i < tp.count; i++) tuv.setXY(i, (tp.getX(i) + 50) / 100, (tp.getZ(i) + 170) / 340);
  group.add(
    new THREE.Mesh(
      top,
      new THREE.MeshStandardMaterial({
        map: deckTexture(maxAnisotropy),
        roughness: 0.86,
        metalness: 0.1,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    ),
  );

  // Air-search radar turning on top of the island.
  const radar = new THREE.Mesh(new THREE.BoxGeometry(7.5, 3, 0.5), shipMat.clone());
  (radar.material as THREE.MeshStandardMaterial).vertexColors = false;
  (radar.material as THREE.MeshStandardMaterial).color.set(DARK);
  radar.position.set(31, y + 33.5, 33);
  group.add(radar);

  // The rest of the air wing, parked clear of the catapults.
  for (const [x, z, yaw] of [
    [29.5, -60, 0.5],
    [31, -43, 0.5],
    [32, -9, 0.5],
    [31, 76, -2.65],
    [31, 95, -2.65],
    [-37, 62, 2.6],
  ]) {
    const jet = buildJet('stealth');
    jet.gear.visible = true;
    jet.group.position.set(x, DECK_Y + jet.gearHeight, z);
    jet.group.rotation.y = yaw;
    group.add(jet.group);
  }

  group.add(wakeMesh());

  const pos = new THREE.Vector3(spot.x, 0, spot.z);
  const forward = new THREE.Vector3(Math.sin(spot.heading), 0, -Math.cos(spot.heading));
  const right = new THREE.Vector3(Math.cos(spot.heading), 0, Math.sin(spot.heading));
  group.position.copy(pos);
  group.rotation.y = -spot.heading;

  const toWorld = (local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 => {
    const { x, y: ly, z } = local;
    return out.set(pos.x + right.x * x - forward.x * z, ly, pos.z + right.z * x - forward.z * z);
  };

  // Collision: the deck as one slab, plus the island standing on it.
  const p = new THREE.Vector3();
  toWorld(p.set(-3, 0, 0), p);
  obstacles.addBox(p.x, p.z, 43, 167, DECK_Y, spot.heading);
  toWorld(p.set(31, 0, 41), p);
  obstacles.addBox(p.x, p.z, 8, 22, DECK_Y + 30, spot.heading);

  return {
    group,
    pos,
    heading: spot.heading,
    forward,
    right,
    toWorld,
    update(time: number): void {
      radar.rotation.y = time * 1.3;
    },
  };
}
