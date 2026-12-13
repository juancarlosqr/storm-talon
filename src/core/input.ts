import { clamp } from './math.ts';

/** One frame of player intent, already merged across keyboard, mouse and gamepad. */
export interface PlayerCommands {
  pitch: number; // +1 = nose up
  roll: number; // +1 = roll right
  yaw: number; // +1 = nose right
  boost: boolean;
  brake: boolean;
  gun: boolean;
  missile: boolean; // edge
  flare: boolean; // edge
  nextTarget: boolean; // edge
  toggleView: boolean; // edge
  pause: boolean; // edge
  mute: boolean; // edge
  confirm: boolean; // edge
  // Menu and mode keys, all edges.
  quit: boolean;
  train: boolean;
  menuLeft: boolean;
  menuRight: boolean;
  /** Number key pressed this frame (1 to 9), or 0. */
  digit: number;
  skip: boolean;
  live: boolean;
}

const GAME_KEYS = new Set([
  'Space',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ShiftLeft',
  'ShiftRight',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyQ',
  'KeyE',
  'KeyF',
  'KeyC',
  'KeyT',
  'KeyV',
  'KeyX',
  'KeyB',
]);

export class Input {
  invertPitch = false;
  /** Set while flying. In the menus, Tab and Space are left alone so the buttons work from the keyboard. */
  flying = false;
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private mouseGun = false;
  private mouseMissile = false;
  private padPrev: boolean[] = [];
  private cmd: PlayerCommands = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    boost: false,
    brake: false,
    gun: false,
    missile: false,
    flare: false,
    nextTarget: false,
    toggleView: false,
    pause: false,
    mute: false,
    confirm: false,
    quit: false,
    train: false,
    menuLeft: false,
    menuRight: false,
    digit: 0,
    skip: false,
    live: false,
  };

  constructor(surface: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      // Leave browser shortcuts (reload, close tab, devtools) alone.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (GAME_KEYS.has(e.code) && (this.flying || e.code.startsWith('Arrow'))) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseGun = false;
    });
    surface.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.mouseGun = true;
      if (e.button === 2) this.mouseMissile = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseGun = false;
    });
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private down(...codes: string[]): boolean {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  private hit(...codes: string[]): boolean {
    for (const c of codes) if (this.pressed.has(c)) return true;
    return false;
  }

  /** Read this frame's commands. Call once per frame, then `endFrame()`. */
  read(): PlayerCommands {
    const c = this.cmd;
    const axis = (neg: boolean, pos: boolean): number => (pos ? 1 : 0) - (neg ? 1 : 0);

    // Stick-back (S / down arrow) pulls the nose up, like a real aircraft.
    let pitch = axis(this.down('KeyW', 'ArrowUp'), this.down('KeyS', 'ArrowDown'));
    if (this.invertPitch) pitch = -pitch;
    c.pitch = pitch;
    c.roll = axis(this.down('KeyA', 'ArrowLeft'), this.down('KeyD', 'ArrowRight'));
    c.yaw = axis(this.down('KeyQ'), this.down('KeyE'));
    c.boost = this.down('ShiftLeft', 'ShiftRight');
    c.brake = this.down('KeyX', 'KeyB');
    c.gun = this.down('Space') || this.mouseGun;
    c.missile = this.hit('KeyF') || this.mouseMissile;
    c.flare = this.hit('KeyC');
    c.nextTarget = this.hit('KeyT', 'Tab');
    c.toggleView = this.hit('KeyV');
    c.pause = this.hit('KeyP', 'Escape');
    c.mute = this.hit('KeyM');
    c.confirm = this.hit('Enter', 'NumpadEnter');
    c.quit = this.hit('KeyQ');
    c.train = this.hit('KeyT');
    c.menuLeft = this.hit('ArrowLeft', 'KeyA');
    c.menuRight = this.hit('ArrowRight', 'KeyD');
    c.skip = this.hit('KeyN');
    c.live = this.hit('KeyG');
    c.digit = 0;
    for (let d = 1; d <= 9; d++) if (this.hit(`Digit${d}`, `Numpad${d}`)) c.digit = d;
    if (this.hit('KeyI')) this.invertPitch = !this.invertPitch;

    this.readGamepad(c);
    return c;
  }

  private readGamepad(c: PlayerCommands): void {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    let pad: Gamepad | null = null;
    for (const p of pads) {
      if (p && p.connected && p.mapping === 'standard') {
        pad = p;
        break;
      }
    }
    if (!pad) return;
    const dz = (v: number): number => (Math.abs(v) < 0.14 ? 0 : (v - Math.sign(v) * 0.14) / 0.86);
    const btn = (i: number): boolean => !!pad.buttons[i] && pad.buttons[i].pressed;
    const edge = (i: number): boolean => btn(i) && !this.padPrev[i];

    const px = dz(pad.axes[0] ?? 0);
    const py = dz(pad.axes[1] ?? 0);
    if (px !== 0) c.roll = clamp(c.roll + px, -1, 1);
    if (py !== 0) c.pitch = clamp(c.pitch + (this.invertPitch ? -py : py), -1, 1);
    const yaw = (btn(5) ? 1 : 0) - (btn(4) ? 1 : 0);
    if (yaw !== 0) c.yaw = yaw;
    c.boost = c.boost || btn(7);
    c.brake = c.brake || btn(6);
    c.gun = c.gun || btn(0);
    c.missile = c.missile || edge(1);
    c.flare = c.flare || edge(2);
    c.nextTarget = c.nextTarget || edge(3);
    c.pause = c.pause || edge(9);
    c.confirm = c.confirm || edge(0) || edge(9);
    c.quit = c.quit || edge(8);
    c.train = c.train || edge(3);
    c.menuLeft = c.menuLeft || edge(14);
    c.menuRight = c.menuRight || edge(15);
    for (let i = 0; i < pad.buttons.length; i++) this.padPrev[i] = btn(i);
  }

  endFrame(): void {
    this.pressed.clear();
    this.mouseMissile = false;
  }
}
