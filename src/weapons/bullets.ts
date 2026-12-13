import * as THREE from 'three';
import type { Aircraft, Team } from '../entities/aircraft.ts';

const MAX = 700;
const TRACER_LENGTH = 18;

interface Bullet {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  team: Team;
  damage: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _hit = new THREE.Vector3();
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const PLAYER_TRACER = new THREE.Color(1.0, 0.86, 0.45);
const ENEMY_TRACER = new THREE.Color(1.0, 0.2, 0.08);

export interface BulletEvents {
  onHit(target: Aircraft, point: THREE.Vector3, damage: number, shooter: Team): void;
  onGround(point: THREE.Vector3, water: boolean): void;
}

/** Cannon rounds: pooled, drawn as instanced tracers, swept against aircraft each frame. */
export class Bullets {
  readonly mesh: THREE.InstancedMesh;
  private live: Bullet[] = [];
  private free: Bullet[] = [];

  constructor() {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 3;
    for (let i = 0; i < MAX; i++) {
      this.mesh.setColorAt(i, PLAYER_TRACER);
      this.free.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, team: 'player', damage: 0 });
    }
  }

  fire(pos: THREE.Vector3, vel: THREE.Vector3, team: Team, damage: number, life = 1.5): void {
    const b = this.free.pop();
    if (!b) return;
    b.pos.copy(pos);
    b.vel.copy(vel);
    b.life = life;
    b.team = team;
    b.damage = damage;
    this.live.push(b);
  }

  clear(): void {
    while (this.live.length) this.free.push(this.live.pop()!);
    this.mesh.count = 0;
  }

  update(
    dt: number,
    aircraft: readonly Aircraft[],
    groundAt: (x: number, z: number) => number,
    camPos: THREE.Vector3,
    ev: BulletEvents,
  ): void {
    let n = 0;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const b = this.live[i];
      b.life -= dt;
      _prev.copy(b.pos);
      b.vel.y -= 9.81 * dt;
      b.pos.addScaledVector(b.vel, dt);
      let dead = b.life <= 0;

      if (!dead) {
        _seg.subVectors(b.pos, _prev);
        const segLen2 = _seg.lengthSq();
        const segLen = Math.sqrt(segLen2);
        for (const ac of aircraft) {
          if (!ac.alive || ac.team === b.team) continue;
          const r = ac.cfg.radius;
          _rel.subVectors(ac.pos, _prev);
          if (_rel.lengthSq() > (segLen + r) * (segLen + r)) continue;
          const t = Math.min(1, Math.max(0, _rel.dot(_seg) / (segLen2 || 1)));
          _hit.copy(_prev).addScaledVector(_seg, t);
          if (_hit.distanceToSquared(ac.pos) < r * r) {
            ev.onHit(ac, _hit, b.damage, b.team);
            dead = true;
            break;
          }
        }
      }
      if (!dead && b.pos.y < 2500) {
        const g = groundAt(b.pos.x, b.pos.z);
        if (b.pos.y <= g) {
          _hit.set(b.pos.x, g, b.pos.z);
          ev.onGround(_hit, g <= 0.01);
          dead = true;
        }
      }
      if (dead) {
        this.live[i] = this.live[this.live.length - 1];
        this.live.pop();
        this.free.push(b);
        continue;
      }

      // Keep tracers at least a couple of pixels wide however far away they are.
      const width = Math.max(0.22, b.pos.distanceTo(camPos) * 0.0019);
      _dir.copy(b.vel).normalize();
      _q.setFromUnitVectors(Z_AXIS, _dir);
      _p.copy(b.pos).addScaledVector(_dir, -TRACER_LENGTH / 2);
      _s.set(width, width, TRACER_LENGTH);
      _m.compose(_p, _q, _s);
      this.mesh.setMatrixAt(n, _m);
      this.mesh.setColorAt(n, b.team === 'player' ? PLAYER_TRACER : ENEMY_TRACER);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
