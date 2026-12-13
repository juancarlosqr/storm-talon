# Storm Talon

A 3D jet dogfighting game that runs in the browser. You launch a stealth fighter from
an aircraft carrier and fight waves of enemy jets with a cannon, heat-seeking missiles
and flares, over one of four procedural worlds.

Built with [Three.js](https://threejs.org/) (WebGL), TypeScript and Vite. There are no
asset files: the jets, carrier, terrain, cities, icebergs, clouds, effects and sound are
all generated in code.

## Worlds

Pick one on the title screen with `1`–`4`, the arrow keys or a click. The choice is
remembered.

| World       | What is there                                                     |
| ----------- | ----------------------------------------------------------------- |
| Archipelago | Green islands and tall snow-capped peaks                          |
| Red Desert  | Dune sea, flat-topped mesas, a slot canyon, a mountain range      |
| Ice Shelf   | An ice cap with a cliff front, pack ice and drifting icebergs     |
| Bay City    | A skyline of towers on a beach, harbour piers, farmland and hills |

Buildings, icebergs and the carrier are solid: you, the bandits, bullets and missiles
all collide with them.

## Modes

- **Launch** (`Enter`): combat. A short carrier launch sequence plays, then endless
  waves of bandits that get larger and smarter. `Enter` skips the sequence.
- **Training** (`T`): eleven short lessons with an on-screen coach, from pitching up to
  beating a missile, then free practice against target drones. You cannot be shot down
  or crash out in training. `N` skips a lesson, and in free practice `G` switches
  between passive drones and live opponents.
- **Quit**: `Esc` pauses, then `Q` returns to the title screen. After being shot down,
  `Enter` flies again from the air and `Q` returns to the title screen.

## Run it

```bash
npm install
npm run dev        # then open the URL it prints
```

Other scripts:

| Command             | What it does                                                    |
| ------------------- | --------------------------------------------------------------- |
| `npm run build`     | Type-check and produce a static build in `dist/`                |
| `npm run preview`   | Serve the production build locally                              |
| `npm run typecheck` | Type-check only                                                 |
| `npm run sim`       | Headless soak test of the flight model and enemy AI (see below) |

## Controls

| Key                  | Action                                      |
| -------------------- | ------------------------------------------- |
| `W` / `S` or arrows  | Pitch. `S` pulls the nose up, like a stick  |
| `A` / `D` or arrows  | Roll                                        |
| `Q` / `E`            | Rudder                                      |
| `Shift`              | Afterburner                                 |
| `X`                  | Air brake                                   |
| `Space` / left click | Cannon                                      |
| `F` / right click    | Fire missile                                |
| `C`                  | Flares                                      |
| `T` / `Tab`          | Next target                                 |
| `V`                  | Chase / cockpit camera                      |
| `I`                  | Invert pitch                                |
| `P` / `Esc`          | Pause, then `Q` to quit to the title screen |
| `M`                  | Mute                                        |
| `N`                  | Training: skip the current lesson           |
| `G`                  | Training: toggle live opponents             |

A standard gamepad also works: left stick flies, right trigger is afterburner, left
trigger brakes, `A` fires the cannon, `B` fires a missile, `X` drops flares, `Y` cycles
targets and the bumpers are rudder. `Start` launches and pauses, `Back` quits from the
pause screen, and on the title screen `Y` starts training and the D-pad picks the world.

## How to fight

- **Missiles** need a lock. Keep the target within about 20 degrees of your nose and
  inside 5.5 km until the amber ring closes and the box turns into a red diamond, then
  fire. Rails reload on their own.
- **Cannon**: inside 2.4 km a small circle (the lead pipper) appears. Put the cross in
  the middle of the screen on that circle and shoot. The gun overheats if you hold it.
- **Energy**: you turn tightest around 390 knots. Hard turns bleed speed, so use the
  afterburner in a turn and the air brake to force an overshoot.
- **Incoming missile**: turn hard across its path and drop flares. A missile fired from
  far behind you can also simply be outrun.
- The hull repairs slowly when you have not been hit for a few seconds, and clearing a
  wave repairs more and restocks flares.

## Project layout

```
src/
  main.ts              entry point
  game.ts              game loop, states, waves, scoring, damage, camera, glue
  core/
    input.ts           keyboard, mouse and gamepad merged into one command set
    audio.ts           synthesised engine, weapons and warning sounds (Web Audio)
    noise.ts, math.ts  seeded Perlin noise and small helpers
    dispose.ts         frees GPU resources when a world or aircraft is removed
  world/
    worlds.ts          the four world definitions: terrain shape, colours, sky, sea
    world.ts           builds one world and owns everything in it
    terrain.ts         height field (render mesh and collision share one grid), ocean
    obstacles.ts       collision for buildings, icebergs and the carrier
    props.ts           iceberg field and city generator
    sky.ts             sky dome shader, sun, lights, reflection map
    clouds.ts          instanced billboard cloud deck
  entities/
    jetModel.ts        procedural jet meshes (player and bandit)
    carrier.ts         procedural aircraft carrier
    aircraft.ts        flight model and per-aircraft weapon state
    ai.ts              enemy pilot: patrol, attack, extend, evade, ground avoidance
  modes/
    intro.ts           the carrier launch sequence
    training.ts        lessons and free practice
  weapons/
    bullets.ts         pooled cannon rounds drawn as instanced tracers
    missiles.ts        guidance, seeker limits, proximity fuse
  fx/particles.ts      one pooled, instanced particle system for all smoke and fire
  ui/hud.ts            2D canvas HUD drawn over the 3D view
scripts/sim.ts         headless AI and flight soak test
```

## Tuning

Most of the feel lives in a few plain objects:

- `PLAYER_FLIGHT` and `enemyFlight()` in `src/entities/aircraft.ts`: turn rates, thrust,
  drag, corner speed, hit points.
- `PLAYER_MISSILE` and `ENEMY_MISSILE` in `src/weapons/missiles.ts`: speed, turn rate,
  seeker cone, damage.
- `spawnWave()` and `updateEnemies()` in `src/game.ts`: wave size, enemy skill per wave,
  how many bandits may attack at once, and how often they may launch missiles.
- `src/world/worlds.ts`: each world is one object with a height function, a colour
  function and sky, sea and cloud settings. Add another object to `WORLDS` and it shows
  up on the title screen.
- `LESSONS` in `src/modes/training.ts`: the text and pass condition of every lesson.

`npm run sim` runs the flight model and enemy pilots without a browser, far faster than
real time, and reports ground crashes, how long bandits hold a firing solution, and
missile launch rates. Arguments are minutes, number of bandits, `low` (or anything
else) to make the stand-in player hug the terrain or not, and the world (`islands`,
`desert`, `polar` or `coast`):

```bash
node scripts/sim.ts 30 6 low desert
```

In the browser the running game is available as `window.game` for poking at from the
console (`game.god = true` makes you invulnerable).
