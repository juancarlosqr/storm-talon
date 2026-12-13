import * as THREE from 'three';
import type { AudioSys } from '../core/audio.ts';
import { clamp, damp, lerp, smoothstep } from '../core/math.ts';
import type { Aircraft, Controls } from '../entities/aircraft.ts';
import { CAT_LENGTH, CAT_X, CAT_Z, DECK_Y, type Carrier } from '../entities/carrier.ts';
import type { Particles } from '../fx/particles.ts';

// Timeline of the launch, in seconds.
const T_DECK = 3.4; // cut from the wide shot to the deck
const T_BURNER = 4.1; // afterburner lights
const T_BOW = 5.9; // cut to the camera at the bow
const T_FIRE = 6.2; // catapult fires
/** Speed off the end of the catapult. */
const END_SPEED = 86;
const ACCEL = (END_SPEED * END_SPEED) / (2 * CAT_LENGTH);
const T_AIR = T_FIRE + END_SPEED / ACCEL;
const T_CHASE = T_AIR + 1.1; // cut to the chase camera
const T_END = T_AIR + 4.4; // the player takes over

/** How far ahead of the carrier, and how high, a skipped launch drops the player. */
export const SKIP_AHEAD = 1500;
export const SKIP_ALT = 320;
export const SKIP_SPEED = 215;

const _l = new THREE.Vector3();
const _look = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The carrier launch that opens a sortie: a wide shot of the ship, the jet on
 * the catapult lighting its burner, the shot down the deck, and a climb-out
 * that hands over to the player without a cut.
 */
export class Intro {
  t = 0;
  /** True once the final shot is the ordinary chase camera, which the game drives. */
  chase = false;
  /** Field of view for the scripted shots. */
  fov = 40;
  /** Camera shake the game should add this frame. */
  shake = 0;
  /** Radio caption for the current beat. */
  line = '';

  private player: Aircraft;
  private carrier: Carrier;
  private camera: THREE.PerspectiveCamera;
  private particles: Particles;
  private audio: AudioSys;
  private training: boolean;
  private airborne = false;
  private fired = false;
  private ctl: Controls = { pitch: 0, roll: 0, yaw: 0, throttle: 1, boost: true, brake: false };

  constructor(
    player: Aircraft,
    carrier: Carrier,
    camera: THREE.PerspectiveCamera,
    particles: Particles,
    audio: AudioSys,
    training: boolean,
  ) {
    this.player = player;
    this.carrier = carrier;
    this.camera = camera;
    this.particles = particles;
    this.audio = audio;
    this.training = training;

    // Park the jet on catapult one, wheels down, engine at idle.
    carrier.toWorld(_l.set(CAT_X, DECK_Y + player.model.gearHeight, CAT_Z), _l);
    player.place(_l, carrier.heading, 0);
    player.throttle = 0.1;
    player.ab = 0;
    player.model.gear.visible = true;
    player.mesh.visible = true;
  }

  /** Advances the sequence. Returns true when the player should take control. */
  update(dt: number, time: number): boolean {
    this.t += dt;
    const t = this.t;
    const p = this.player;
    const c = this.carrier;
    const deckY = DECK_Y + p.model.gearHeight;
    this.shake = 0;

    // --- the jet ---
    if (t < T_FIRE) {
      const lit = t > T_BURNER;
      p.throttle = damp(p.throttle, lit ? 1 : 0.1, 2.5, dt);
      p.ab = damp(p.ab, lit ? 1 : 0, 3, dt);
      // Wisps from the catapult track while the shuttle takes tension.
      if (t > T_DECK && Math.random() < dt * 9) {
        c.toWorld(_l.set(CAT_X, DECK_Y + 0.3, CAT_Z - 4 - Math.random() * 30), _l);
        this.particles.steam(_l.x, _l.y, _l.z, 0.6);
      }
    } else if (!this.airborne) {
      if (!this.fired) {
        this.fired = true;
        this.audio.catapult();
      }
      const tt = t - T_FIRE;
      const run = 0.5 * ACCEL * tt * tt;
      p.speed = ACCEL * tt;
      c.toWorld(_l.set(CAT_X, deckY, CAT_Z - run), p.pos);
      p.vel.copy(c.forward).multiplyScalar(p.speed);
      p.throttle = 1;
      p.ab = 1;
      for (let i = 0; i < 2; i++) {
        c.toWorld(_l.set(CAT_X, DECK_Y + 0.3, CAT_Z - run + 3 + Math.random() * 8), _l);
        this.particles.steam(_l.x, _l.y, _l.z);
      }
      if (run >= CAT_LENGTH + 5) {
        // Off the bow: from here the real flight model flies the jet.
        this.airborne = true;
        p.place(p.pos, c.heading, END_SPEED);
      }
    }
    if (this.airborne) {
      const ctl = this.ctl;
      const pitch = Math.asin(clamp(p.forward.y, -1, 1));
      const want = 0.25 * smoothstep(0, 1.3, t - T_AIR);
      ctl.pitch = clamp((want - pitch) * 5 - p.pitchRate * 0.6, -1, 1);
      ctl.roll = clamp(-Math.atan2(-p.right.y, p.up.y) * 2, -1, 1);
      p.step(dt, ctl);
      if (t > T_AIR + 1.5) p.model.gear.visible = false;
    }
    p.updateVisual(time);

    // --- the camera ---
    const cam = this.camera;
    this.chase = t >= T_CHASE;
    if (t < T_DECK) {
      // Wide: sweeping in off the port bow, the whole ship in frame.
      const k = smoothstep(0, 1, t / T_DECK);
      c.toWorld(_l.set(lerp(-185, -125, k), lerp(70, 44, k), lerp(-350, -285, k)), cam.position);
      c.toWorld(_look.set(2, 14, -20), _look);
      cam.up.copy(UP);
      cam.lookAt(_look);
      this.fov = 36;
    } else if (t < T_BOW) {
      // On deck, low behind the jet's wing as the burner lights.
      const k = (t - T_DECK) / (T_BOW - T_DECK);
      c.toWorld(_l.set(CAT_X + lerp(18, 15, k), deckY + lerp(0.2, 1, k), CAT_Z + lerp(13, 9.5, k)), cam.position);
      c.toWorld(_look.set(CAT_X, deckY + 0.3, CAT_Z - 1), _look);
      cam.up.copy(UP);
      cam.lookAt(_look);
      this.fov = 46;
      this.shake = p.ab * 0.22;
    } else if (!this.chase) {
      // At the bow, watching the jet come down the catapult and go overhead.
      c.toWorld(_l.set(-7, DECK_Y + 1.5, CAT_Z - CAT_LENGTH + 1), cam.position);
      cam.up.copy(UP);
      cam.lookAt(p.pos);
      const dist = cam.position.distanceTo(p.pos);
      this.fov = clamp(lerp(52, 26, (dist - 12) / 80), 26, 52);
      this.shake = clamp(1 - dist / 45, 0, 1) * 1.4;
    }

    // --- radio ---
    if (t < T_DECK) this.line = 'Tower: Talon One, you are cleared for launch.';
    else if (t < T_BURNER) this.line = 'Catapult one. Tension on.';
    else if (t < T_FIRE) this.line = 'Burners.';
    else if (t < T_AIR + 0.4) this.line = 'Launch!';
    else {
      this.line = this.training
        ? 'Talon One is airborne. Head for the practice area.'
        : 'Talon One is airborne. Good hunting.';
    }

    return t >= T_END;
  }
}
