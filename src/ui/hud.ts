import * as THREE from 'three';
import { clamp } from '../core/math.ts';
import type { Aircraft } from '../entities/aircraft.ts';
import type { Missile } from '../weapons/missiles.ts';

const GREEN = '#7dffa0';
const GREEN_DIM = 'rgba(125,255,160,0.45)';
const RED = '#ff5140';
const AMBER = '#ffc247';
const BLUE = '#7fd4ff';
const FONT = '"SF Mono", ui-monospace, Menlo, Consolas, monospace';

const MS_TO_KT = 1.94384;
const M_TO_FT = 3.28084;

/** Everything the HUD needs to know about the current frame. */
export interface HudState {
  camera: THREE.PerspectiveCamera;
  player: Aircraft;
  enemies: readonly Aircraft[];
  missiles: readonly Missile[];
  target: Aircraft | null;
  lock: number; // 0..1
  leadPoint: THREE.Vector3 | null;
  agl: number;
  wave: number;
  score: number;
  time: number;
  enemyLocking: boolean;
  incoming: Missile | null;
  pullUp: boolean;
  outOfBounds: number; // seconds left, or -1
  worldRadius: number;
  cockpit: boolean;
  /** Flight school: show the lesson instead of wave and score. */
  training: boolean;
  label: string;
  /** The carrier, marked on the radar so there is always a way home. */
  home: THREE.Vector3 | null;
}

interface Message {
  text: string;
  color: string;
  ttl: number;
  life: number;
}

interface Proj {
  x: number;
  y: number;
  front: boolean;
  vx: number;
  vy: number;
}

export class Hud {
  w = 0;
  h = 0;
  hitFlash = 0;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private messages: Message[] = [];
  private v = new THREE.Vector3();
  private pa: Proj = { x: 0, y: 0, front: false, vx: 0, vy: 0 };
  private pb: Proj = { x: 0, y: 0, front: false, vx: 0, vy: 0 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  resize(w: number, h: number, dpr: number): void {
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  message(text: string, color = GREEN, ttl = 2.4): void {
    // Newest first; keep the stack short so it never covers the fight.
    this.messages.unshift({ text, color, ttl, life: ttl });
    if (this.messages.length > 3) this.messages.length = 3;
  }

  clearMessages(): void {
    this.messages.length = 0;
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.w, this.h);
  }

  private project(p: THREE.Vector3, cam: THREE.PerspectiveCamera, out: Proj): Proj {
    const v = this.v.copy(p).applyMatrix4(cam.matrixWorldInverse);
    out.vx = v.x;
    out.vy = v.y;
    out.front = v.z < -1;
    v.applyMatrix4(cam.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * this.w;
    out.y = (-v.y * 0.5 + 0.5) * this.h;
    return out;
  }

  private text(s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', bold = false): void {
    const g = this.ctx;
    g.font = `${bold ? '700 ' : ''}${size}px ${FONT}`;
    g.textAlign = align;
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillText(s, x + 1, y + 1);
    g.fillStyle = color;
    g.fillText(s, x, y);
  }

  draw(s: HudState, dt: number): void {
    const g = this.ctx;
    const { w, h } = this;
    g.clearRect(0, 0, w, h);
    g.lineWidth = 1.5;
    g.lineCap = 'round';
    g.textBaseline = 'middle';
    const cam = s.camera;
    const p = s.player;
    const blink = (s.time * 4) % 1 < 0.5;

    // Where the nose is pointing, far ahead: everything aiming-related hangs off this.
    const nose = this.project(this.v.copy(p.pos).addScaledVector(p.forward, 2500), cam, this.pa);
    const bx = nose.x;
    const by = nose.y;

    this.pitchLadder(s, bx, by);

    // Boresight cross.
    g.strokeStyle = GREEN;
    g.beginPath();
    g.arc(bx, by, 3, 0, Math.PI * 2);
    g.moveTo(bx - 22, by);
    g.lineTo(bx - 8, by);
    g.moveTo(bx + 8, by);
    g.lineTo(bx + 22, by);
    g.moveTo(bx, by - 16);
    g.lineTo(bx, by - 8);
    g.stroke();

    this.contacts(s, bx, by, blink);
    this.tapes(s, bx, by);
    this.headingTape(s);
    this.radar(s);
    this.systems(s);
    this.warnings(s, bx, by, blink);
    this.drawMessages(dt);

    // Score line.
    if (s.training) {
      this.text('TRAINING', w - 28, 30, 15, GREEN, 'right', true);
      this.text(s.label, w - 28, 50, 11, GREEN_DIM, 'right');
    } else {
      this.text(`WAVE ${s.wave}`, 28, 30, 15, GREEN, 'left', true);
      let left = 0;
      for (const e of s.enemies) if (e.alive) left++;
      this.text(`BANDITS ${left}`, 28, 50, 12, GREEN_DIM);
      this.text(s.score.toLocaleString('en-US'), w - 28, 30, 20, GREEN, 'right', true);
      this.text('SCORE', w - 28, 50, 11, GREEN_DIM, 'right');
    }

    // Red flash when the airframe takes a hit.
    if (this.hitFlash > 0) {
      const a = clamp(this.hitFlash, 0, 1) * 0.5;
      const grd = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.7);
      grd.addColorStop(0, 'rgba(255,40,20,0)');
      grd.addColorStop(1, `rgba(255,40,20,${a})`);
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
      this.hitFlash -= dt * 1.8;
    }
  }

  private pitchLadder(s: HudState, bx: number, by: number): void {
    const g = this.ctx;
    const cam = s.camera;
    const heading = s.player.heading;
    const R = Math.min(this.w, this.h) * 0.3;
    g.save();
    g.beginPath();
    g.arc(bx, by, R, 0, Math.PI * 2);
    g.clip();
    g.strokeStyle = GREEN_DIM;
    g.lineWidth = 1.2;
    for (let deg = -80; deg <= 80; deg += 10) {
      const e = (deg * Math.PI) / 180;
      const half = (deg === 0 ? 0.2 : 0.075) / Math.max(0.35, Math.cos(e));
      const ce = Math.cos(e);
      const se = Math.sin(e);
      const dir = (hd: number): THREE.Vector3 =>
        this.v.set(Math.sin(hd) * ce, se, -Math.cos(hd) * ce).multiplyScalar(4000).add(cam.position);
      const a = this.project(dir(heading - half), cam, this.pa);
      const ax = a.x;
      const ay = a.y;
      const af = a.front;
      const b = this.project(dir(heading + half), cam, this.pb);
      if (!af || !b.front) continue;
      const mx = (ax + b.x) / 2;
      const my = (ay + b.y) / 2;
      if (Math.hypot(mx - bx, my - by) > R + 60) continue;
      const gap = deg === 0 ? 0.12 : 0.3;
      if (deg < 0) g.setLineDash([6, 5]);
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(ax + (mx - ax) * (1 - gap), ay + (my - ay) * (1 - gap));
      g.moveTo(b.x, b.y);
      g.lineTo(b.x + (mx - b.x) * (1 - gap), b.y + (my - b.y) * (1 - gap));
      g.stroke();
      g.setLineDash([]);
      if (deg !== 0) {
        g.font = `10px ${FONT}`;
        g.fillStyle = GREEN_DIM;
        g.textAlign = 'center';
        g.fillText(String(Math.abs(deg)), b.x + (b.x - mx) * 0.22, b.y + (b.y - my) * 0.22);
      }
    }
    g.restore();
    g.lineWidth = 1.5;
  }

  private contacts(s: HudState, bx: number, by: number, blink: boolean): void {
    const g = this.ctx;
    const cam = s.camera;
    const p = s.player;
    const { w, h } = this;
    const edge = Math.min(w, h) * 0.4;

    for (const e of s.enemies) {
      if (!e.alive) continue;
      const pr = this.project(e.pos, cam, this.pa);
      const dist = e.pos.distanceTo(p.pos);
      const isTarget = e === s.target;
      const onScreen = pr.front && pr.x > 20 && pr.x < w - 20 && pr.y > 20 && pr.y < h - 20;
      const locked = isTarget && s.lock >= 1;
      const color = locked ? RED : isTarget ? AMBER : GREEN;

      if (onScreen) {
        const half = isTarget ? clamp(9000 / dist, 16, 44) : 9;
        g.strokeStyle = color;
        g.lineWidth = isTarget ? 1.8 : 1.2;
        if (locked) {
          g.beginPath();
          g.moveTo(pr.x, pr.y - half * 1.25);
          g.lineTo(pr.x + half * 1.25, pr.y);
          g.lineTo(pr.x, pr.y + half * 1.25);
          g.lineTo(pr.x - half * 1.25, pr.y);
          g.closePath();
          g.stroke();
        } else {
          g.strokeRect(pr.x - half, pr.y - half, half * 2, half * 2);
        }
        if (isTarget) {
          // Lock ring closes around the target as the seeker settles.
          if (s.lock > 0 && s.lock < 1) {
            g.beginPath();
            g.arc(pr.x, pr.y, half * 1.9, -Math.PI / 2, -Math.PI / 2 + s.lock * Math.PI * 2);
            g.stroke();
          }
          this.text(`${(dist / 1000).toFixed(1)} KM`, pr.x + half + 8, pr.y - 6, 12, color, 'left', true);
          this.text(locked ? 'LOCK' : e.label || 'BANDIT', pr.x + half + 8, pr.y + 9, 10, color);
          const hp = clamp(e.hp / e.cfg.maxHp, 0, 1);
          g.fillStyle = 'rgba(0,0,0,0.5)';
          g.fillRect(pr.x - half, pr.y + half + 6, half * 2, 3);
          g.fillStyle = color;
          g.fillRect(pr.x - half, pr.y + half + 6, half * 2 * hp, 3);
        } else {
          this.text((dist / 1000).toFixed(1), pr.x + half + 5, pr.y, 10, GREEN_DIM);
        }
        g.lineWidth = 1.5;
      } else if (isTarget) {
        // Off-screen target: arrow on a ring around the centre showing which way to turn.
        let dx = pr.vx;
        let dy = pr.vy;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const ax = w / 2 + dx * edge;
        const ay = h / 2 - dy * edge;
        const ang = Math.atan2(-dy, dx);
        g.save();
        g.translate(ax, ay);
        g.rotate(ang);
        g.fillStyle = color;
        g.beginPath();
        g.moveTo(16, 0);
        g.lineTo(-8, -9);
        g.lineTo(-3, 0);
        g.lineTo(-8, 9);
        g.closePath();
        g.fill();
        g.restore();
        this.text(`${(dist / 1000).toFixed(1)}`, ax - dx * 26, ay + dy * 26, 11, color, 'center');
      }
    }

    // Lead-computing gunsight: put the boresight on the pipper and fire.
    if (s.leadPoint) {
      const lp = this.project(s.leadPoint, cam, this.pb);
      if (lp.front) {
        const close = Math.hypot(lp.x - bx, lp.y - by) < 14;
        g.strokeStyle = close ? RED : GREEN;
        g.beginPath();
        g.arc(lp.x, lp.y, 13, 0, Math.PI * 2);
        g.moveTo(lp.x + 1.5, lp.y);
        g.arc(lp.x, lp.y, 1.5, 0, Math.PI * 2);
        g.stroke();
        if (close && blink) this.text('SHOOT', lp.x, lp.y - 24, 11, RED, 'center', true);
      }
    }

    // Hostile missiles get a small marker so you can see what you are running from.
    for (const m of s.missiles) {
      if (!m.alive || m.team !== 'enemy') continue;
      const pr = this.project(m.pos, cam, this.pa);
      if (!pr.front || pr.x < 0 || pr.x > w || pr.y < 0 || pr.y > h) continue;
      g.strokeStyle = RED;
      g.beginPath();
      g.moveTo(pr.x, pr.y - 7);
      g.lineTo(pr.x + 6, pr.y + 5);
      g.lineTo(pr.x - 6, pr.y + 5);
      g.closePath();
      g.stroke();
    }
  }

  private tapes(s: HudState, bx: number, by: number): void {
    const g = this.ctx;
    const p = s.player;
    const cx = this.w / 2;
    const cy = this.h / 2;
    const off = Math.min(300, this.w * 0.26);
    // Drift a little with the boresight so the symbology feels attached to the jet.
    const x0 = cx - off + (bx - cx) * 0.25;
    const x1 = cx + off + (bx - cx) * 0.25;
    const y = cy + (by - cy) * 0.25;

    const kts = Math.round(p.speed * MS_TO_KT);
    g.strokeStyle = GREEN;
    g.strokeRect(x0 - 74, y - 15, 74, 30);
    this.text(String(kts), x0 - 8, y + 1, 19, GREEN, 'right', true);
    this.text('KTS', x0 - 74, y - 26, 10, GREEN_DIM);
    this.text(`M ${(p.speed / 340).toFixed(2)}`, x0 - 74, y + 28, 11, GREEN_DIM);
    this.text(`G ${p.g.toFixed(1)}`, x0 - 74, y + 44, 11, Math.abs(p.g) > 8 ? AMBER : GREEN_DIM);

    const ft = Math.round((p.pos.y * M_TO_FT) / 10) * 10;
    g.strokeRect(x1, y - 15, 84, 30);
    this.text(ft.toLocaleString('en-US'), x1 + 76, y + 1, 19, GREEN, 'right', true);
    this.text('ALT FT', x1 + 84, y - 26, 10, GREEN_DIM, 'right');
    if (s.agl < 800) {
      const low = s.agl < 200;
      this.text(`R ${Math.round((s.agl * M_TO_FT) / 10) * 10}`, x1 + 84, y + 28, 11, low ? RED : AMBER, 'right', low);
    }

    // Throttle strip beside the speed box.
    const th = 64;
    const tx = x0 - 92;
    g.strokeStyle = GREEN_DIM;
    g.strokeRect(tx, y - th / 2, 7, th);
    const lvl = p.braking ? 0 : clamp(p.throttle * 0.72 + p.ab * 0.28, 0, 1);
    g.fillStyle = p.ab > 0.5 ? AMBER : GREEN;
    g.fillRect(tx + 1.5, y + th / 2 - lvl * th, 4, lvl * th);
    if (p.ab > 0.5) this.text('AB', tx + 3.5, y - th / 2 - 10, 10, AMBER, 'center', true);
    if (p.braking) this.text('BRK', tx + 3.5, y + th / 2 + 11, 10, AMBER, 'center', true);
  }

  private headingTape(s: HudState): void {
    const g = this.ctx;
    const cx = this.w / 2;
    const y = 44;
    const hdg = ((s.player.heading * 180) / Math.PI + 360) % 360;
    const pxPerDeg = 5;
    const span = 34;
    g.save();
    g.beginPath();
    g.rect(cx - span * pxPerDeg, 0, span * 2 * pxPerDeg, 80);
    g.clip();
    g.strokeStyle = GREEN_DIM;
    g.beginPath();
    const start = Math.floor((hdg - span) / 5) * 5;
    const names: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    for (let d = start; d <= hdg + span; d += 5) {
      const x = cx + (d - hdg) * pxPerDeg;
      const dd = ((d % 360) + 360) % 360;
      const major = dd % 30 === 0;
      g.moveTo(x, y);
      g.lineTo(x, y - (major ? 10 : 5));
      if (major) {
        const label = names[dd] ?? String(dd / 10).padStart(2, '0');
        this.text(label, x, y - 20, 11, names[dd] ? GREEN : GREEN_DIM, 'center', !!names[dd]);
      }
    }
    g.stroke();
    g.restore();
    g.fillStyle = GREEN;
    g.beginPath();
    g.moveTo(cx, y + 3);
    g.lineTo(cx - 6, y + 12);
    g.lineTo(cx + 6, y + 12);
    g.closePath();
    g.fill();
    this.text(String(Math.round(hdg) % 360).padStart(3, '0'), cx, y + 24, 12, GREEN, 'center', true);
  }

  private radar(s: HudState): void {
    const g = this.ctx;
    const p = s.player;
    const R = 78;
    const cx = 28 + R;
    const cy = this.h - 30 - R;
    const range = 9000;
    const k = R / range;
    const hd = p.heading;
    const ch = Math.cos(hd);
    const sh = Math.sin(hd);

    g.fillStyle = 'rgba(4,16,10,0.5)';
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = GREEN_DIM;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.moveTo(cx + R / 2, cy);
    g.arc(cx, cy, R / 2, 0, Math.PI * 2);
    g.moveTo(cx, cy - R);
    g.lineTo(cx, cy + R);
    g.moveTo(cx - R, cy);
    g.lineTo(cx + R, cy);
    g.stroke();

    // Edge of the combat area, when it is close enough to matter.
    g.save();
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.clip();
    const ox = -p.pos.x;
    const oz = -p.pos.z;
    const wx = (ox * ch + oz * sh) * k;
    const wy = (ox * sh - oz * ch) * k;
    g.strokeStyle = 'rgba(255,194,71,0.5)';
    g.setLineDash([4, 4]);
    g.beginPath();
    g.arc(cx + wx, cy - wy, s.worldRadius * k, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.restore();

    const plot = (pos: THREE.Vector3): { x: number; y: number; clipped: boolean } => {
      const rx = pos.x - p.pos.x;
      const rz = pos.z - p.pos.z;
      let x = (rx * ch + rz * sh) * k;
      let y = (rx * sh - rz * ch) * k;
      const d = Math.hypot(x, y);
      const clipped = d > R - 4;
      if (clipped) {
        x *= (R - 4) / d;
        y *= (R - 4) / d;
      }
      return { x: cx + x, y: cy - y, clipped };
    };

    if (s.home) {
      const q = plot(s.home);
      g.strokeStyle = BLUE;
      g.strokeRect(q.x - 3.5, q.y - 3.5, 7, 7);
    }
    for (const e of s.enemies) {
      if (!e.alive) continue;
      const q = plot(e.pos);
      const isT = e === s.target;
      g.fillStyle = q.clipped ? 'rgba(255,81,64,0.55)' : RED;
      g.beginPath();
      g.arc(q.x, q.y, isT ? 3.6 : 2.8, 0, Math.PI * 2);
      g.fill();
      if (isT) {
        g.strokeStyle = AMBER;
        g.beginPath();
        g.arc(q.x, q.y, 7, 0, Math.PI * 2);
        g.stroke();
      }
    }
    for (const m of s.missiles) {
      if (!m.alive) continue;
      const q = plot(m.pos);
      if (q.clipped) continue;
      g.fillStyle = m.team === 'enemy' ? '#ffffff' : GREEN;
      g.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
    }

    g.fillStyle = GREEN;
    g.beginPath();
    g.moveTo(cx, cy - 7);
    g.lineTo(cx + 5, cy + 5);
    g.lineTo(cx, cy + 2);
    g.lineTo(cx - 5, cy + 5);
    g.closePath();
    g.fill();
    this.text(`${range / 1000} KM`, cx + R - 4, cy - R + 4, 9, GREEN_DIM, 'right');
    g.lineWidth = 1.5;

    // Hull integrity beside the scope.
    const hp = clamp(p.hp / p.cfg.maxHp, 0, 1);
    const hx = cx + R + 22;
    const hy = this.h - 44;
    const hc = hp > 0.6 ? GREEN : hp > 0.3 ? AMBER : RED;
    this.text('HULL', hx, hy - 16, 10, GREEN_DIM);
    g.strokeStyle = hc;
    g.strokeRect(hx, hy - 6, 130, 12);
    g.fillStyle = hc;
    g.fillRect(hx + 2, hy - 4, 126 * hp, 8);
    this.text(`${Math.round(hp * 100)}%`, hx + 138, hy + 1, 12, hc, 'left', true);
  }

  private systems(s: HudState): void {
    const g = this.ctx;
    const p = s.player;
    const x = this.w - 28;
    let y = this.h - 96;

    // Missile rails: filled = ready, outline fills as it reloads.
    this.text('AAM', x - 150, y, 11, GREEN_DIM);
    for (let i = 0; i < p.rails.length; i++) {
      const rx = x - 104 + i * 27;
      const ready = p.rails[i] <= 0;
      g.strokeStyle = ready ? GREEN : GREEN_DIM;
      g.strokeRect(rx, y - 7, 20, 14);
      g.fillStyle = ready ? GREEN : GREEN_DIM;
      const fill = ready ? 1 : 1 - p.rails[i] / p.railReload;
      g.fillRect(rx + 2, y - 5, 16 * fill, 10);
    }

    y += 26;
    const jam = p.gunJammed;
    this.text('GUN', x - 150, y, 11, GREEN_DIM);
    g.strokeStyle = jam ? RED : GREEN_DIM;
    g.strokeRect(x - 104, y - 6, 104, 12);
    g.fillStyle = jam ? RED : p.gunHeat > 0.7 ? AMBER : GREEN;
    g.fillRect(x - 102, y - 4, 100 * clamp(p.gunHeat, 0, 1), 8);
    if (jam) this.text('OVERHEAT', x - 52, y - 17, 10, RED, 'center', true);

    y += 26;
    this.text('FLR', x - 150, y, 11, GREEN_DIM);
    this.text(String(p.flares), x, y, 14, p.flares > 3 ? GREEN : AMBER, 'right', true);
  }

  private warnings(s: HudState, bx: number, by: number, blink: boolean): void {
    const g = this.ctx;
    const p = s.player;
    const cx = this.w / 2;
    let y = this.h * 0.5 + Math.min(this.h * 0.26, 210);

    if (s.incoming) {
      if (blink) this.text('MISSILE', cx, y, 22, RED, 'center', true);
      const d = s.incoming.pos.distanceTo(p.pos);
      this.text(`${(d / 1000).toFixed(1)} KM  BREAK / FLARES [C]`, cx, y + 22, 11, RED, 'center');
      // Bearing arrow around the boresight pointing at the missile.
      const pr = this.project(s.incoming.pos, s.camera, this.pa);
      let dx = pr.vx;
      let dy = pr.vy;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const r = 92;
      g.save();
      g.translate(cx + dx * r, this.h / 2 - dy * r);
      g.rotate(Math.atan2(-dy, dx));
      g.fillStyle = RED;
      g.beginPath();
      g.moveTo(14, 0);
      g.lineTo(-6, -8);
      g.lineTo(-6, 8);
      g.closePath();
      g.fill();
      g.restore();
      y += 48;
    } else if (s.enemyLocking) {
      this.text('LOCK WARNING', cx, y, 14, AMBER, 'center', true);
      y += 26;
    }

    if (s.pullUp) {
      if (blink) this.text('PULL UP', bx, by + 64, 24, RED, 'center', true);
    } else if (p.speed < p.cfg.stallSpeed + 22) {
      if (blink) this.text('STALL', bx, by + 64, 20, AMBER, 'center', true);
    }

    if (s.outOfBounds >= 0) {
      this.text('LEAVING COMBAT AREA', cx, 108, 17, AMBER, 'center', true);
      this.text(`TURN BACK  ${Math.ceil(s.outOfBounds)}`, cx, 130, 13, AMBER, 'center');
    }
  }

  private drawMessages(dt: number): void {
    const cx = this.w / 2;
    let y = this.h * 0.24;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      this.messages[i].ttl -= dt;
      if (this.messages[i].ttl <= 0) this.messages.splice(i, 1);
    }
    const g = this.ctx;
    for (let i = 0; i < this.messages.length; i++) {
      const m = this.messages[i];
      const a = clamp(m.ttl / 0.5, 0, 1) * clamp((m.life - m.ttl) / 0.12, 0, 1);
      g.globalAlpha = a * (i === 0 ? 1 : 0.6);
      this.text(m.text, cx, y, i === 0 ? 24 : 15, m.color, 'center', true);
      g.globalAlpha = 1;
      y += i === 0 ? 30 : 22;
    }
  }
}

export const HUD_COLORS = { GREEN, RED, AMBER };
