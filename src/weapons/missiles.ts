import * as THREE from 'three';
import { clamp } from '../core/math.ts';
import type { Aircraft, Team, Trackable } from '../entities/aircraft.ts';
import type { Particles } from '../fx/particles.ts';

export interface MissileSpec {
  turnRate: number; // rad/s
  maxSpeed: number;
  accel: number;
  burn: number; // seconds of motor
  life: number;
  fuse: number; // proximity radius, m
  damage: number;
  seekerCone: number; // rad off boresight before the seeker loses the target
}

export const PLAYER_MISSILE: MissileSpec = {
  turnRate: 2.3,
  maxSpeed: 980,
  accel: 320,
  burn: 3.2,
  life: 9,
  fuse: 17,
  damage: 100,
  seekerCone: 1.2,
};

export const ENEMY_MISSILE: MissileSpec = {
  turnRate: 1.2,
  maxSpeed: 800,
  accel: 260,
  burn: 3.0,
  life: 9,
  fuse: 12,
  damage: 38,
  seekerCone: 0.95,
};

export type MissileEnd = 'hit' | 'ground' | 'expired' | 'lost';

export class Missile implements Trackable {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly dir = new THREE.Vector3(0, 0, -1);
  readonly mesh: THREE.Group;
  alive = false;
  speed = 0;
  age = 0;
  life = 0;
  team: Team = 'player';
  target: Trackable | null = null;
  /** The aircraft this was originally fired at, kept after a decoy steals the seeker. */
  intended: Aircraft | null = null;
  spec: MissileSpec = PLAYER_MISSILE;
  trailDist = 0;

  constructor(mesh: THREE.Group) {
    this.mesh = mesh;
  }
}

export interface MissileEvents {
  onEnd(m: Missile, reason: MissileEnd, victim: Aircraft | null): void;
}

const _los = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _q = new THREE.Quaternion();
const FWD = new THREE.Vector3(0, 0, -1);

function buildMissileMesh(): THREE.Group {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.5, metalness: 0.2 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.6, metalness: 0.3 });
  const body = new THREE.CylinderGeometry(0.16, 0.16, 3.2, 8);
  body.rotateX(Math.PI / 2);
  g.add(new THREE.Mesh(body, white));
  const nose = new THREE.ConeGeometry(0.16, 0.6, 8);
  nose.rotateX(-Math.PI / 2);
  nose.translate(0, 0, -1.9);
  g.add(new THREE.Mesh(nose, dark));
  const finGeo = new THREE.BoxGeometry(0.9, 0.04, 0.5);
  for (const rot of [0, Math.PI / 2]) {
    const fin = new THREE.Mesh(finGeo, dark);
    fin.position.z = 1.3;
    fin.rotation.z = rot + Math.PI / 4;
    g.add(fin);
  }
  g.scale.setScalar(2.2);
  g.visible = false;
  return g;
}

/** Guided missiles: boost, lead-pursuit guidance, a seeker that can be beaten, and a proximity fuse. */
export class Missiles {
  readonly group = new THREE.Group();
  readonly pool: Missile[] = [];

  constructor(size = 28) {
    for (let i = 0; i < size; i++) {
      const mesh = buildMissileMesh();
      this.group.add(mesh);
      this.pool.push(new Missile(mesh));
    }
  }

  launch(from: Aircraft, target: Aircraft | null, spec: MissileSpec): Missile | null {
    const m = this.pool.find((x) => !x.alive);
    if (!m) return null;
    m.alive = true;
    m.team = from.team;
    m.spec = spec;
    m.target = target;
    m.intended = target;
    m.age = 0;
    m.life = spec.life;
    m.trailDist = 0;
    m.dir.copy(from.forward);
    m.speed = from.speed + 30;
    m.pos.copy(from.pos).addScaledVector(from.up, -2.2).addScaledVector(from.forward, 3);
    m.vel.copy(m.dir).multiplyScalar(m.speed);
    m.mesh.visible = true;
    return m;
  }

  clear(): void {
    for (const m of this.pool) {
      m.alive = false;
      m.mesh.visible = false;
    }
  }

  /** Number of live missiles fired by a team. */
  aloft(team: Team): number {
    let n = 0;
    for (const m of this.pool) if (m.alive && m.team === team) n++;
    return n;
  }

  /** Closest live missile whose seeker is on `ac`. */
  inbound(ac: Aircraft): Missile | null {
    let best: Missile | null = null;
    let bestD = Infinity;
    for (const m of this.pool) {
      if (!m.alive || m.target !== ac) continue;
      const d = m.pos.distanceToSquared(ac.pos);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    return best;
  }

  update(
    dt: number,
    aircraft: readonly Aircraft[],
    groundAt: (x: number, z: number) => number,
    fx: Particles,
    ev: MissileEvents,
  ): void {
    for (const m of this.pool) {
      if (!m.alive) continue;
      const spec = m.spec;
      m.age += dt;
      m.life -= dt;

      if (m.age < spec.burn) m.speed = Math.min(spec.maxSpeed, m.speed + spec.accel * dt);
      else m.speed *= Math.exp(-0.16 * dt);

      // --- guidance ---
      const tgt = m.target;
      if (tgt && !tgt.alive) {
        m.target = null;
        m.life = Math.min(m.life, 1.6);
      } else if (tgt && m.age > 0.3) {
        _los.subVectors(tgt.pos, m.pos);
        const dist = _los.length();
        _los.divideScalar(dist || 1);
        const off = Math.acos(clamp(m.dir.dot(_los), -1, 1));
        if (off > spec.seekerCone && m.age > 0.7) {
          // Target slipped out of the seeker's view: the missile goes ballistic.
          m.target = null;
          m.life = Math.min(m.life, 1.6);
          if (m.intended === tgt) ev.onEnd(m, 'lost', null);
        } else {
          const closing = Math.max(120, m.speed - tgt.vel.dot(_los));
          const tgo = Math.min(dist / closing, 2.5);
          _aim.copy(tgt.vel).multiplyScalar(tgo).add(tgt.pos).sub(m.pos).normalize();
          const ang = Math.acos(clamp(m.dir.dot(_aim), -1, 1));
          // A missile that has burned out and slowed down turns worse.
          const step = spec.turnRate * clamp(m.speed / 500, 0.35, 1) * dt;
          if (ang <= step || ang < 1e-4) {
            m.dir.copy(_aim);
          } else {
            const t = step / ang;
            const s = Math.sin(ang);
            m.dir
              .multiplyScalar(Math.sin((1 - t) * ang) / s)
              .addScaledVector(_aim, Math.sin(t * ang) / s)
              .normalize();
          }
        }
      }

      _prev.copy(m.pos);
      m.vel.copy(m.dir).multiplyScalar(m.speed);
      m.pos.addScaledVector(m.vel, dt);

      // --- proximity fuse against any hostile aircraft along this step ---
      let victim: Aircraft | null = null;
      if (m.age > 0.25) {
        _seg.subVectors(m.pos, _prev);
        const segLen2 = _seg.lengthSq();
        for (const ac of aircraft) {
          if (!ac.alive || ac.team === m.team) continue;
          _rel.subVectors(ac.pos, _prev);
          const t = clamp(_rel.dot(_seg) / (segLen2 || 1), 0, 1);
          _pt.copy(_prev).addScaledVector(_seg, t);
          if (_pt.distanceToSquared(ac.pos) < spec.fuse * spec.fuse) {
            victim = ac;
            m.pos.copy(_pt);
            break;
          }
        }
      }

      let end: MissileEnd | null = null;
      if (victim) end = 'hit';
      else if (m.pos.y <= groundAt(m.pos.x, m.pos.z)) end = 'ground';
      else if (m.life <= 0 || m.speed < 160) end = 'expired';

      if (end) {
        m.alive = false;
        m.mesh.visible = false;
        ev.onEnd(m, end, victim);
        continue;
      }

      // --- visuals ---
      m.mesh.position.copy(m.pos);
      m.mesh.quaternion.copy(_q.setFromUnitVectors(FWD, m.dir));
      if (m.age < spec.burn) {
        fx.missileFlame(m.pos.x - m.dir.x * 5, m.pos.y - m.dir.y * 5, m.pos.z - m.dir.z * 5);
      }
      m.trailDist += m.speed * dt;
      const spacing = m.age < spec.burn ? 11 : 26;
      let guard = 0;
      while (m.trailDist >= spacing && guard++ < 12) {
        m.trailDist -= spacing;
        const back = m.trailDist + 4;
        fx.missileSmoke(m.pos.x - m.dir.x * back, m.pos.y - m.dir.y * back, m.pos.z - m.dir.z * back);
      }
    }
  }
}
