import * as THREE from 'three';
import { clamp, damp, lerp, smoothstep } from '../core/math.ts';
import { buildJet, type JetModel } from './jetModel.ts';

export type Team = 'player' | 'enemy';

/** Anything a missile seeker can follow. */
export interface Trackable {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  alive: boolean;
}

export interface Controls {
  pitch: number; // +1 = nose up
  roll: number; // +1 = roll right
  yaw: number; // +1 = nose right
  throttle: number; // 0..1 dry thrust
  boost: boolean; // afterburner
  brake: boolean; // air brake
}

export interface FlightConfig {
  maxPitchRate: number; // rad/s at corner speed
  maxRollRate: number;
  maxYawRate: number;
  cornerSpeed: number; // m/s, where the tightest turn happens
  stallSpeed: number;
  thrustIdle: number; // m/s^2
  thrustMil: number;
  thrustAB: number;
  dragK: number; // parasitic drag: a = k * v^2
  inducedDrag: number; // m/s^2 lost at a full-rate pull
  grip: number; // how fast the flight path follows the nose
  maxHp: number;
  radius: number; // hit sphere
}

export const PLAYER_FLIGHT: FlightConfig = {
  maxPitchRate: 0.98,
  maxRollRate: 3.3,
  maxYawRate: 0.34,
  cornerSpeed: 200,
  stallSpeed: 70,
  thrustIdle: 2,
  thrustMil: 16,
  thrustAB: 36,
  dragK: 1.56e-4,
  inducedDrag: 30,
  grip: 4.5,
  maxHp: 100,
  radius: 8,
};

export function enemyFlight(skill: number): FlightConfig {
  return {
    ...PLAYER_FLIGHT,
    maxPitchRate: 0.66 + 0.24 * skill,
    maxRollRate: 2.4 + 0.7 * skill,
    thrustAB: 33,
    maxHp: 100,
    radius: 11,
  };
}

const _e = new THREE.Euler();
const _dq = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _axis = new THREE.Vector3();
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_DOWN = new THREE.Vector3(0, -1, 0);

export class Aircraft implements Trackable {
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  readonly vel = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, -1);
  readonly up = new THREE.Vector3(0, 1, 0);
  readonly right = new THREE.Vector3(1, 0, 0);
  readonly team: Team;
  readonly cfg: FlightConfig;
  readonly model: JetModel;
  readonly mesh: THREE.Group;

  speed = 240;
  throttle = 0.5;
  ab = 0; // afterburner level 0..1
  pitchRate = 0;
  rollRate = 0;
  yawRate = 0;
  sink = 0;
  g = 1;
  braking = false;

  hp: number;
  alive = true;
  lastHitTime = -100;

  gunCooldown = 0;
  gunHeat = 0;
  gunJammed = false;
  /** Seconds until each missile rail is ready again (0 = ready). */
  rails: number[];
  railReload: number;
  flares: number;
  flareCooldown = 0;

  /** Distance travelled since the last trail particle, for even spacing. */
  trailDist = 0;
  smokeTimer = 0;
  label = '';

  constructor(team: Team, cfg: FlightConfig, rails = 4, railReload = 7, flares = 14) {
    this.team = team;
    this.cfg = cfg;
    this.hp = cfg.maxHp;
    this.rails = new Array<number>(rails).fill(0);
    this.railReload = railReload;
    this.flares = flares;
    this.model = buildJet(team === 'player' ? 'stealth' : 'bandit');
    this.mesh = this.model.group;
  }

  place(pos: THREE.Vector3, heading: number, speed: number): void {
    this.pos.copy(pos);
    // Heading 0 = north (-Z), increasing clockwise toward east (+X).
    this.quat.setFromAxisAngle(WORLD_UP, -heading);
    this.speed = speed;
    this.updateBasis();
    this.vel.copy(this.forward).multiplyScalar(speed);
    this.pitchRate = this.rollRate = this.yawRate = 0;
    this.sink = 0;
    this.syncMesh();
  }

  updateBasis(): void {
    this.forward.set(0, 0, -1).applyQuaternion(this.quat);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    this.right.set(1, 0, 0).applyQuaternion(this.quat);
  }

  /** Compass heading in radians, 0 = north (-Z), clockwise positive. */
  get heading(): number {
    return Math.atan2(this.forward.x, -this.forward.z);
  }

  get readyRails(): number {
    let n = 0;
    for (const r of this.rails) if (r <= 0) n++;
    return n;
  }

  /** Marks one rail as spent. Returns false if none was ready. */
  useRail(): boolean {
    for (let i = 0; i < this.rails.length; i++) {
      if (this.rails[i] <= 0) {
        this.rails[i] = this.railReload;
        return true;
      }
    }
    return false;
  }

  /**
   * Arcade flight model. Control inputs command body rates directly; the
   * interesting part is energy: hard turns bleed speed, speed sets how hard
   * you can turn, and the flight path lags the nose a little.
   */
  step(dt: number, c: Controls): void {
    const cfg = this.cfg;
    const v = this.speed;

    // Pitch authority peaks at corner speed: mushy when slow, g-limited when fast.
    let auth =
      v < cfg.cornerSpeed ? Math.pow(smoothstep(35, cfg.cornerSpeed, v), 0.7) : cfg.cornerSpeed / v;
    auth *= 1 - 0.55 * smoothstep(9000, 14000, this.pos.y);

    const wantPitch = c.pitch * cfg.maxPitchRate * auth * (c.pitch < 0 ? 0.6 : 1);
    const wantRoll = c.roll * cfg.maxRollRate * (0.3 + 0.7 * smoothstep(40, 170, v));
    const wantYaw = c.yaw * cfg.maxYawRate * auth;
    this.pitchRate = damp(this.pitchRate, wantPitch, 5.5, dt);
    this.rollRate = damp(this.rollRate, wantRoll, 7, dt);
    this.yawRate = damp(this.yawRate, wantYaw, 4, dt);

    _e.set(this.pitchRate * dt, -this.yawRate * dt, -this.rollRate * dt, 'XYZ');
    this.quat.multiply(_dq.setFromEuler(_e));

    // A banked wing pulls the nose around the horizon, so rolling alone starts a gentle turn.
    if (this.up.y > 0) {
      const turn = this.right.y * 0.24 * this.up.y * smoothstep(60, 160, v);
      this.quat.premultiply(_dq.setFromAxisAngle(WORLD_UP, turn * dt));
    }

    // Below stall speed the wing stops flying and the nose falls toward the ground.
    // Thin air raises the stall speed, which gives the world a soft ceiling.
    const thin = 1 + 2.2 * smoothstep(9500, 13500, this.pos.y);
    const lift = clamp((v / (cfg.stallSpeed * thin)) ** 2, 0, 1);
    if (lift < 1) {
      _axis.crossVectors(this.forward, WORLD_DOWN);
      if (_axis.lengthSq() > 1e-5) {
        _axis.normalize();
        this.quat.premultiply(_dq.setFromAxisAngle(_axis, (1 - lift) * 0.9 * dt));
      }
    }
    this.quat.normalize();
    this.updateBasis();

    // Engine and drag.
    this.braking = c.brake;
    this.throttle = damp(this.throttle, c.brake ? 0 : c.throttle, 2.2, dt);
    this.ab = damp(this.ab, c.boost && !c.brake ? 1 : 0, 3.5, dt);
    let thrust = lerp(cfg.thrustIdle, cfg.thrustMil, this.throttle) + this.ab * (cfg.thrustAB - cfg.thrustMil);
    thrust *= 1 - 0.8 * smoothstep(8000, 13500, this.pos.y);
    const pull = this.pitchRate / cfg.maxPitchRate;
    const drag = cfg.dragK * v * v * (c.brake ? 2.8 : 1) + cfg.inducedDrag * pull * pull;
    const gravity = -9.81 * this.forward.y;
    this.speed = Math.max(25, v + (thrust - drag + gravity) * dt);

    // The velocity vector chases the nose, which reads as angle of attack in hard turns.
    if (this.vel.lengthSq() > 1) _v.copy(this.vel).normalize();
    else _v.copy(this.forward);
    _v.lerp(this.forward, 1 - Math.exp(-cfg.grip * dt)).normalize();
    this.vel.copy(_v).multiplyScalar(this.speed);

    this.sink = damp(this.sink, (1 - lift) * 55, 1.2, dt);
    this.pos.addScaledVector(this.vel, dt);
    this.pos.y -= this.sink * dt;

    // Shown on the HUD. Scaled so a full-rate pull at corner speed reads about 9 g.
    this.g = ((this.pitchRate * v) / 9.81) * 0.42 + this.up.y;
  }

  /** Per-frame bookkeeping for weapons, independent of the flight model. */
  tickSystems(dt: number, firing: boolean): void {
    this.gunCooldown -= dt;
    this.flareCooldown -= dt;
    for (let i = 0; i < this.rails.length; i++) {
      if (this.rails[i] > 0) this.rails[i] = Math.max(0, this.rails[i] - dt);
    }
    if (firing && !this.gunJammed) {
      this.gunHeat += dt * 0.2;
      if (this.gunHeat >= 1) {
        this.gunHeat = 1;
        this.gunJammed = true;
      }
    } else {
      this.gunHeat = Math.max(0, this.gunHeat - dt * (this.gunJammed ? 0.3 : 0.4));
      if (this.gunJammed && this.gunHeat < 0.45) this.gunJammed = false;
    }
  }

  syncMesh(): void {
    this.mesh.position.copy(this.pos);
    this.mesh.quaternion.copy(this.quat);
  }

  updateVisual(time: number): void {
    this.syncMesh();
    const flicker = 0.9 + 0.1 * Math.sin(time * 61) + 0.06 * Math.sin(time * 173);
    for (const f of this.model.flames) {
      const r = f.userData.radius as number;
      const len = this.ab * 7.5 * (f.userData.reach as number) * flicker;
      f.visible = this.ab > 0.04;
      f.scale.set(r, r, Math.max(0.01, len));
    }
    const heat = 0.03 + this.throttle * 0.16 + this.ab * 1.7;
    this.model.glow.color.setRGB(heat, heat * 0.42, heat * 0.14);
  }

  /** World position of a point given in aircraft-local coordinates. */
  localToWorld(local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(local).applyQuaternion(this.quat).add(this.pos);
  }
}
