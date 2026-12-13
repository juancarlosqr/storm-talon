import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Model space: nose points down -Z, +Y is up, +X is the right wing. Units are metres. */

type P2 = [number, number];

interface Station {
  z: number;
  w: number; // half width at the chine
  top: number;
  bot: number;
  y?: number;
}

interface JetSpec {
  stations: Station[];
  wing: P2[]; // right wing planform as (x, z)
  wingY: number;
  lerx?: P2[];
  stab: P2[];
  stabY: number;
  fin: P2[]; // vertical tail as (z, height)
  finX: number;
  finY: number;
  finCant: number; // radians, leaning outward
  canopy: { z: number; y: number; sx: number; sy: number; sz: number };
  nozzles: { x: number; y: number; z0: number; z1: number; r: number }[];
  body: number;
  wings: number;
  tails: number;
  canopyColor: number;
  scale: number;
}

const STEALTH: JetSpec = {
  stations: [
    { z: -8.2, w: 0.06, top: 0.05, bot: 0.05, y: -0.12 },
    { z: -6.6, w: 0.6, top: 0.42, bot: 0.4, y: -0.06 },
    { z: -5.0, w: 1.0, top: 0.72, bot: 0.6 },
    { z: -3.0, w: 1.55, top: 0.95, bot: 0.82 },
    { z: -0.8, w: 1.95, top: 1.0, bot: 0.95 },
    { z: 2.2, w: 1.95, top: 0.92, bot: 0.95 },
    { z: 5.0, w: 1.5, top: 0.74, bot: 0.76 },
    { z: 7.0, w: 0.95, top: 0.62, bot: 0.62 },
  ],
  wing: [[1.7, -1.7], [5.6, 1.4], [5.6, 2.8], [1.7, 3.8]],
  wingY: 0.08,
  stab: [[1.3, 4.7], [3.6, 6.5], [3.6, 7.6], [1.3, 8.0]],
  stabY: 0.04,
  fin: [[3.0, 0], [5.3, 2.7], [6.4, 2.7], [6.9, 0]],
  finX: 1.15,
  finY: 0.55,
  finCant: 0.42,
  canopy: { z: -3.7, y: 0.72, sx: 0.56, sy: 0.52, sz: 1.9 },
  nozzles: [{ x: 0, y: 0, z0: 6.9, z1: 8.4, r: 0.74 }],
  body: 0x8a939c,
  wings: 0x7b848d,
  tails: 0x626a73,
  canopyColor: 0x3a2a10,
  scale: 1.2,
};

const BANDIT: JetSpec = {
  stations: [
    { z: -9.6, w: 0.05, top: 0.05, bot: 0.05, y: -0.05 },
    { z: -7.6, w: 0.5, top: 0.45, bot: 0.42 },
    { z: -5.6, w: 0.82, top: 0.86, bot: 0.6 },
    { z: -3.2, w: 1.25, top: 0.92, bot: 0.74 },
    { z: -0.4, w: 1.95, top: 0.7, bot: 0.92 },
    { z: 3.6, w: 2.0, top: 0.6, bot: 0.9 },
    { z: 7.4, w: 1.7, top: 0.52, bot: 0.66 },
  ],
  wing: [[1.7, -2.2], [6.5, 2.7], [6.5, 3.9], [1.7, 4.7]],
  wingY: 0.1,
  lerx: [[0.8, -6.2], [1.95, -1.9], [0.8, -1.9]],
  stab: [[1.6, 5.4], [4.3, 7.7], [4.3, 8.7], [1.6, 8.7]],
  stabY: 0.02,
  fin: [[3.6, 0], [5.9, 3.1], [7.0, 3.1], [7.5, 0]],
  finX: 1.5,
  finY: 0.42,
  finCant: 0.08,
  canopy: { z: -5.0, y: 0.84, sx: 0.5, sy: 0.5, sz: 1.8 },
  nozzles: [
    { x: -0.82, y: -0.12, z0: 7.2, z1: 8.9, r: 0.6 },
    { x: 0.82, y: -0.12, z0: 7.2, z1: 8.9, r: 0.6 },
  ],
  body: 0x3d424b,
  wings: 0x343941,
  tails: 0xb3261e,
  canopyColor: 0x0c1a24,
  scale: 1.25,
};

export function triSoup(tris: THREE.Vector3[][]): THREE.BufferGeometry {
  const pos = new Float32Array(tris.length * 9);
  let k = 0;
  for (const t of tris) {
    for (const v of t) {
      pos[k++] = v.x;
      pos[k++] = v.y;
      pos[k++] = v.z;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Skin faceted cross-sections into a fuselage. The hard chine gives the stealth look. */
function loft(stations: Station[]): THREE.BufferGeometry {
  const rings = stations.map((s) => {
    const y0 = s.y ?? 0;
    const pts: P2[] = [
      [0, s.top],
      [0.55 * s.w, 0.78 * s.top],
      [s.w, 0.04],
      [0.6 * s.w, -0.82 * s.bot],
      [0, -s.bot],
      [-0.6 * s.w, -0.82 * s.bot],
      [-s.w, 0.04],
      [-0.55 * s.w, 0.78 * s.top],
    ];
    return pts.map(([x, y]) => new THREE.Vector3(x, y + y0, s.z));
  });
  const tris: THREE.Vector3[][] = [];
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i];
    const B = rings[i + 1];
    for (let j = 0; j < 8; j++) {
      const k = (j + 1) % 8;
      tris.push([A[j], B[j], B[k]], [A[j], B[k], A[k]]);
    }
  }
  const last = rings[rings.length - 1];
  const centre = new THREE.Vector3(0, stations[stations.length - 1].y ?? 0, last[0].z);
  for (let j = 0; j < 8; j++) tris.push([last[j], centre, last[(j + 1) % 8]]);
  return triSoup(tris);
}

/** Closed solid between two matching polygons. */
function prism(top: THREE.Vector3[], bot: THREE.Vector3[]): THREE.BufferGeometry {
  const n = top.length;
  const tris: THREE.Vector3[][] = [];
  for (let i = 1; i < n - 1; i++) {
    tris.push([top[0], top[i], top[i + 1]], [bot[0], bot[i + 1], bot[i]]);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tris.push([top[i], bot[i], bot[j]], [top[i], bot[j], top[j]]);
  }
  return triSoup(tris);
}

/** Horizontal lifting surface, thick at the root and thin at the tip. */
function plate(plan: P2[], y: number, tRoot: number, tTip: number, side: number): THREE.BufferGeometry {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const [x] of plan) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
  }
  const top: THREE.Vector3[] = [];
  const bot: THREE.Vector3[] = [];
  for (const [x, z] of plan) {
    const t = tRoot + (tTip - tRoot) * ((x - x0) / (x1 - x0 || 1));
    top.push(new THREE.Vector3(x * side, y + t / 2, z));
    bot.push(new THREE.Vector3(x * side, y - t / 2, z));
  }
  return prism(top, bot);
}

function fin(plan: P2[], x: number, y: number, cant: number, side: number): THREE.BufferGeometry {
  const a: THREE.Vector3[] = [];
  const b: THREE.Vector3[] = [];
  for (const [z, h] of plan) {
    const t = h > 0 ? 0.05 : 0.11;
    a.push(new THREE.Vector3(t, h, z));
    b.push(new THREE.Vector3(-t, h, z));
  }
  const geo = prism(a, b);
  geo.rotateZ(-side * cant);
  geo.translate(side * x, y, 0);
  return geo;
}

export function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export interface JetModel {
  group: THREE.Group;
  /** Afterburner plumes; scale along Z to lengthen. */
  flames: THREE.Mesh[];
  /** Material of the engine exhaust discs; brighten with throttle. */
  glow: THREE.MeshBasicMaterial;
  /** Engine exhaust positions in aircraft-local space (already scaled). */
  exhausts: THREE.Vector3[];
  /** Wingtip positions in aircraft-local space (already scaled). */
  wingtips: THREE.Vector3[];
  /** Landing gear, hidden in flight. */
  gear: THREE.Group;
  /** How high the model origin sits above the ground when standing on its wheels. */
  gearHeight: number;
  length: number;
}

export function buildJet(kind: 'stealth' | 'bandit'): JetModel {
  const spec = kind === 'stealth' ? STEALTH : BANDIT;
  const parts: THREE.BufferGeometry[] = [paint(loft(spec.stations), spec.body)];
  for (const side of [1, -1]) {
    parts.push(paint(plate(spec.wing, spec.wingY, 0.24, 0.07, side), spec.wings));
    if (spec.lerx) parts.push(paint(plate(spec.lerx, spec.wingY + 0.02, 0.1, 0.16, side), spec.wings));
    parts.push(paint(plate(spec.stab, spec.stabY, 0.16, 0.06, side), spec.tails));
    parts.push(paint(fin(spec.fin, spec.finX, spec.finY, spec.finCant, side), spec.tails));
  }
  const bodyGeo = mergeGeometries(parts, false)!;
  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.52,
    metalness: 0.35,
    side: THREE.DoubleSide,
  });

  const inner = new THREE.Group();
  inner.add(new THREE.Mesh(bodyGeo, bodyMat));

  const cn = spec.canopy;
  const canopy = new THREE.Mesh(
    new THREE.SphereGeometry(1, 12, 8),
    new THREE.MeshStandardMaterial({ color: spec.canopyColor, roughness: 0.12, metalness: 0.85 }),
  );
  canopy.scale.set(cn.sx, cn.sy, cn.sz);
  canopy.position.set(0, cn.y, cn.z);
  inner.add(canopy);

  const nozzleMat = new THREE.MeshStandardMaterial({
    color: 0x24262a,
    roughness: 0.55,
    metalness: 0.7,
    side: THREE.DoubleSide,
  });
  const glow = new THREE.MeshBasicMaterial({ color: 0xff7a2a, toneMapped: false });
  const flameOuter = new THREE.MeshBasicMaterial({
    color: 0xff8a2c,
    transparent: true,
    opacity: 0.7,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const flameInner = flameOuter.clone();
  flameInner.color.set(0xcfe2ff);
  flameInner.opacity = 0.9;

  // Cone with its base at z = 0 and its tip at z = +1, so scale.z sets plume length.
  const coneGeo = new THREE.ConeGeometry(1, 1, 12, 1, true);
  coneGeo.translate(0, 0.5, 0);
  coneGeo.rotateX(Math.PI / 2);

  const flames: THREE.Mesh[] = [];
  const exhausts: THREE.Vector3[] = [];
  for (const nz of spec.nozzles) {
    const len = nz.z1 - nz.z0;
    const tube = new THREE.CylinderGeometry(nz.r * 0.86, nz.r, len, 12, 1, true);
    tube.rotateX(Math.PI / 2);
    const nozzle = new THREE.Mesh(tube, nozzleMat);
    nozzle.position.set(nz.x, nz.y, nz.z0 + len / 2);
    inner.add(nozzle);

    const disc = new THREE.Mesh(new THREE.CircleGeometry(nz.r * 0.8, 12), glow);
    disc.position.set(nz.x, nz.y, nz.z1 - 0.9);
    inner.add(disc);

    for (const [mat, r] of [[flameOuter, nz.r * 0.8], [flameInner, nz.r * 0.45]] as const) {
      const flame = new THREE.Mesh(coneGeo, mat);
      flame.position.set(nz.x, nz.y, nz.z1 - 0.2);
      flame.scale.set(r, r, 0.01);
      flame.visible = false;
      flame.userData.radius = r;
      flame.userData.reach = mat === flameOuter ? 1 : 0.55;
      inner.add(flame);
      flames.push(flame);
    }
    exhausts.push(new THREE.Vector3(nz.x, nz.y, nz.z1).multiplyScalar(spec.scale));
  }

  // Landing gear: a nose leg and two mains, only shown on the carrier deck.
  const gear = new THREE.Group();
  const WHEEL_Y = -1.78;
  const WHEEL_R = 0.33;
  const strutGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.22, 10);
  wheelGeo.rotateZ(Math.PI / 2);
  const strutMat = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.5, metalness: 0.6 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.9, metalness: 0 });
  const legs: [number, number, number][] = [
    [0, spec.stations[2].z + 0.6, -0.45],
    [1.45, 1.4, -0.7],
    [-1.45, 1.4, -0.7],
  ];
  for (const [x, z, top] of legs) {
    const strut = new THREE.Mesh(strutGeo, strutMat);
    strut.scale.y = top - WHEEL_Y;
    strut.position.set(x, (top + WHEEL_Y) / 2, z);
    const wheel = new THREE.Mesh(wheelGeo, tyreMat);
    wheel.position.set(x, WHEEL_Y, z);
    gear.add(strut, wheel);
  }
  gear.visible = false;
  inner.add(gear);

  inner.scale.setScalar(spec.scale);
  const group = new THREE.Group();
  group.add(inner);

  const tip = spec.wing[1];
  const wingtips = [
    new THREE.Vector3(tip[0], spec.wingY, tip[1] + 1).multiplyScalar(spec.scale),
    new THREE.Vector3(-tip[0], spec.wingY, tip[1] + 1).multiplyScalar(spec.scale),
  ];
  return {
    group,
    flames,
    glow,
    exhausts,
    wingtips,
    gear,
    gearHeight: (WHEEL_R - WHEEL_Y) * spec.scale,
    length: 16 * spec.scale,
  };
}
