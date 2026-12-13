import * as THREE from 'three';
import { disposeTree } from '../core/dispose.ts';
import { buildCarrier, type Carrier } from '../entities/carrier.ts';
import { createClouds } from './clouds.ts';
import { Obstacles } from './obstacles.ts';
import { buildCity, buildIcebergs } from './props.ts';
import { createEnvironment, createLights, createSky } from './sky.ts';
import { Terrain, createOcean, type Ocean } from './terrain.ts';
import type { WorldDef } from './worlds.ts';

/** Everything that makes up one theatre: land, sea, sky, scenery and the carrier. */
export class World {
  readonly def: WorldDef;
  readonly terrain: Terrain;
  readonly obstacles = new Obstacles();
  readonly carrier: Carrier;
  readonly sky: THREE.Mesh;
  private group = new THREE.Group();
  private ocean: Ocean;
  private env: THREE.WebGLRenderTarget;
  private fog: THREE.Fog;

  constructor(def: WorldDef, renderer: THREE.WebGLRenderer) {
    this.def = def;
    const aniso = renderer.capabilities.getMaxAnisotropy();
    this.terrain = new Terrain(def);
    this.ocean = createOcean(def.ocean, aniso);
    this.carrier = buildCarrier(def.carrier, this.obstacles, aniso);
    this.sky = createSky(def.sky);
    this.env = createEnvironment(renderer, def.sky);
    this.fog = new THREE.Fog(def.sky.horizon, def.sky.fogNear, def.sky.fogFar);

    this.group.add(
      createLights(def.sky),
      this.terrain.buildMesh(),
      this.ocean.group,
      createClouds(def.clouds, def.sky),
      this.carrier.group,
    );
    if (def.props === 'icebergs') this.group.add(buildIcebergs(this.terrain, this.obstacles));
    if (def.props === 'city') this.group.add(buildCity(this.terrain, this.obstacles, aniso));
  }

  /** Height of the solid surface: land, sea level, or whatever is standing there. */
  groundAt = (x: number, z: number): number =>
    Math.max(this.terrain.groundAt(x, z), this.obstacles.heightAt(x, z));

  /** A cautious floor that clears everything nearby. Enemy pilots fly by this one. */
  floorAt = (x: number, z: number): number =>
    Math.max(this.terrain.groundAt(x, z), this.obstacles.roofAt(x, z));

  attach(scene: THREE.Scene): void {
    scene.add(this.group, this.sky);
    scene.fog = this.fog;
    scene.environment = this.env.texture;
  }

  update(dt: number, time: number): void {
    this.ocean.update(dt);
    this.carrier.update(time);
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group, this.sky);
    scene.environment = null;
    disposeTree(this.group);
    disposeTree(this.sky);
    this.env.dispose();
  }
}
