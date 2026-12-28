// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import type { ViewFlashlight, ViewFog, ViewMood } from "@permitzip/bim-kernel";
import type { SceneFog, ScenePresetConfig } from "./scene-lighting";

/** Clear air, in the light of day. */
const FOG_HEX = 0xc6ced4;
/** At `visibilityMm` this much of what stands there still shows: about where the eye loses it. */
const LOST_AT = 0.02;

function dim(hex: number, by: number): number {
  return new THREE.Color(hex).multiplyScalar(by).getHex();
}

/**
 * Eyes open up in the dark. With this, darker never looks brighter anywhere:
 * daylight falls by more than the picture gains.
 */
export const EYES_OPEN = 3;
/** Opening up takes a second or two. They close at once, so lights that come on don't dazzle. */
const EYES_OPEN_S = 0.6;
/** Getting used to the color of the lamps takes a little longer, so a doorway shows no step. */
const EYES_USED_S = 0.9;

/**
 * How far eyes are open, 1 in full light. They go by how dark the place is set,
 * never by what is in the picture, so a flashlight swept across a wall changes nothing.
 */
export class Eyes {
  private aim = 1;
  private now = 1;
  /** How they see lamps now, as a share of each of red, green and blue: 1 of each until they get used to a tint. */
  readonly lamps = new THREE.Color(1, 1, 1);
  private readonly lampsAim = new THREE.Color(1, 1, 1);

  get open(): number {
    return this.now;
  }

  /** The place is this dark now. `atOnce` for a picture nobody walked into. */
  see(open: number, atOnce: boolean): void {
    this.aim = open;
    this.now = atOnce ? open : Math.min(this.now, open);
  }

  /** The lamps here come to look like this. `atOnce` as for `see`. */
  seeLamps(as: THREE.Color, atOnce: boolean): void {
    this.lampsAim.copy(as);
    if (atOnce) this.lamps.copy(as);
  }

  /** One frame of getting used to the lamps. True until they are. */
  stepLamps(dt: number): boolean {
    const { lamps, lampsAim } = this;
    if (lamps.equals(lampsAim)) return false;
    lamps.lerp(lampsAim, 1 - Math.exp(-dt / EYES_USED_S));
    if (Math.max(Math.abs(lamps.r - lampsAim.r), Math.abs(lamps.g - lampsAim.g), Math.abs(lamps.b - lampsAim.b)) < 0.005) lamps.copy(lampsAim);
    return true;
  }

  /** One frame. True when they opened further. */
  step(dt: number): boolean {
    if (this.now === this.aim) return false;
    this.now += (this.aim - this.now) * (1 - Math.exp(-dt / EYES_OPEN_S));
    if (this.aim - this.now < 0.01) this.now = this.aim;
    return true;
  }
}

/**
 * The light settings of a view with its mood taken into account. Darkness takes
 * away what comes from outdoors (sun, sky, fill, what surfaces reflect of it)
 * and leaves every lamp alone, and eyes open up for what is left. Fog is as
 * light as the day it hangs in.
 */
export function moodLight(cfg: ScenePresetConfig, mood: Pick<ViewMood, "darkness" | "fog">): ScenePresetConfig {
  const darkness = Math.min(1, Math.max(0, mood.darkness ?? 0));
  const { fog } = mood;
  if (darkness === 0 && !fog) return cfg;
  const day = 1 - darkness;
  const lit: ScenePresetConfig = darkness === 0 ? cfg : {
    ...cfg,
    eyesOpen: 1 + EYES_OPEN * darkness ** 2,
    daylight: day,
    backgroundHex: dim(cfg.backgroundHex, day),
    envIntensity: cfg.envIntensity * day,
    hemiIntensity: cfg.hemiIntensity * day,
    sunIntensity: cfg.sunIntensity * day,
    fillIntensity: cfg.fillIntensity * day,
  };
  return fog ? { ...lit, fog: fogOf(fog, cfg, day) } : lit;
}

/** The same light, seen with `offset` added to the exposure: more is brighter. */
export function exposedBy(cfg: ScenePresetConfig, offset: number): ScenePresetConfig {
  return offset === 0 ? cfg : { ...cfg, exposure: Math.max(0, cfg.exposure + offset) };
}

function fogOf(fog: ViewFog, cfg: ScenePresetConfig, day: number): SceneFog {
  // The fog of a dark preset is dark too, unless the view says its color.
  const color = new THREE.Color(fog.color ?? FOG_HEX);
  if (!fog.color && cfg.mood !== "day") color.multiply(new THREE.Color(cfg.backgroundHex));
  // three.js fades by 1 - exp(-(density x distance)²).
  return { colorHex: color.multiplyScalar(day).getHex(), density: Math.sqrt(-Math.log(LOST_AT)) / (fog.visibilityMm / 1000), ...(fog.sky ? { sky: true } : {}) };
}

/** Lamps flicker in this many groups, so a room doesn't blink as one and a thousand lamps cost the same as four. */
export const FLICKER_GROUPS = 4;
/**
 * The light of a play changes once per beat: one step, or one steady rise or
 * fall. A flash is a rise and a fall, so there are at most 2.5 a second, under
 * the three that can set off a seizure (WCAG 2.3.1), whatever a view, a rule or
 * a person's key asks for.
 */
export const LIGHT_BEAT_S = 0.2;

/** Decides when the light of a walk may change, and how far each group of lamps is lit. */
export class LightBeat {
  /** How far each group is lit, 0 to 1. */
  readonly levels = new Float32Array(FLICKER_GROUPS).fill(1);
  private readonly from = new Float32Array(FLICKER_GROUPS).fill(1);
  private readonly to = new Float32Array(FLICKER_GROUPS).fill(1);
  private since = LIGHT_BEAT_S;
  private seed = 1;

  /** End a walk at full light without shortening the interval between changes. */
  resetLamps(): void {
    this.levels.fill(1);
    this.from.fill(1);
    this.to.fill(1);
  }

  /**
   * Move on by `dt` seconds. `flicker`: how far lamps dip, 0 to hold them
   * steady. `waiting`: a change of the light is asked for; `change` says it may
   * be made now. `moved`: `levels` differ from the last frame.
   */
  step(dt: number, flicker: number, waiting: boolean): { readonly change: boolean; readonly moved: boolean } {
    this.since += dt;
    let change = false;
    if (this.since >= LIGHT_BEAT_S) {
      const wants = flicker > 0 || this.levels.some((level) => level !== 1);
      if (waiting || wants) this.since = 0;
      this.from.set(this.levels);
      // A step has its beat to itself: lamps hold still, so the two can't make a flash between them.
      if (waiting) this.to.set(this.levels);
      else for (let i = 0; i < FLICKER_GROUPS; i++) this.to[i] = this.next(flicker);
      change = waiting;
    }
    const along = Math.min(1, this.since / LIGHT_BEAT_S);
    let moved = false;
    for (let i = 0; i < FLICKER_GROUPS; i++) {
      const from = this.from[i] ?? 1, to = this.to[i] ?? 1;
      const level = from + (to - from) * along;
      if (level !== this.levels[i]) moved = true;
      this.levels[i] = level;
    }
    return { change, moved };
  }

  /** Lamps on their way out: mostly lit, now and then a dip, sometimes nearly all the way. */
  private next(flicker: number): number {
    if (flicker <= 0) return 1;
    if (this.random() < 0.55) return 1;
    return 1 - Math.min(1, flicker) * (0.35 + 0.65 * this.random());
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }
}

/** Which group a lamp flickers with: always the same one, whatever else is lit. */
export function flickerGroup(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return h % FLICKER_GROUPS;
}

const BEAM_DEG = 40;
const REACH_MM = 18_000;
/** Bright enough to read a dark room by from across it, in the units the model's lamps use. */
const BRIGHTNESS = 26;
const WARM_WHITE = 0xfff3dd;

/**
 * The light a person carries: one spot at the eye. It casts no shadow map, as
 * whatever would hide a surface from it hides that surface from the person too.
 * It exists only while a view allows it, as three.js builds every material
 * again when the number of lights changes; switching it on and off is free.
 */
export class WalkFlashlight {
  private light: THREE.SpotLight | null = null;
  private allowed: ViewFlashlight | null = null;
  private lit = false;
  private readonly ahead = new THREE.Vector3();
  private readonly aside = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene) {}

  get state(): "none" | "off" | "on" {
    return !this.allowed ? "none" : this.lit ? "on" : "off";
  }

  /** What the view allows now. Keeps the person's own choice of on or off unless the view changes its own. */
  allow(next: ViewFlashlight | null): void {
    const before = this.allowed;
    this.allowed = next;
    if (!next) this.lit = false;
    else if (!before || before.on !== next.on) this.lit = next.on ?? false;
    this.apply();
  }

  switch(on: boolean): void {
    this.lit = on && this.allowed !== null;
    this.apply();
  }

  private apply(): void {
    if (!this.allowed) {
      if (this.light) this.scene.remove(this.light, this.light.target);
      this.light?.dispose();
      this.light = null;
      return;
    }
    if (!this.light) {
      this.light = new THREE.SpotLight(WARM_WHITE, 0, 1, 0.3, 0.55, 1.6);
      this.light.name = "walk-flashlight";
      this.light.castShadow = false;
      this.light.visible = false;
      this.light.userData.nonPickable = true;
      this.scene.add(this.light, this.light.target);
    }
    const { beamDeg = BEAM_DEG, reachMm = REACH_MM, brightness = 1, color } = this.allowed;
    this.light.angle = (beamDeg * Math.PI) / 360;
    this.light.distance = reachMm / 1000;
    this.light.color.set(color ?? WARM_WHITE);
    this.light.intensity = this.lit ? BRIGHTNESS * brightness : 0;
  }

  /** Only the walker's own frame has the light in it; stills and exports share the scene. */
  show(on: boolean, camera?: THREE.Camera): void {
    const light = this.light;
    if (!light) return;
    light.visible = on;
    if (!on || !camera) return;
    // Held a little right of and below the eye, which gives edges a sliver of shade.
    camera.updateMatrixWorld();
    camera.getWorldDirection(this.ahead);
    this.aside.setFromMatrixColumn(camera.matrixWorld, 0);
    light.position.copy(camera.position).addScaledVector(this.aside, 0.16);
    light.position.y -= 0.14;
    light.target.position.copy(camera.position).addScaledVector(this.ahead, 8);
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
  }

  dispose(): void {
    this.allow(null);
  }
}
