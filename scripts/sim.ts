// Headless soak test for the flight model and enemy AI: `npm run sim`.
// Runs many minutes of combat in a second or two and reports anything unhealthy.
import * as THREE from 'three';
import { Aircraft, PLAYER_FLIGHT, enemyFlight, type Controls } from '../src/entities/aircraft.ts';
import { AIPilot, type AIWorld } from '../src/entities/ai.ts';
import { Terrain, WORLD_RADIUS } from '../src/world/terrain.ts';
import { WORLDS } from '../src/world/worlds.ts';

const DT = 1 / 60;
const MINUTES = Number(process.argv[2] ?? 10);
const BANDITS = Number(process.argv[3] ?? 6);
// Pass `low` as the third argument to make the stand-in player hug the terrain.
const LOW = process.argv[4] === 'low';
// Fourth argument picks the world: islands (default), desert, polar or coast.
const WORLD = WORLDS.find((w) => w.id === process.argv[5]) ?? WORLDS[0];
const terrain = new Terrain(WORLD);

let seed = 12345;
const rnd = (): number => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
Math.random = rnd;

const player = new Aircraft('player', PLAYER_FLIGHT);
player.place(new THREE.Vector3(0, 2600, 9000), 0, 235);

const world: AIWorld = {
  player,
  groundAt: terrain.groundAt,
  inboundMissile: () => null,
  missileBudget: true,
  worldRadius: WORLD_RADIUS,
};

interface Stat {
  crashes: number;
  gunFrames: number;
  missileShots: number;
  minClear: number;
  stateTime: Record<string, number>;
}
const stat: Stat = { crashes: 0, gunFrames: 0, missileShots: 0, minClear: Infinity, stateTime: {} };

const bandits: { ac: Aircraft; pilot: AIPilot }[] = [];
function spawn(i: number): { ac: Aircraft; pilot: AIPilot } {
  const skill = 0.2 + (i / Math.max(1, BANDITS - 1)) * 0.7;
  const ac = new Aircraft('enemy', enemyFlight(skill), 2, 10, 6);
  const ang = rnd() * Math.PI * 2;
  const x = player.pos.x + Math.cos(ang) * 6000;
  const z = player.pos.z + Math.sin(ang) * 6000;
  const y = Math.max(terrain.groundAt(x, z) + 900, 1500 + rnd() * 2500);
  ac.place(new THREE.Vector3(x, y, z), Math.atan2(player.pos.x - x, -(player.pos.z - z)), 240);
  const pilot = new AIPilot(ac, skill);
  pilot.aggressor = i < 3;
  return { ac, pilot };
}
for (let i = 0; i < BANDITS; i++) bandits.push(spawn(i));

// The stand-in player flies a changing mix of straight legs, hard turns and dives,
// and never leaves the arena or hits the ground.
const ctl: Controls = { pitch: 0, roll: 0, yaw: 0, throttle: 0.45, boost: false, brake: false };
let mode = 0;
let modeTimer = 0;
let playerCrashes = 0;
let maxSpeed = 0;
let minSpeed = Infinity;
function flyPlayer(): void {
  modeTimer -= DT;
  if (modeTimer <= 0) {
    mode = Math.floor(rnd() * 5);
    modeTimer = 3 + rnd() * 6;
  }
  const bank = Math.atan2(-player.right.y, player.up.y);
  const agl = player.pos.y - terrain.groundAt(player.pos.x, player.pos.z);
  const r = Math.hypot(player.pos.x, player.pos.z);
  ctl.boost = false;
  ctl.brake = false;
  ctl.yaw = 0;
  let wantBank = 0;
  let pitch = -player.forward.y * 3;
  if (agl < (LOW ? 260 : 900) || player.forward.y < -0.5) {
    wantBank = 0;
    pitch = 1;
    ctl.boost = true;
  } else if (r > WORLD_RADIUS * 0.8) {
    // Turn toward the centre.
    const toC = Math.atan2(-player.pos.x, player.pos.z);
    let d = toC - player.heading;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    wantBank = Math.max(-1.2, Math.min(1.2, d * 2));
    pitch = Math.abs(bank) > 0.6 ? 0.8 : pitch;
  } else if (LOW ? agl > 650 : player.pos.y > 6000) {
    // Too high for a fair fight: nose down, wings level.
    pitch = player.forward.y > -0.3 ? -0.8 : 0;
  } else if (mode === 1) {
    // Hard level turns; over-bank when the nose rises so the turn stays flat.
    wantBank = 1.4 + player.forward.y * 2;
    pitch = 1;
    ctl.boost = true;
  } else if (mode === 2) {
    wantBank = -(1.4 + player.forward.y * 2);
    pitch = 1;
  } else if (mode === 3) {
    pitch = player.pos.y > 1800 ? -0.4 : 0.6;
  } else if (mode === 4) {
    pitch = player.pos.y < 6000 ? 0.5 : -0.3;
    ctl.boost = true;
  }
  ctl.roll = Math.max(-1, Math.min(1, (wantBank - bank) * 2.5));
  ctl.pitch = Math.max(-1, Math.min(1, pitch));
  ctl.throttle = ctl.boost ? 1 : 0.45;
  player.step(DT, ctl);
  if (player.pos.y <= terrain.groundAt(player.pos.x, player.pos.z) + 2) {
    playerCrashes++;
    player.place(new THREE.Vector3(0, 2600, 9000), 0, 235);
  }
  maxSpeed = Math.max(maxSpeed, player.speed);
  minSpeed = Math.min(minSpeed, player.speed);
}

const steps = Math.round((MINUTES * 60) / DT);
let nan = 0;
let distSum = 0;
let distN = 0;
let behindFrames = 0;
for (let s = 0; s < steps; s++) {
  flyPlayer();
  for (let i = 0; i < bandits.length; i++) {
    const b = bandits[i];
    b.pilot.update(DT, world);
    b.ac.step(DT, b.pilot.ctl);
    stat.stateTime[b.pilot.state] = (stat.stateTime[b.pilot.state] ?? 0) + DT;
    if (b.pilot.wantGun) stat.gunFrames++;
    if (b.pilot.wantMissile) stat.missileShots++;
    const clear = b.ac.pos.y - terrain.groundAt(b.ac.pos.x, b.ac.pos.z);
    stat.minClear = Math.min(stat.minClear, clear);
    if (!Number.isFinite(b.ac.pos.x + b.ac.pos.y + b.ac.pos.z + b.ac.speed)) nan++;
    if (b.pilot.aggressor) {
      const d = b.ac.pos.distanceTo(player.pos);
      distSum += d;
      distN++;
      // On the player's tail: within 1.5 km and inside a 60 degree cone behind them.
      const toB = b.ac.pos.clone().sub(player.pos).normalize();
      if (d < 1500 && toB.dot(player.forward) < -0.5) behindFrames++;
    }
    if (clear <= 2) {
      stat.crashes++;
      bandits[i] = spawn(i);
    }
  }
}

const mins = (n: number): string => (n / 60).toFixed(1);
console.log(`simulated ${MINUTES} min with ${BANDITS} bandits over ${WORLD.name}`);
console.log(`bandit ground crashes : ${stat.crashes}`);
console.log(`bandit min clearance  : ${stat.minClear.toFixed(0)} m`);
console.log(`bandit NaN states     : ${nan}`);
console.log(`time in state (min)   : ${Object.entries(stat.stateTime).map(([k, v]) => `${k} ${mins(v)}`).join(', ')}`);
console.log(`gun solution time     : ${(stat.gunFrames * DT).toFixed(1)} s  (${((stat.gunFrames * DT) / MINUTES).toFixed(1)} s per minute)`);
console.log(`missile shots         : ${stat.missileShots}  (${(stat.missileShots / MINUTES).toFixed(1)} per minute)`);
console.log(`aggressor mean range  : ${(distSum / distN).toFixed(0)} m`);
console.log(`aggressor on tail     : ${((behindFrames / distN) * 100).toFixed(1)} % of the time`);
console.log(`player speed range    : ${minSpeed.toFixed(0)}..${maxSpeed.toFixed(0)} m/s, crashes ${playerCrashes}`);
