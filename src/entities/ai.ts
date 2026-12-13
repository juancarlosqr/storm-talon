import * as THREE from 'three';
import { clamp, rand, randSign } from '../core/math.ts';
import type { Aircraft, Controls, Trackable } from './aircraft.ts';

export type AIState = 'patrol' | 'attack' | 'extend' | 'evade';

/** What a pilot can see of the world each frame. */
export interface AIWorld {
  player: Aircraft;
  groundAt(x: number, z: number): number;
  /** Closest missile currently guiding on this aircraft, if any. */
  inboundMissile(ac: Aircraft): Trackable | null;
  /** Set by the director: whether a bandit may launch a missile right now. */
  missileBudget: boolean;
  worldRadius: number;
}

export const GUN_SPEED = 1050;

const _toP = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _local = new THREE.Vector3();
const _inv = new THREE.Quaternion();
const _ahead = new THREE.Vector3();
const _tmp = new THREE.Vector3();

export class AIPilot {
  readonly ac: Aircraft;
  readonly skill: number;
  state: AIState = 'patrol';
  /** Granted by the game director: only a few bandits press the attack at once. */
  aggressor = false;
  readonly ctl: Controls = { pitch: 0, roll: 0, yaw: 0, throttle: 0.6, boost: false, brake: false };
  wantGun = false;
  wantMissile = false;
  wantFlare = false;
  /** 0..1 progress toward a missile shot on the player; drives the lock warning. */
  lockProgress = 0;
  /** Training targets fly a fixed pattern instead of fighting: straight and level, or lazy S-turns. */
  drone: 'none' | 'steady' | 'weave' = 'none';

  private timer = 0;
  private waypoint = new THREE.Vector3();
  private hasWaypoint = false;
  private lockTimer = 0;
  private missileCooldown = rand(10, 24);
  /** Positive while squeezing the trigger, negative while resting between bursts. */
  private burst = 0;
  private jink = 1;
  private jinkTimer = 0;
  private noise = new THREE.Vector3();
  private noiseTarget = new THREE.Vector3();
  private noiseTimer = 0;
  private recovering = false;
  private droneHeading = NaN;
  private droneAlt = 0;
  private droneClock = rand(0, 10);

  constructor(ac: Aircraft, skill: number) {
    this.ac = ac;
    this.skill = skill;
  }

  update(dt: number, w: AIWorld): void {
    const ac = this.ac;
    const p = w.player;
    const c = this.ctl;
    this.wantGun = this.wantMissile = this.wantFlare = false;
    this.timer -= dt;
    this.missileCooldown -= dt;
    c.brake = false;
    c.boost = false;
    c.throttle = 0.6;

    if (this.drone !== 'none') {
      this.flyDrone(dt, w);
      this.lockProgress = 0;
      this.avoidGround(w);
      return;
    }

    _toP.subVectors(p.pos, ac.pos);
    const dist = _toP.length();
    _dir.copy(_toP).divideScalar(dist || 1);
    const offNose = Math.acos(clamp(ac.forward.dot(_dir), -1, 1));

    // Slowly wandering aim error; rookies wobble more.
    this.noiseTimer -= dt;
    if (this.noiseTimer <= 0) {
      this.noiseTimer = rand(0.5, 1.4);
      this.noiseTarget.set(rand(-1, 1), rand(-1, 1), rand(-1, 1));
    }
    this.noise.lerp(this.noiseTarget, 1 - Math.exp(-2 * dt));

    // --- threats ----------------------------------------------------------
    const threat = w.inboundMissile(ac);
    if (threat && this.state !== 'evade' && threat.pos.distanceTo(ac.pos) < 2400) {
      this.enter('evade', rand(2.6, 4.2));
      if (Math.random() < 0.35 + 0.5 * this.skill) this.wantFlare = true;
    }
    if (this.state === 'attack' && p.alive && dist < 1700) {
      // Player parked on our six and pointing at us: break before the guns come on.
      const behind = ac.forward.dot(_dir) < -0.3;
      const pointing = -p.forward.dot(_dir) > 0.93;
      if (behind && pointing && Math.random() < dt * (0.5 + this.skill)) {
        this.enter('evade', rand(2.5, 4.5));
      }
    }
    if (!p.alive && this.state !== 'patrol') this.enter('patrol', 0);

    switch (this.state) {
      case 'patrol':
        this.patrol(w);
        break;
      case 'attack':
        this.attack(dt, w, dist, offNose);
        break;
      case 'extend':
        this.steerDir(_tmp.subVectors(this.waypoint, ac.pos).normalize(), 0.75);
        c.throttle = 1;
        c.boost = true;
        if (this.timer <= 0) this.enter(this.aggressor ? 'attack' : 'patrol', 0);
        break;
      case 'evade':
        this.evade(dt, threat);
        if (this.timer <= 0) this.enter(this.aggressor ? 'attack' : 'patrol', 0);
        break;
    }

    if (this.state !== 'attack') {
      this.lockTimer = Math.max(0, this.lockTimer - dt * 2);
      this.lockProgress = 0;
    }

    this.avoidGround(w);
  }

  /** Target drone: hold a heading and altitude at a gentle cruise, turning back before the arena edge. */
  private flyDrone(dt: number, w: AIWorld): void {
    const ac = this.ac;
    const c = this.ctl;
    if (Number.isNaN(this.droneHeading)) {
      this.droneHeading = ac.heading;
      this.droneAlt = ac.pos.y;
    }
    this.droneClock += dt;
    if (Math.hypot(ac.pos.x, ac.pos.z) > w.worldRadius * 0.72) {
      this.droneHeading = Math.atan2(-ac.pos.x, ac.pos.z);
    }
    let h = this.droneHeading;
    if (this.drone === 'weave') h += Math.sin(this.droneClock * 0.45) * 0.9;
    const climb = clamp((this.droneAlt - ac.pos.y) / 900, -0.25, 0.25);
    _tmp.set(Math.sin(h), climb, -Math.cos(h)).normalize();
    this.steerDir(_tmp, this.drone === 'weave' ? 0.55 : 0.4);
    // Slower than the player's cruise, so the player closes without touching the throttle.
    c.throttle = clamp(0.28 + (190 - ac.speed) * 0.02, 0, 1);
    c.boost = ac.speed < 150;
  }

  private enter(state: AIState, time: number): void {
    this.state = state;
    this.timer = time;
    if (state === 'evade') {
      this.jink = randSign();
      this.jinkTimer = rand(1.2, 2.4);
    }
    if (state === 'patrol') this.hasWaypoint = false;
  }

  private patrol(w: AIWorld): void {
    const ac = this.ac;
    const p = w.player;
    if (this.aggressor && p.alive) {
      this.enter('attack', 0);
      return;
    }
    if (!this.hasWaypoint || this.timer <= 0 || ac.pos.distanceTo(this.waypoint) < 1400) {
      // Loiter in a loose ring around the player, inside the combat area.
      const ang = rand(0, Math.PI * 2);
      const rad = rand(2500, 6000);
      let x = p.pos.x + Math.cos(ang) * rad;
      let z = p.pos.z + Math.sin(ang) * rad;
      const r = Math.hypot(x, z);
      const lim = w.worldRadius * 0.85;
      if (r > lim) {
        x *= lim / r;
        z *= lim / r;
      }
      const y = Math.max(w.groundAt(x, z) + 900, clamp(p.pos.y + rand(-500, 1200), 1200, 5500));
      this.waypoint.set(x, y, z);
      this.hasWaypoint = true;
      this.timer = rand(10, 18);
    }
    this.steerDir(_tmp.subVectors(this.waypoint, ac.pos).normalize(), 0.6);
    this.ctl.throttle = 0.75;
    this.ctl.boost = ac.speed < 190;
  }

  private attack(dt: number, w: AIWorld, dist: number, offNose: number): void {
    const ac = this.ac;
    const p = w.player;
    const c = this.ctl;
    if (!this.aggressor) {
      this.enter('patrol', 0);
      return;
    }

    // Lead the target the way the cannon needs it; from far away this is near pure pursuit.
    const tof = Math.min(dist / GUN_SPEED, 2.5);
    _aim.copy(p.vel).sub(ac.vel).multiplyScalar(tof).add(p.pos);
    const wobble = dist * (0.008 + (1 - this.skill) * 0.03);
    _aim.addScaledVector(this.noise, wobble);
    // Respect a hard deck: do not chase the player into the dirt.
    const floor = w.groundAt(_aim.x, _aim.z) + 160;
    if (_aim.y < floor) _aim.y = floor;

    _tmp.subVectors(_aim, ac.pos).normalize();
    const aimOff = Math.acos(clamp(ac.forward.dot(_tmp), -1, 1));
    this.steerDir(_tmp, 1);

    c.throttle = 1;
    if (this.skill > 0.4 && dist < 2600) {
      // Better pilots manage closure so they arrive in the saddle instead of overshooting.
      const want = clamp(p.speed + (dist - 450) * 0.085, 170, 430);
      c.boost = ac.speed < want - 8;
      c.brake = ac.speed > want + 45 && offNose < 0.7;
      if (!c.boost && ac.speed > want) c.throttle = 0.4;
    } else {
      c.boost = dist > 1500 || ac.speed < 200;
      c.brake = dist < 500 && ac.speed > p.speed + 25 && offNose < 0.6;
    }

    // Cannon in bursts: a squeeze, then a pause, so the player gets windows to react.
    const onTarget = dist < 850 && aimOff < 0.03;
    if (this.burst > 0) {
      this.burst -= dt;
      if (onTarget) this.wantGun = true;
      if (this.burst <= 0) this.burst = -rand(0.9, 1.8) + this.skill * 0.5;
    } else if (this.burst < 0) {
      this.burst = Math.min(0, this.burst + dt);
    } else if (onTarget) {
      this.burst = rand(0.45, 0.8) + this.skill * 0.4;
    }

    // Missile shot: needs the player held near the nose for a while, and a
    // geometry the missile can actually fly (short range in a tail chase).
    const lockTime = 3.6 - 1.5 * this.skill;
    const receding = p.vel.dot(_dir) > 90;
    const maxRange = receding ? 2600 : 4600;
    if (dist > 900 && dist < maxRange && offNose < 0.36) this.lockTimer += dt;
    else this.lockTimer = Math.max(0, this.lockTimer - dt * 2);
    this.lockProgress = this.missileCooldown <= 0 ? clamp(this.lockTimer / lockTime, 0, 1) : 0;
    if (this.lockTimer >= lockTime && this.missileCooldown <= 0 && w.missileBudget) {
      this.wantMissile = true;
      this.lockTimer = 0;
      this.missileCooldown = rand(20, 32) - this.skill * 7;
    }

    // Overshot or merged: extend away, rebuild energy, then come back around.
    if (dist < 260 || (dist < 1000 && offNose > 2.0)) {
      const h = ac.heading + rand(0.3, 1.0) * randSign();
      this.waypoint.set(
        ac.pos.x + Math.sin(h) * 9000,
        clamp(ac.pos.y + rand(-400, 900), 900, 6000),
        ac.pos.z - Math.cos(h) * 9000,
      );
      this.enter('extend', rand(3, 5.5));
    }
  }

  private evade(dt: number, threat: Trackable | null): void {
    const ac = this.ac;
    const c = this.ctl;
    this.jinkTimer -= dt;
    if (this.jinkTimer <= 0) {
      this.jink = -this.jink;
      this.jinkTimer = rand(1.3, 2.6);
    }
    if (threat) {
      // Put the missile on the beam: turn hard across its flight path.
      _tmp.subVectors(threat.pos, ac.pos).normalize();
      _dir.crossVectors(_tmp, ac.up).multiplyScalar(this.jink);
      if (_dir.lengthSq() < 0.01) _dir.copy(ac.right).multiplyScalar(this.jink);
      _dir.normalize();
      _dir.y -= 0.15;
      this.steerDir(_dir.normalize(), 1);
    } else {
      // Break turn: roll to about 80 degrees of bank and pull.
      const bank = Math.atan2(-ac.right.y, ac.up.y);
      c.roll = clamp((this.jink * 1.4 - bank) * 2.5, -1, 1);
      c.pitch = 1;
      c.yaw = 0;
    }
    c.throttle = 1;
    c.boost = true;
  }

  /**
   * Fighter-style steering: roll until the target is on the lift vector, then
   * pull. Close to the nose, switch to small pitch and rudder corrections.
   */
  private steerDir(dirWorld: THREE.Vector3, maxPull: number): void {
    const ac = this.ac;
    const c = this.ctl;
    _inv.copy(ac.quat).invert();
    _local.copy(dirWorld).applyQuaternion(_inv);
    const ang = Math.acos(clamp(-_local.z, -1, 1));
    if (ang < 0.1) {
      c.pitch = clamp(_local.y * 14, -1, 1);
      c.yaw = clamp(_local.x * 14, -1, 1);
      // Ease the wings back toward level while tracking.
      const bank = Math.atan2(-ac.right.y, ac.up.y);
      c.roll = clamp(_local.x * 6 - bank * 0.6, -1, 1);
    } else {
      const rollErr = Math.atan2(_local.x, _local.y);
      const aligned = Math.cos(rollErr);
      c.roll = clamp(rollErr * 2.4, -1, 1);
      c.pitch = aligned > 0.25 ? clamp(ang * 2.6, 0, 1) * maxPull * aligned : 0.05;
      c.yaw = clamp(_local.x * 1.5, -1, 1) * 0.5;
    }
  }

  /** Overrides everything else when the ground is coming up. */
  private avoidGround(w: AIWorld): void {
    const ac = this.ac;
    const c = this.ctl;
    let clearance = ac.pos.y - w.groundAt(ac.pos.x, ac.pos.z);
    for (const t of [1.2, 2.4, 3.6]) {
      _ahead.copy(ac.pos).addScaledVector(ac.vel, t);
      clearance = Math.min(clearance, _ahead.y - w.groundAt(_ahead.x, _ahead.z));
    }
    const margin = 240 + ac.speed * 0.55;
    if (clearance < margin) this.recovering = true;
    else if (clearance > margin + 220) this.recovering = false;
    if (ac.pos.y > 8500 && ac.forward.y > -0.1) {
      // Ceiling: nose back down toward the fight.
      _tmp.set(ac.forward.x, -0.35, ac.forward.z).normalize();
      this.steerDir(_tmp, 0.7);
      return;
    }
    if (!this.recovering) return;
    _tmp.set(ac.forward.x, 0, ac.forward.z);
    if (_tmp.lengthSq() < 1e-4) _tmp.set(ac.up.x, 0, ac.up.z);
    _tmp.normalize();
    _tmp.y = 1.1;
    this.steerDir(_tmp.normalize(), 1);
    c.throttle = 1;
    c.boost = true;
    c.brake = false;
    this.wantGun = false;
  }
}
