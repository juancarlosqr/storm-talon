import * as THREE from 'three';
import { clamp, damp, rand } from './core/math.ts';
import { Input, type PlayerCommands } from './core/input.ts';
import { AudioSys } from './core/audio.ts';
import { disposeTree } from './core/dispose.ts';
import { WORLD_RADIUS } from './world/terrain.ts';
import { World } from './world/world.ts';
import { WORLDS } from './world/worlds.ts';
import { Particles } from './fx/particles.ts';
import { Aircraft, PLAYER_FLIGHT, enemyFlight, type Controls, type Team, type Trackable } from './entities/aircraft.ts';
import { AIPilot, GUN_SPEED, type AIWorld } from './entities/ai.ts';
import { Bullets } from './weapons/bullets.ts';
import { ENEMY_MISSILE, Missiles, PLAYER_MISSILE, type Missile, type MissileEnd } from './weapons/missiles.ts';
import { Hud, HUD_COLORS, type HudState } from './ui/hud.ts';
import { Intro, SKIP_AHEAD, SKIP_ALT, SKIP_SPEED } from './modes/intro.ts';
import { Training } from './modes/training.ts';

type State = 'menu' | 'intro' | 'playing' | 'paused' | 'dead';
export type Mode = 'combat' | 'training';
type Cause = 'gun' | 'missile' | 'crash' | 'collision' | 'bounds';

interface Wreck {
  ac: Aircraft;
  spin: THREE.Vector3;
  age: number;
}

interface Flare extends Trackable {
  life: number;
}

export interface SpawnOptions {
  /** Fly a fixed pattern as a practice target instead of fighting. */
  drone?: 'steady' | 'weave';
  label?: string;
  skill?: number;
  /** Radians off the player's nose, positive to the right. */
  bearing?: number;
  /** Random extra bearing either side, in radians. */
  spread?: number;
}

const BEST_KEY = 'storm-talon-best';
const WORLD_KEY = 'storm-talon-world';
const LOCK_RANGE = 5500;
const LOCK_CONE = 0.38;
const LOCK_TIME = 1.25;
const OUT_OF_BOUNDS_TIME = 12;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _off = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);

export class Game {
  state: State = 'menu';
  mode: Mode = 'combat';
  /** Debug: ignore damage to the player. */
  god = false;

  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 1, 95000);
  readonly particles = new Particles();
  readonly bullets = new Bullets();
  readonly missiles = new Missiles();
  readonly hud: Hud;
  readonly input: Input;
  readonly audio = new AudioSys();

  world!: World;
  worldIndex = 0;
  player!: Aircraft;
  enemies: Aircraft[] = [];
  target: Aircraft | null = null;
  lock = 0;
  wave = 0;
  score = 0;
  kills = 0;
  best = 0;
  time = 0;
  training: Training | null = null;
  intro: Intro | null = null;

  private pilots = new Map<Aircraft, AIPilot>();
  private all: Aircraft[] = [];
  private wrecks: Wreck[] = [];
  private flares: Flare[] = [];
  private ctl: Controls = { pitch: 0, roll: 0, yaw: 0, throttle: 0.45, boost: false, brake: false };
  private camQuat = new THREE.Quaternion();
  private shake = 0;
  private cockpit = false;
  private menuAngle = 0;
  private waveTimer = 0;
  private directorTimer = 0;
  private enemyMissileGap = 0;
  private boundsTimer = -1;
  private deadTimer = 0;
  private deathCause = '';
  private lastFrame = 0;
  private leadPoint = new THREE.Vector3();
  private hasLead = false;
  private cineLine = '';
  private crashText = 'Flew into the ground';
  private aiWorld: AIWorld;
  private hudState: HudState;
  private el: Record<string, HTMLElement> = {};
  private worldButtons: HTMLButtonElement[] = [];

  constructor(canvas: HTMLCanvasElement, hudCanvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.scene.environmentIntensity = 0.85;
    this.scene.add(this.bullets.mesh, this.missiles.group, this.particles.mesh);

    this.hud = new Hud(hudCanvas);
    this.input = new Input(canvas);
    this.best = Number(localStorage.getItem(BEST_KEY) ?? 0) || 0;

    this.aiWorld = {
      player: null as unknown as Aircraft,
      // Enemy pilots fly by the cautious floor, so they stay clear of towers and icebergs.
      groundAt: (x, z) => this.world.floorAt(x, z),
      inboundMissile: (ac) => this.missiles.inbound(ac),
      missileBudget: false,
      worldRadius: WORLD_RADIUS,
    };
    this.hudState = {
      camera: this.camera,
      player: null as unknown as Aircraft,
      enemies: this.enemies,
      missiles: this.missiles.pool,
      target: null,
      lock: 0,
      leadPoint: null,
      agl: 0,
      wave: 0,
      score: 0,
      time: 0,
      enemyLocking: false,
      incoming: null,
      pullUp: false,
      outOfBounds: -1,
      worldRadius: WORLD_RADIUS,
      cockpit: false,
      training: false,
      label: '',
      home: null,
    };

    this.bindUi();
    const saved = localStorage.getItem(WORLD_KEY);
    this.loadWorld(Math.max(0, WORLDS.findIndex((w) => w.id === saved)));
    this.spawnPlayer();

    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.setPaused(true);
    });
    this.resize();
  }

  start(): void {
    this.lastFrame = performance.now();
    this.renderer.setAnimationLoop((ms) => this.frame(ms));
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.hud.resize(w, h, Math.min(window.devicePixelRatio, 2));
  }

  private bindUi(): void {
    const ids = [
      'menu', 'pause', 'gameover', 'cine', 'cine-line', 'worlds', 'start', 'train', 'resume', 'quit',
      'restart', 'go-menu', 'best', 'go-cause', 'go-score', 'go-kills', 'go-wave', 'go-best',
    ];
    for (const id of ids) this.el[id] = document.getElementById(id)!;

    WORLDS.forEach((w, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'world';
      b.setAttribute('role', 'radio');
      b.innerHTML = `<kbd>${i + 1}</kbd><strong>${w.name}</strong><span>${w.blurb}</span>`;
      b.addEventListener('click', () => this.selectWorld(i));
      this.el.worlds.append(b);
      this.worldButtons.push(b);
    });

    this.el.start.addEventListener('click', () => this.launch('combat', true));
    this.el.train.addEventListener('click', () => this.launch('training', true));
    this.el.restart.addEventListener('click', () => this.launch(this.mode, false));
    this.el.resume.addEventListener('click', () => this.setPaused(false));
    this.el.quit.addEventListener('click', () => this.toMenu());
    this.el['go-menu'].addEventListener('click', () => this.toMenu());
    this.showBest();
  }

  private showBest(): void {
    this.el.best.textContent = this.best > 0 ? `BEST ${this.best.toLocaleString('en-US')}` : '';
  }

  // ---- worlds -------------------------------------------------------------

  private groundAt = (x: number, z: number): number => this.world.groundAt(x, z);

  private loadWorld(index: number): void {
    if (this.world) this.world.dispose(this.scene);
    const def = WORLDS[index];
    this.worldIndex = index;
    this.world = new World(def, this.renderer);
    this.world.attach(this.scene);
    this.particles.setFog(def.sky.horizon, def.sky.fogNear, def.sky.fogFar);
    this.particles.dust = def.dust;
    this.hudState.home = this.world.carrier.pos;
    localStorage.setItem(WORLD_KEY, def.id);
    this.worldButtons.forEach((b, i) => {
      b.classList.toggle('selected', i === index);
      b.setAttribute('aria-checked', String(i === index));
    });
  }

  /** Switch theatre from the menu; the title screen flies over whichever one is picked. */
  selectWorld(index: number): void {
    if (this.state !== 'menu' || index === this.worldIndex || !WORLDS[index]) return;
    this.particles.clear();
    this.loadWorld(index);
    this.spawnPlayer();
  }

  /** A safe point in the air a few kilometres ahead of the carrier. */
  private airStart(out: THREE.Vector3): THREE.Vector3 {
    const c = this.world.carrier;
    out.copy(c.pos).addScaledVector(c.forward, 3200);
    out.y = Math.max(1700, this.world.floorAt(out.x, out.z) + 1300);
    return out;
  }

  // ---- lifecycle ----------------------------------------------------------

  private spawnPlayer(): void {
    if (this.player) {
      this.scene.remove(this.player.mesh);
      disposeTree(this.player.mesh);
    }
    const p = new Aircraft('player', PLAYER_FLIGHT, 4, 7, 14);
    p.place(this.airStart(_v), this.world.carrier.heading, 235);
    this.scene.add(p.mesh);
    this.player = p;
    this.aiWorld.player = p;
    this.hudState.player = p;
    this.camQuat.copy(p.quat);
    this.rebuildAll();
  }

  private rebuildAll(): void {
    this.all = [this.player, ...this.enemies];
  }

  private discard(ac: Aircraft): void {
    this.scene.remove(ac.mesh);
    disposeTree(ac.mesh);
  }

  /** Takes every enemy out of the sky without ceremony. */
  removeEnemies(): void {
    for (const e of this.enemies) this.discard(e);
    this.enemies.length = 0;
    this.pilots.clear();
    this.target = null;
    this.lock = 0;
    this.rebuildAll();
  }

  private clearSortie(): void {
    this.removeEnemies();
    for (const w of this.wrecks) this.discard(w.ac);
    this.wrecks.length = 0;
    this.flares.length = 0;
    this.bullets.clear();
    this.missiles.clear();
    this.particles.clear();
    this.hud.clearMessages();
    this.hud.hitFlash = 0;
    this.training?.stop();
    this.training = null;
    this.intro = null;
  }

  /** Start (or restart) a sortie. With `withIntro` it opens on the carrier launch. */
  launch(mode: Mode, withIntro: boolean): void {
    this.audio.start();
    this.clearSortie();
    this.mode = mode;
    this.spawnPlayer();
    this.target = null;
    this.lock = 0;
    this.wave = 0;
    this.score = 0;
    this.kills = 0;
    this.enemyMissileGap = 0;
    this.boundsTimer = -1;
    this.shake = 0;
    this.cockpit = false;
    for (const id of ['menu', 'gameover', 'pause']) this.el[id].classList.add('hidden');
    (document.activeElement as HTMLElement | null)?.blur?.();

    if (mode === 'training') {
      this.player.railReload = 2.5;
      this.training = new Training(this);
    }
    if (withIntro) {
      this.intro = new Intro(this.player, this.world.carrier, this.camera, this.particles, this.audio, mode === 'training');
      this.state = 'intro';
      this.cineLine = '';
      this.el['cine-line'].textContent = '';
      this.el.cine.classList.remove('hidden');
      this.hud.clear();
    } else {
      this.takeControl(false);
    }
  }

  /** The launch sequence is over (or was skipped): hand the jet to the player. */
  private finishIntro(skipped: boolean): void {
    const p = this.player;
    if (skipped) {
      const c = this.world.carrier;
      _v.copy(c.pos).addScaledVector(c.forward, SKIP_AHEAD);
      _v.y = SKIP_ALT;
      p.place(_v, c.heading, SKIP_SPEED);
      p.throttle = 0.6;
      p.ab = 0;
      this.camQuat.copy(p.quat);
    }
    p.model.gear.visible = false;
    this.takeControl(true);
  }

  private takeControl(fromLaunch: boolean): void {
    this.intro = null;
    this.el.cine.classList.add('hidden');
    this.state = 'playing';
    this.waveTimer = fromLaunch ? 6 : 2.2;
    this.training?.start();
    if (fromLaunch) this.hud.message('YOU HAVE CONTROL', HUD_COLORS.GREEN, 2.4);
  }

  /** Abandon the sortie and return to the title screen. */
  toMenu(): void {
    this.clearSortie();
    this.spawnPlayer();
    this.cockpit = false;
    this.shake = 0;
    this.state = 'menu';
    for (const id of ['gameover', 'pause', 'cine']) this.el[id].classList.add('hidden');
    this.el.menu.classList.remove('hidden');
    this.showBest();
    this.hud.clear();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  private setPaused(paused: boolean): void {
    if (paused && this.state === 'playing') this.state = 'paused';
    else if (!paused && this.state === 'paused') this.state = 'playing';
    this.el.pause.classList.toggle('hidden', this.state !== 'paused');
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  private gameOver(): void {
    if (this.score > this.best) {
      this.best = this.score;
      localStorage.setItem(BEST_KEY, String(this.best));
    }
    this.el['go-cause'].textContent = this.deathCause;
    this.el['go-score'].textContent = this.score.toLocaleString('en-US');
    this.el['go-kills'].textContent = String(this.kills);
    this.el['go-wave'].textContent = String(Math.max(1, this.wave));
    this.el['go-best'].textContent = this.best.toLocaleString('en-US');
    this.el.gameover.classList.remove('hidden');
  }

  // ---- main loop ----------------------------------------------------------

  private frame(ms: number): void {
    const dt = clamp((ms - this.lastFrame) / 1000, 0, 0.05);
    this.lastFrame = ms;
    this.input.flying = this.state === 'playing';
    const cmd = this.input.read();

    if (cmd.mute) this.audio.toggleMute();
    switch (this.state) {
      case 'menu': {
        const n = WORLDS.length;
        if (cmd.digit >= 1 && cmd.digit <= n) this.selectWorld(cmd.digit - 1);
        else if (cmd.menuLeft) this.selectWorld((this.worldIndex + n - 1) % n);
        else if (cmd.menuRight) this.selectWorld((this.worldIndex + 1) % n);
        if (cmd.confirm) this.launch('combat', true);
        else if (cmd.train) this.launch('training', true);
        else this.updateMenu(dt);
        break;
      }
      case 'intro':
        // The key that started the launch is still down on the first frames; ignore it.
        if ((cmd.confirm || cmd.pause || cmd.gun) && this.intro!.t > 0.7) this.finishIntro(true);
        else this.updateIntro(dt);
        break;
      case 'playing':
        if (cmd.pause) this.setPaused(true);
        else this.update(dt, cmd);
        break;
      case 'paused':
        if (cmd.quit) this.toMenu();
        else if (cmd.pause || cmd.confirm) this.setPaused(false);
        break;
      case 'dead':
        this.updateDead(dt);
        if (this.deadTimer > 1.2) {
          if (cmd.confirm) this.launch(this.mode, false);
          else if (cmd.quit || cmd.pause) this.toMenu();
        }
        break;
    }
    this.input.endFrame();
    this.renderer.render(this.scene, this.camera);
  }

  /** Advance the simulation by `dt` seconds. Exposed for headless testing. */
  update(dt: number, cmd: PlayerCommands): void {
    this.time += dt;
    const p = this.player;

    if (cmd.toggleView) {
      this.cockpit = !this.cockpit;
      p.mesh.visible = !this.cockpit;
    }

    // --- player flight ---
    const c = this.ctl;
    c.pitch = cmd.pitch;
    c.roll = cmd.roll;
    c.yaw = cmd.yaw;
    c.boost = cmd.boost;
    c.brake = cmd.brake;
    c.throttle = cmd.boost ? 1 : 0.45;
    p.step(dt, c);

    const firing = cmd.gun && !p.gunJammed;
    p.tickSystems(dt, firing);
    if (firing && p.gunCooldown <= 0) {
      p.gunCooldown = 1 / 18;
      this.fireGun(p, 0.0035, 14);
      this.audio.gun();
      this.shake = Math.max(this.shake, 0.12);
    }

    this.updateTargeting(dt, cmd);
    if (cmd.missile) this.playerMissile();
    if (cmd.flare) this.dropFlares(p);

    this.updateEnemies(dt);
    this.updateWorld(dt);
    this.checkPlayerHazards(dt);
    if (this.training) this.training.update(dt, cmd);
    else this.updateWaves(dt);

    // Slow field repairs once nobody has hit you for a while.
    if (p.alive && this.time - p.lastHitTime > 7 && p.hp < p.cfg.maxHp) {
      p.hp = Math.min(p.cfg.maxHp, p.hp + dt * 2.5);
    }

    this.updateCamera(dt);
    this.updateHud(dt);
  }

  private updateMenu(dt: number): void {
    this.time += dt;
    const p = this.player;
    // Lazy autopilot orbit so the title screen has something to look at.
    const bank = Math.atan2(-p.right.y, p.up.y);
    const c = this.ctl;
    c.roll = clamp((0.55 - bank) * 2, -1, 1);
    c.pitch = clamp(-p.forward.y * 4 + 0.08, -1, 1);
    c.yaw = 0;
    c.throttle = 0.45;
    c.boost = false;
    c.brake = false;
    p.step(dt, c);
    p.updateVisual(this.time);
    this.particles.update(dt);
    this.world.update(dt, this.time);
    this.updateCamera(dt);
    this.audio.update(this.time, 0, 0, 0, 0, false, false);
    this.hud.clear();
  }

  private updateIntro(dt: number): void {
    this.time += dt;
    const intro = this.intro!;
    const p = this.player;
    const wasChase = intro.chase;
    const done = intro.update(dt, this.time);
    if (intro.chase && !wasChase) {
      // Cut to the chase camera: start it squarely behind the jet.
      this.camQuat.copy(p.quat);
      this.camera.fov = 64;
      this.camera.updateProjectionMatrix();
    }
    if (intro.line !== this.cineLine) {
      this.cineLine = intro.line;
      this.el['cine-line'].textContent = intro.line;
    }
    this.shake = Math.max(this.shake, intro.shake);
    this.particles.update(dt);
    this.world.update(dt, this.time);
    this.updateCamera(dt);
    this.audio.update(this.time, p.throttle, p.ab, p.speed, 0, false, true);
    this.hud.clear();
    if (done) this.finishIntro(false);
  }

  private updateDead(dt: number): void {
    this.time += dt;
    this.deadTimer += dt;
    this.updateEnemies(dt);
    this.updateWorld(dt);
    this.updateCamera(dt);
    this.audio.update(this.time, 0, 0, 0, 0, false, false);
    this.hud.clear();
    if (this.deadTimer > 2.4 && this.el.gameover.classList.contains('hidden')) this.gameOver();
  }

  // ---- weapons ------------------------------------------------------------

  private fireGun(ac: Aircraft, spread: number, damage: number): void {
    _v.copy(ac.forward)
      .addScaledVector(ac.right, (Math.random() * 2 - 1) * spread)
      .addScaledVector(ac.up, (Math.random() * 2 - 1) * spread)
      .normalize();
    _v2.copy(ac.pos).addScaledVector(ac.forward, 12).addScaledVector(ac.up, -0.6);
    _v.multiplyScalar(GUN_SPEED).add(ac.vel);
    this.bullets.fire(_v2, _v, ac.team, damage, 1.6);
  }

  private playerMissile(): void {
    const p = this.player;
    if (!p.alive) return;
    if (this.training && !this.training.allowMissile) {
      this.hud.message('GUNS ONLY FOR THIS LESSON', HUD_COLORS.AMBER, 1.2);
      return;
    }
    if (!p.useRail()) {
      this.hud.message('NO MISSILE READY', HUD_COLORS.AMBER, 1);
      return;
    }
    const locked = this.lock >= 1 && this.target && this.target.alive;
    this.missiles.launch(p, locked ? this.target : null, PLAYER_MISSILE);
    this.audio.missile();
    this.hud.message(locked ? 'FOX TWO' : 'FOX TWO  (NO LOCK)', HUD_COLORS.GREEN, 1.4);
    this.shake = Math.max(this.shake, 0.5);
    this.lock = 0;
  }

  /** Has an enemy aircraft launch a missile at the player, outside the usual rationing. */
  fireEnemyMissile(from: Aircraft): void {
    this.missiles.launch(from, this.player, ENEMY_MISSILE);
    this.hud.message('MISSILE LAUNCH', HUD_COLORS.RED, 1.8);
  }

  private dropFlares(ac: Aircraft): void {
    if (!ac.alive || ac.flares <= 0 || ac.flareCooldown > 0) return;
    ac.flares--;
    ac.flareCooldown = 0.9;
    let first: Flare | null = null;
    for (let i = 0; i < 4; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const f: Flare = {
        pos: ac.pos.clone().addScaledVector(ac.up, -2),
        vel: ac.vel
          .clone()
          .multiplyScalar(0.7)
          .addScaledVector(ac.up, -28 - Math.random() * 14)
          .addScaledVector(ac.right, side * (30 + Math.random() * 30)),
        alive: true,
        life: 3 + Math.random(),
      };
      this.flares.push(f);
      first ??= f;
    }
    // Each missile chasing this aircraft may be seduced by the decoys.
    const chance = ac.team === 'player' ? 0.55 : 0.26;
    for (const m of this.missiles.pool) {
      if (!m.alive || m.target !== ac) continue;
      if (m.pos.distanceTo(ac.pos) < 3500 && Math.random() < chance) {
        m.target = first;
        if (ac === this.player) {
          this.hud.message('MISSILE DECOYED', HUD_COLORS.GREEN, 1.6);
          this.training?.onEnemyMissile(false);
        }
      }
    }
    if (ac === this.player) this.audio.flare();
  }

  private updateTargeting(dt: number, cmd: PlayerCommands): void {
    const p = this.player;
    if (this.target && !this.target.alive) this.target = null;

    if (cmd.nextTarget) {
      const list = this.enemies.filter((e) => e.alive).sort((a, b) => a.pos.distanceToSquared(p.pos) - b.pos.distanceToSquared(p.pos));
      if (list.length) {
        const i = this.target ? list.indexOf(this.target) : -1;
        this.target = list[(i + 1) % list.length];
        this.lock = 0;
      }
    }
    if (!this.target) {
      // Auto-pick whoever is closest to the nose, with distance as a tiebreaker.
      let best = Infinity;
      for (const e of this.enemies) {
        if (!e.alive) continue;
        _v.subVectors(e.pos, p.pos);
        const d = _v.length();
        const ang = Math.acos(clamp(_v.dot(p.forward) / (d || 1), -1, 1));
        const cost = d + ang * 3500;
        if (cost < best) {
          best = cost;
          this.target = e;
        }
      }
      this.lock = 0;
    }

    this.hasLead = false;
    const t = this.target;
    if (!t) {
      this.lock = 0;
      return;
    }
    _v.subVectors(t.pos, p.pos);
    const dist = _v.length();
    const ang = Math.acos(clamp(_v.dot(p.forward) / (dist || 1), -1, 1));
    const canLock = dist < LOCK_RANGE && ang < LOCK_CONE && p.readyRails > 0;
    this.lock = clamp(this.lock + (canLock ? dt / LOCK_TIME : -dt * 2.5), 0, 1);

    if (dist < 2400) {
      // Where to point the nose so cannon rounds and target arrive together.
      let tof = dist / GUN_SPEED;
      for (let i = 0; i < 2; i++) {
        this.leadPoint.copy(t.vel).sub(p.vel).multiplyScalar(tof).add(t.pos);
        this.leadPoint.y += 4.9 * tof * tof;
        tof = this.leadPoint.distanceTo(p.pos) / GUN_SPEED;
      }
      // Push it out to the boresight's distance so the two line up without parallax.
      this.leadPoint.sub(p.pos).normalize().multiplyScalar(2500).add(p.pos);
      this.hasLead = true;
    }
  }

  // ---- enemies ------------------------------------------------------------

  private updateEnemies(dt: number): void {
    const p = this.player;
    const w = this.aiWorld;
    const sparring = this.training ? this.training.live : true;
    // Ration enemy missiles: few in the air at once, with a gap between launches.
    this.enemyMissileGap -= dt;
    w.missileBudget = sparring && this.enemyMissileGap <= 0 && this.missiles.aloft('enemy') < (this.wave <= 3 ? 1 : 2);

    // The director hands out a limited number of attack slots, closest bandits first.
    this.directorTimer -= dt;
    if (this.directorTimer <= 0) {
      this.directorTimer = 2.5;
      const slots = this.training ? (this.training.live ? 1 : 0) : Math.min(1 + Math.floor((this.wave - 1) / 2), 3);
      const sorted = this.enemies
        .filter((e) => e.alive)
        .sort((a, b) => a.pos.distanceToSquared(p.pos) - b.pos.distanceToSquared(p.pos));
      sorted.forEach((e, i) => {
        const pilot = this.pilots.get(e);
        if (pilot) pilot.aggressor = i < slots;
      });
    }

    // Iterate over a copy: a collision removes the bandit from the live list.
    for (const e of [...this.enemies]) {
      if (!e.alive) continue;
      const pilot = this.pilots.get(e)!;
      pilot.update(dt, w);
      e.step(dt, pilot.ctl);
      e.tickSystems(dt, false);

      if (pilot.wantGun && e.gunCooldown <= 0 && p.alive) {
        e.gunCooldown = 0.1;
        this.fireGun(e, 0.006 + (1 - pilot.skill) * 0.012, 4);
      }
      if (pilot.wantMissile && p.alive && e.useRail()) {
        this.missiles.launch(e, p, ENEMY_MISSILE);
        this.enemyMissileGap = Math.max(5, 12 - this.wave);
        w.missileBudget = false;
        this.hud.message('MISSILE LAUNCH', HUD_COLORS.RED, 1.8);
      }
      if (pilot.wantFlare) this.dropFlares(e);

      if (e.pos.y <= this.groundAt(e.pos.x, e.pos.z) + 2) {
        this.destroy(e, 'crash');
      } else if (p.alive && e.pos.distanceToSquared(p.pos) < 14 * 14) {
        this.destroy(e, 'collision');
        this.damage(p, 60, 'collision');
      }
    }
  }

  /** Puts a new enemy aircraft in the sky and returns its pilot. */
  spawnEnemy(pos: THREE.Vector3, heading: number, skill: number, speed = 240): AIPilot {
    const e = new Aircraft('enemy', enemyFlight(skill), 2, 10, 3 + Math.floor(skill * 6));
    e.place(pos, heading, speed);
    this.scene.add(e.mesh);
    this.enemies.push(e);
    const pilot = new AIPilot(e, skill);
    this.pilots.set(e, pilot);
    this.rebuildAll();
    this.directorTimer = 0;
    return pilot;
  }

  /**
   * Spawns one aircraft `dist` metres ahead of the player (negative: behind),
   * at about the player's altitude. Used by training for drones and sparring partners.
   */
  spawnAhead(dist: number, opts: SpawnOptions = {}): Aircraft {
    const p = this.player;
    let h = p.heading + (opts.bearing ?? 0) + rand(-1, 1) * (opts.spread ?? 0);
    let x = p.pos.x + Math.sin(h) * dist;
    let z = p.pos.z - Math.cos(h) * dist;
    if (dist > 0 && Math.hypot(x, z) > WORLD_RADIUS * 0.8) {
      // That would be outside the arena: put it toward the middle instead.
      h = Math.atan2(-p.pos.x, p.pos.z);
      x = p.pos.x + Math.sin(h) * dist;
      z = p.pos.z - Math.cos(h) * dist;
    }
    const y = Math.max(this.world.floorAt(x, z) + 700, clamp(p.pos.y, 900, 6000));
    const drone = opts.drone;
    // Drones fly away along the same line; sparring partners come in nose-on.
    const pilot = this.spawnEnemy(_v.set(x, y, z), drone ? h : h + Math.PI, opts.skill ?? 0.3, drone ? 190 : 240);
    if (drone) pilot.drone = drone;
    pilot.ac.label = opts.label ?? '';
    return pilot.ac;
  }

  private spawnWave(): void {
    this.wave++;
    const p = this.player;
    const count = Math.min(1 + this.wave, 8);

    // Bring them in from ahead of the player, well outside gun range but inside the arena.
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < 12; i++) {
      const h = p.heading + rand(-1, 1) * (0.6 + i * 0.25);
      const d = rand(6500, 8500);
      cx = p.pos.x + Math.sin(h) * d;
      cz = p.pos.z - Math.cos(h) * d;
      if (Math.hypot(cx, cz) < WORLD_RADIUS * 0.8) break;
    }
    const r = Math.hypot(cx, cz);
    if (r > WORLD_RADIUS * 0.8) {
      cx *= (WORLD_RADIUS * 0.8) / r;
      cz *= (WORLD_RADIUS * 0.8) / r;
    }

    for (let i = 0; i < count; i++) {
      const skill = clamp(0.2 + this.wave * 0.07 + rand(-0.08, 0.12), 0.1, 0.95);
      const x = cx + rand(-1000, 1000);
      const z = cz + rand(-1000, 1000);
      const y = Math.max(this.world.floorAt(x, z) + 900, clamp(p.pos.y + rand(-600, 1200), 1500, 5000));
      const heading = Math.atan2(p.pos.x - x, -(p.pos.z - z));
      this.spawnEnemy(_v.set(x, y, z), heading, skill);
    }
    this.hud.message(`${count} BANDITS INBOUND`, HUD_COLORS.AMBER, 3.2);
    this.hud.message(`WAVE ${this.wave}`, HUD_COLORS.GREEN, 3.2);
    this.audio.chime();
  }

  private updateWaves(dt: number): void {
    if (!this.player.alive) return;
    if (this.waveTimer > 0) {
      this.waveTimer -= dt;
      if (this.waveTimer <= 0) this.spawnWave();
      return;
    }
    if (this.enemies.length === 0) {
      // Cleared: patch up, restock, and give the player a breather.
      const p = this.player;
      const bonus = 250 * this.wave;
      this.score += bonus;
      p.hp = Math.min(p.cfg.maxHp, p.hp + 40);
      p.flares = 14;
      this.hud.message(`+${bonus}  HULL REPAIRED`, HUD_COLORS.GREEN, 3);
      this.hud.message(`WAVE ${this.wave} CLEARED`, HUD_COLORS.GREEN, 3);
      this.audio.chime(880);
      this.waveTimer = 5;
    }
  }

  // ---- damage -------------------------------------------------------------

  private damage(ac: Aircraft, amount: number, cause: Cause): void {
    if (!ac.alive) return;
    if (ac === this.player) {
      if (this.god) return;
      this.hud.hitFlash = Math.min(1, 0.45 + amount / 50);
      this.shake = Math.max(this.shake, Math.min(2.5, 0.6 + amount / 20));
      this.audio.hit();
      if (this.training && ac.hp - amount <= 0) {
        // Nobody gets shot down at flight school.
        ac.hp = ac.cfg.maxHp;
        ac.lastHitTime = this.time;
        this.hud.message('HULL RESET  ·  THAT WOULD HAVE BEEN A KILL', HUD_COLORS.AMBER, 2.8);
        return;
      }
    }
    ac.hp -= amount;
    ac.lastHitTime = this.time;
    if (ac.hp <= 0) this.destroy(ac, cause);
  }

  private destroy(ac: Aircraft, cause: Cause): void {
    if (!ac.alive) return;
    ac.alive = false;
    ac.hp = 0;
    this.particles.explosion(ac.pos, ac.vel, 1.25);
    this.boom(ac.pos, 1);
    this.wrecks.push({
      ac,
      spin: new THREE.Vector3(rand(-1.2, 1.2), rand(-0.6, 0.6), rand(-4, 4)),
      age: 0,
    });

    if (ac.team === 'enemy') {
      const i = this.enemies.indexOf(ac);
      if (i >= 0) this.enemies.splice(i, 1);
      this.pilots.delete(ac);
      this.rebuildAll();
      if (this.target === ac) {
        this.target = null;
        this.lock = 0;
      }
      if (!this.player.alive) return;
      const text = cause === 'gun' ? 'GUN KILL' : cause === 'missile' ? 'SPLASH ONE' : 'BANDIT DOWN';
      if (this.training) {
        this.training.onKill();
        this.hud.message(text, HUD_COLORS.GREEN, 2.2);
      } else {
        this.kills++;
        const base = 100 + 25 * this.wave;
        const pts = cause === 'gun' ? Math.round(base * 1.5) : cause === 'missile' ? base : Math.round(base * 0.5);
        this.score += pts;
        this.hud.message(`${text}  +${pts}`, HUD_COLORS.GREEN, 2.4);
      }
    } else {
      this.deathCause =
        cause === 'crash'
          ? this.crashText
          : cause === 'bounds'
            ? 'Left the combat area'
            : cause === 'collision'
              ? 'Mid-air collision'
              : cause === 'missile'
                ? 'Shot down by missile'
                : 'Shot down by cannon fire';
      this.deadTimer = 0;
      this.shake = 3;
      this.cockpit = false;
      this.state = 'dead';
    }
  }

  /** Training only: instead of ending the flight, put the trainee back in clear air. */
  private resetTrainee(text: string): void {
    const p = this.player;
    this.particles.explosion(p.pos, p.vel, 0.7);
    this.boom(p.pos, 0.6);
    p.place(this.airStart(_v), this.world.carrier.heading, 235);
    p.hp = p.cfg.maxHp;
    this.camQuat.copy(p.quat);
    this.boundsTimer = -1;
    this.lock = 0;
    for (const m of this.missiles.pool) {
      if (m.alive && m.team === 'enemy') {
        m.alive = false;
        m.mesh.visible = false;
      }
    }
    if (this.training) this.training.awaiting = false;
    this.hud.hitFlash = 0.9;
    this.shake = 1.5;
    this.hud.message(text, HUD_COLORS.AMBER, 3);
  }

  private boom(pos: THREE.Vector3, size: number): void {
    const d = pos.distanceTo(this.camera.position);
    const vol = clamp(1 - d / 7000, 0, 1);
    this.audio.explosion(vol * vol * size);
    if (d < 600) this.shake = Math.max(this.shake, (1 - d / 600) * 2);
  }

  private onMissileEnd = (m: Missile, reason: MissileEnd, victim: Aircraft | null): void => {
    const p = this.player;
    if (m.team === 'enemy' && m.intended === p) this.training?.onEnemyMissile(reason === 'hit' && victim === p);
    if (reason === 'lost') {
      if (m.intended === p && p.alive) this.hud.message('MISSILE EVADED', HUD_COLORS.GREEN, 1.6);
      else if (m.team === 'player') this.hud.message('MISSILE MISSED', HUD_COLORS.AMBER, 1.4);
      return;
    }
    this.particles.explosion(m.pos, _v.set(0, 0, 0), reason === 'hit' ? 0.7 : 0.45);
    this.boom(m.pos, 0.6);
    if (reason === 'hit' && victim) {
      this.damage(victim, m.spec.damage, 'missile');
    } else if (reason === 'expired' && m.target === p && p.alive) {
      this.hud.message('MISSILE EVADED', HUD_COLORS.GREEN, 1.6);
    } else if (reason === 'ground' && m.pos.y < 1) {
      this.particles.splash(m.pos, 0.7);
    }
  };

  private bulletEvents = {
    onHit: (target: Aircraft, point: THREE.Vector3, damage: number, _shooter: Team): void => {
      this.particles.hitSpark(point, target.vel);
      this.damage(target, damage, 'gun');
    },
    onGround: (point: THREE.Vector3, water: boolean): void => {
      this.particles.groundPuff(point, water);
    },
  };

  // ---- world --------------------------------------------------------------

  private updateWorld(dt: number): void {
    const fx = this.particles;
    this.bullets.update(dt, this.all, this.groundAt, this.camera.position, this.bulletEvents);
    this.missiles.update(dt, this.all, this.groundAt, fx, { onEnd: this.onMissileEnd });

    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      f.life -= dt;
      f.vel.multiplyScalar(Math.max(0, 1 - 1.1 * dt));
      f.vel.y -= 16 * dt;
      f.pos.addScaledVector(f.vel, dt);
      fx.flare(f.pos);
      if (f.life <= 0 || f.pos.y <= this.groundAt(f.pos.x, f.pos.z)) {
        f.alive = false;
        this.flares.splice(i, 1);
      }
    }

    // Burning wreckage tumbles to the ground.
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i];
      const ac = w.ac;
      w.age += dt;
      ac.vel.multiplyScalar(Math.max(0, 1 - 0.25 * dt));
      ac.vel.y -= 14 * dt;
      ac.pos.addScaledVector(ac.vel, dt);
      _e.set(w.spin.x * dt, w.spin.y * dt, w.spin.z * dt);
      ac.quat.multiply(_q.setFromEuler(_e)).normalize();
      ac.ab = 0;
      ac.throttle = 0;
      ac.updateVisual(this.time);
      fx.fire(ac.pos, ac.vel);
      if (Math.random() < dt * 40) fx.damageSmoke(ac.pos, true);
      const ground = this.groundAt(ac.pos.x, ac.pos.z);
      if (ac.pos.y <= ground || w.age > 25) {
        if (ac.pos.y <= ground) {
          ac.pos.y = ground;
          fx.explosion(ac.pos, _v.set(0, 12, 0), 1.6);
          if (ground <= 0.01) fx.splash(ac.pos, 1.6);
          this.boom(ac.pos, 1);
        }
        // The player's own wreck stays in the scene until the next sortie replaces it.
        if (ac !== this.player) this.discard(ac);
        else ac.mesh.visible = false;
        this.wrecks.splice(i, 1);
      }
    }

    // Trails and battle damage on everything still flying.
    for (const ac of this.all) {
      if (!ac.alive) continue;
      ac.updateVisual(this.time);
      ac.trailDist += ac.speed * dt;
      if (ac.trailDist > 18) {
        ac.trailDist = 0;
        if (ac.team === 'enemy') {
          for (const ex of ac.model.exhausts) {
            ac.localToWorld(ex, _v);
            fx.contrail(_v.x, _v.y, _v.z, 0.22);
          }
        } else if (Math.abs(ac.g) > 5.5) {
          for (const tip of ac.model.wingtips) {
            ac.localToWorld(tip, _v);
            fx.contrail(_v.x, _v.y, _v.z, 0.3, 1.1, 4);
          }
        }
      }
      const hp = ac.hp / ac.cfg.maxHp;
      if (hp < 0.55) {
        ac.smokeTimer -= dt;
        if (ac.smokeTimer <= 0) {
          ac.smokeTimer = hp < 0.25 ? 0.035 : 0.07;
          fx.damageSmoke(_v.copy(ac.pos).addScaledVector(ac.forward, -7), hp < 0.25);
        }
      }
    }

    fx.update(dt);
    this.world.update(dt, this.time);
  }

  private checkPlayerHazards(dt: number): void {
    const p = this.player;
    if (!p.alive) return;
    const ground = this.groundAt(p.pos.x, p.pos.z);
    if (p.pos.y <= ground + 2.5) {
      if (this.god) {
        p.pos.y = ground + 3;
      } else if (this.training) {
        this.resetTrainee('CRASHED  ·  BACK IN CLEAR AIR');
        return;
      } else {
        this.crashText = this.whatWasHit(p.pos, ground);
        this.destroy(p, 'crash');
        return;
      }
    }
    if (Math.hypot(p.pos.x, p.pos.z) > WORLD_RADIUS) {
      if (this.boundsTimer < 0) this.boundsTimer = OUT_OF_BOUNDS_TIME;
      this.boundsTimer -= dt;
      if (this.boundsTimer <= 0 && !this.god) {
        if (this.training) this.resetTrainee('BACK TO THE RANGE');
        else this.destroy(p, 'bounds');
      }
    } else {
      this.boundsTimer = -1;
    }
  }

  /** Names the thing at this spot for the debrief: terrain, or something standing on it. */
  private whatWasHit(pos: THREE.Vector3, surface: number): string {
    const w = this.world;
    if (surface <= w.terrain.groundAt(pos.x, pos.z) + 0.5) return surface <= 0.01 ? 'Flew into the sea' : 'Flew into the ground';
    if (pos.distanceTo(w.carrier.pos) < 400) return 'Flew into the carrier';
    return w.def.props === 'icebergs' ? 'Flew into an iceberg' : 'Flew into a building';
  }

  // ---- presentation -------------------------------------------------------

  private updateCamera(dt: number): void {
    const cam = this.camera;
    const p = this.player;
    let fov = 60;
    let snap = false;

    if (this.state === 'intro' && this.intro && !this.intro.chase) {
      // The launch sequence has already placed the camera for this shot.
      fov = this.intro.fov;
      snap = true;
    } else if (this.state === 'menu') {
      this.menuAngle += dt * 0.2;
      const a = this.menuAngle;
      _off.set(Math.sin(a) * 46, 8 + Math.sin(a * 0.6) * 6, Math.cos(a) * 46);
      cam.position.copy(p.pos).add(_off);
      cam.up.copy(UP);
      cam.lookAt(p.pos);
      fov = 48;
    } else if (this.state === 'dead') {
      // Hold position and watch the wreck go down.
      _m.lookAt(cam.position, p.pos, UP);
      cam.quaternion.slerp(_q.setFromRotationMatrix(_m), 1 - Math.exp(-4 * dt));
      fov = 50;
    } else if (this.cockpit) {
      this.camQuat.copy(p.quat);
      cam.position.copy(p.pos).addScaledVector(p.up, 1.6).addScaledVector(p.forward, 5.5);
      cam.quaternion.copy(p.quat);
      fov = 68 + p.ab * 8;
    } else {
      // Chase camera whose orientation lags the jet, so manoeuvres read on screen.
      this.camQuat.slerp(p.quat, 1 - Math.exp(-6.5 * dt));
      _off.set(0, 6, 33 + p.ab * 3).applyQuaternion(this.camQuat);
      cam.position.copy(p.pos).add(_off);
      cam.quaternion.copy(this.camQuat);
      fov = 60 + p.ab * 9 + clamp((p.speed - 260) / 240, 0, 1) * 6;
    }

    if (this.shake > 0.001) {
      const s = this.shake * 0.35;
      cam.position.x += (Math.random() * 2 - 1) * s;
      cam.position.y += (Math.random() * 2 - 1) * s;
      cam.position.z += (Math.random() * 2 - 1) * s;
      this.shake = damp(this.shake, 0, 6, dt);
    }
    if (snap) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    } else if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = damp(cam.fov, fov, 4, dt);
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    this.world.sky.position.copy(cam.position);
  }

  private updateHud(dt: number): void {
    const p = this.player;
    const s = this.hudState;
    const ground = this.groundAt(p.pos.x, p.pos.z);
    s.target = this.target;
    s.lock = this.lock;
    s.leadPoint = this.hasLead ? this.leadPoint : null;
    s.agl = p.pos.y - ground;
    s.wave = Math.max(1, this.wave);
    s.score = this.score;
    s.time = this.time;
    s.cockpit = this.cockpit;
    s.outOfBounds = this.boundsTimer;
    s.incoming = this.missiles.inbound(p);
    s.training = !!this.training;
    s.label = this.training ? this.training.label : '';

    let locking = false;
    for (const pilot of this.pilots.values()) if (pilot.lockProgress > 0.35) locking = true;
    s.enemyLocking = locking;

    // Ground proximity: will the current flight path hit something in the next few seconds?
    let pull = false;
    for (const t of [0.6, 1.2, 1.8, 2.4]) {
      _v.copy(p.pos).addScaledVector(p.vel, t);
      if (_v.y - this.groundAt(_v.x, _v.z) < 40) pull = true;
    }
    s.pullUp = pull;

    const lockState = this.lock >= 1 ? 2 : this.lock > 0.05 ? 1 : 0;
    this.audio.update(this.time, p.throttle, p.ab, p.speed, lockState, !!s.incoming, p.alive);
    this.hud.draw(s, dt);
  }
}
