import type { PlayerCommands } from '../core/input.ts';
import { clamp } from '../core/math.ts';
import type { Aircraft } from '../entities/aircraft.ts';
import type { Game } from '../game.ts';
import { HUD_COLORS } from '../ui/hud.ts';

const KT = 1.94384;
const DEG = Math.PI / 180;

interface Lesson {
  title: string;
  /** Instruction shown in the coach panel. May contain <kbd> tags. */
  html: string;
  enter?(t: Training): void;
  /** Called every frame. Returns progress from 0 to 1; reaching 1 completes the lesson. */
  check(t: Training, dt: number, cmd: PlayerCommands): number;
}

/** Signed difference between two headings, wrapped to [-pi, pi]. */
const turnBetween = (a: number, b: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

const LESSONS: Lesson[] = [
  {
    title: 'Pitch up',
    html: 'Hold <kbd>S</kbd> (or <kbd>↓</kbd>) to pull the nose up, like pulling back on a stick. Climb until the nose passes the 20 line on the ladder.',
    check: (t) => t.pitchDeg / 20,
  },
  {
    title: 'Level off',
    html: 'Hold <kbd>W</kbd> (or <kbd>↑</kbd>) to push the nose back down. Put the centre cross on the horizon line and keep it there for two seconds.',
    check: (t, dt) => {
      t.a = Math.abs(t.pitchDeg) < 5 ? t.a + dt : 0;
      return t.a / 2;
    },
  },
  {
    title: 'Roll',
    html: 'Hold <kbd>D</kbd> to roll right until the wings are steeper than 60 degrees, then <kbd>A</kbd> to roll the same amount left.',
    check: (t) => {
      if (t.bankDeg > 60) t.a = 1;
      if (t.bankDeg < -60) t.b = 1;
      return (t.a + t.b) / 2;
    },
  },
  {
    title: 'Turn',
    html: 'A jet turns by banking, not steering. Roll onto one wing with <kbd>A</kbd> or <kbd>D</kbd>, then hold <kbd>S</kbd> to pull the nose around. Turn through 90 degrees.',
    enter: (t) => {
      t.a = t.player.heading;
    },
    check: (t) => Math.abs(turnBetween(t.a, t.player.heading)) / (90 * DEG),
  },
  {
    title: 'Afterburner',
    html: 'Hold <kbd>Shift</kbd> for full power. Hard turns bleed speed, and the burner wins it back. Accelerate past 600 knots.',
    enter: (t) => {
      t.a = Math.min(t.knots, 540);
    },
    check: (t, _dt, cmd) => Math.min((t.knots - t.a) / (600 - t.a), cmd.boost ? 1 : 0.95),
  },
  {
    title: 'Air brake',
    html: 'Hold <kbd>X</kbd> to open the air brake. You turn tightest near 390 knots, so slowing down helps in a fight. Slow below 350 knots.',
    enter: (t) => {
      t.a = Math.max(t.knots, 400);
    },
    check: (t, _dt, cmd) => Math.min((t.a - t.knots) / (t.a - 350), cmd.brake ? 1 : 0.95),
  },
  {
    title: 'Rudder',
    html: '<kbd>Q</kbd> and <kbd>E</kbd> swing the nose left and right without banking. It is weak on purpose: use it to fine-tune your aim. Hold each one for a moment.',
    check: (t, dt, cmd) => {
      if (cmd.yaw < 0) t.a += dt;
      if (cmd.yaw > 0) t.b += dt;
      return (Math.min(t.a, 0.8) + Math.min(t.b, 0.8)) / 1.6;
    },
  },
  {
    title: 'Lock on',
    html: 'A target drone is off to your right, boxed on your display. Turn toward it and keep it near the centre of the screen until the ring closes and the box becomes a red diamond. <kbd>T</kbd> switches targets.',
    enter: (t) => t.needDrone('steady', 3200, 0.75),
    check: (t) => {
      t.keepDrone('steady', 3200, 8000);
      return t.game.lock;
    },
  },
  {
    title: 'Missile',
    html: 'Hold the lock and press <kbd>F</kbd> to fire. Missiles guide themselves, and the rails reload on their own. Shoot the drone down.',
    enter: (t) => t.needDrone('steady', 3200),
    check: (t) => {
      t.keepDrone('steady', 3200, 8000);
      return t.kills > 0 ? 1 : t.game.lock * 0.5;
    },
  },
  {
    title: 'Cannon',
    html: 'Guns only this time. Close inside 2 km and a small circle appears ahead of the drone: put the centre cross on that circle and hold <kbd>Space</kbd>. Fire in bursts, the gun overheats.',
    enter: (t) => {
      t.allowMissile = false;
      t.clearDrones();
      t.needDrone('weave', 1500);
    },
    check: (t) => {
      const d = t.keepDrone('weave', 1500, 6000);
      return t.kills > 0 ? 1 : d ? (1 - d.hp / d.cfg.maxHp) * 0.9 : 0;
    },
  },
  {
    title: 'Missile defence',
    html: 'A missile is coming from behind. When the red <b>MISSILE</b> warning shows, press <kbd>C</kbd> two or three times for flares, then roll and pull hard to turn across its path. Beat two missiles.',
    enter: (t) => {
      t.clearDrones();
      t.a = 3.5;
    },
    check: (t, dt) => {
      if (!t.awaiting) {
        t.a -= dt;
        if (t.a <= 0) {
          t.launchAtPlayer();
          t.a = 5;
        }
      }
      return t.evaded / 2;
    },
  },
];

/**
 * Flight school: a run of short lessons, each finished by actually doing the
 * thing, followed by open practice against drones. Nothing here can end the
 * flight; the game resets the hull or the jet instead.
 */
export class Training {
  readonly game: Game;
  /** Scratch values each lesson may use however it likes; cleared when a lesson starts. */
  a = 0;
  b = 0;
  kills = 0;
  evaded = 0;
  /** True while a practice missile is in the air and has not been beaten or taken. */
  awaiting = false;
  allowMissile = true;
  /** Free practice only: opponents attack. */
  live = false;

  private idx = -1;
  private doneTimer = 0;
  private respawn = 0;
  private panel: HTMLElement;
  private stepEl: HTMLElement;
  private titleEl: HTMLElement;
  private bodyEl: HTMLElement;
  private barEl: HTMLElement;
  private footEl: HTMLElement;

  constructor(game: Game) {
    this.game = game;
    const el = (id: string): HTMLElement => document.getElementById(id)!;
    this.panel = el('coach');
    this.stepEl = el('coach-step');
    this.titleEl = el('coach-title');
    this.bodyEl = el('coach-body');
    this.barEl = el('coach-bar');
    this.footEl = el('coach-foot');
  }

  get player(): Aircraft {
    return this.game.player;
  }

  get knots(): number {
    return this.player.speed * KT;
  }

  /** Nose angle above the horizon, in degrees. */
  get pitchDeg(): number {
    return Math.asin(clamp(this.player.forward.y, -1, 1)) / DEG;
  }

  /** Bank angle in degrees, positive to the right. */
  get bankDeg(): number {
    const p = this.player;
    return Math.atan2(-p.right.y, p.up.y) / DEG;
  }

  get free(): boolean {
    return this.idx >= LESSONS.length;
  }

  /** Short status for the HUD's top-left corner. */
  get label(): string {
    if (this.free) return this.live ? 'FREE PRACTICE  ·  LIVE' : 'FREE PRACTICE';
    return `LESSON ${Math.max(1, this.idx + 1)} / ${LESSONS.length}`;
  }

  start(): void {
    this.panel.classList.remove('hidden');
    this.go(0);
  }

  stop(): void {
    this.panel.classList.add('hidden');
  }

  private go(i: number): void {
    this.idx = i;
    this.a = this.b = 0;
    this.kills = 0;
    this.evaded = 0;
    this.awaiting = false;
    this.allowMissile = true;
    this.doneTimer = 0;
    this.panel.classList.remove('done');
    if (this.free) {
      this.live = false;
      this.stepEl.textContent = 'FREE PRACTICE';
      this.titleEl.textContent = 'Your sky';
      this.footEl.innerHTML = '<kbd>G</kbd> live opponents &nbsp; <kbd>Esc</kbd> then <kbd>Q</kbd> main menu';
      this.barEl.style.width = '100%';
      this.game.removeEnemies();
      this.respawn = 0.5;
      this.renderFree();
      return;
    }
    const lesson = LESSONS[i];
    this.stepEl.textContent = `LESSON ${i + 1} / ${LESSONS.length}`;
    this.titleEl.textContent = lesson.title;
    this.bodyEl.innerHTML = lesson.html;
    this.footEl.innerHTML = '<kbd>N</kbd> skip lesson &nbsp; <kbd>Esc</kbd> pause';
    this.barEl.style.width = '0%';
    lesson.enter?.(this);
  }

  private renderFree(): void {
    this.bodyEl.innerHTML = this.live
      ? 'Two bandits are hunting you with cannon and missiles. You cannot be shot down here: the hull resets instead. Press <kbd>G</kbd> to go back to passive drones.'
      : 'Lessons complete. Drones keep coming: practise locks, missile shots and gun runs for as long as you like. Press <kbd>G</kbd> to make them fight back.';
  }

  update(dt: number, cmd: PlayerCommands): void {
    const g = this.game;
    const p = this.player;
    // The range never runs dry.
    if (p.flares < 4) p.flares = 14;

    if (this.free) {
      if (cmd.live) {
        this.live = !this.live;
        g.removeEnemies();
        this.respawn = 1.2;
        this.renderFree();
        g.hud.message(this.live ? 'LIVE OPPONENTS' : 'PASSIVE DRONES', HUD_COLORS.AMBER, 2);
      }
      if (g.enemies.length < 2) {
        this.respawn -= dt;
        if (this.respawn <= 0) {
          this.respawn = 3;
          if (this.live) g.spawnAhead(5200 + Math.random() * 1500, { skill: 0.3, spread: 1.2 });
          else g.spawnAhead(3200 + Math.random() * 2500, { drone: 'weave', label: 'DRONE', spread: 0.9 });
        }
      }
      return;
    }

    if (this.doneTimer > 0) {
      this.doneTimer -= dt;
      if (this.doneTimer <= 0) this.go(this.idx + 1);
      return;
    }
    if (cmd.skip) {
      this.go(this.idx + 1);
      return;
    }
    const progress = clamp(LESSONS[this.idx].check(this, dt, cmd), 0, 1);
    this.barEl.style.width = `${Math.round(progress * 100)}%`;
    if (progress >= 1) {
      this.doneTimer = 1.6;
      this.panel.classList.add('done');
      this.stepEl.textContent = `LESSON ${this.idx + 1} / ${LESSONS.length}  ·  DONE`;
      g.hud.message(this.idx === LESSONS.length - 1 ? 'TRAINING COMPLETE' : 'WELL DONE', HUD_COLORS.GREEN, 1.6);
      g.audio.chime(880);
    }
  }

  // ---- helpers the lessons use ----------------------------------------------

  clearDrones(): void {
    this.game.removeEnemies();
  }

  needDrone(kind: 'steady' | 'weave', dist: number, bearing = 0): void {
    if (this.game.enemies.length === 0) this.game.spawnAhead(dist, { drone: kind, label: 'DRONE', bearing });
  }

  /** Makes sure one drone is alive and within reach, replacing it if it is gone or has wandered off. */
  keepDrone(kind: 'steady' | 'weave', dist: number, maxRange: number): Aircraft | null {
    const g = this.game;
    const d = g.enemies[0];
    if (!d) {
      if (this.kills === 0) g.spawnAhead(dist, { drone: kind, label: 'DRONE' });
      return null;
    }
    if (d.pos.distanceTo(this.player.pos) > maxRange) {
      g.removeEnemies();
      g.spawnAhead(dist, { drone: kind, label: 'DRONE' });
      g.hud.message('DRONE REPOSITIONED AHEAD', HUD_COLORS.AMBER, 1.8);
      return null;
    }
    return d;
  }

  /** Puts a drone behind the player and has it fire one practice missile. */
  launchAtPlayer(): void {
    const g = this.game;
    g.removeEnemies();
    const shooter = g.spawnAhead(-2700, { drone: 'steady', label: 'AGGRESSOR' });
    g.fireEnemyMissile(shooter);
    this.awaiting = true;
  }

  // ---- events from the game ---------------------------------------------------

  onKill(): void {
    this.kills++;
  }

  /** A missile fired at the player was beaten (decoyed, out-turned, outrun) or hit home. */
  onEnemyMissile(hit: boolean): void {
    if (!this.awaiting) return;
    this.awaiting = false;
    if (hit) {
      this.game.hud.message('HIT  ·  FLARES EARLIER, TURN HARDER', HUD_COLORS.AMBER, 2.6);
    } else {
      this.evaded++;
    }
  }
}
