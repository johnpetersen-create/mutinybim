// SPDX-License-Identifier: Apache-2.0
import type * as THREE from "three";
import { WALK_LIGHT_KEY, type ViewAtmosphere, type ViewFlashlight } from "@permitzip/bim-kernel";
import { isTyping } from "./walk-keys";
import { LightBeat, WalkFlashlight } from "./walk-light";

/** `none`: the view doesn't let people carry a light. */
export type WalkLightState = "none" | "off" | "on";

export interface WalkLightingHost {
  /** The mood shown now, with a play's look over the view's own. */
  mood(): { readonly flicker: number; readonly flashlight: ViewFlashlight | null };
  /** Light the model by this look over the view's own, null for the view's own. */
  relight(look: ViewAtmosphere | null): void;
  /** How far each group of lamps is lit. */
  lamps(levels: Float32Array): void;
  /** Light the lamps of these elements as they are switched now. True when they have any. */
  switched(ids: ReadonlySet<string>): boolean;
}

/** With steady light asked for, a play's changes come no closer together than this. */
const STEADY_GAP_S = 1;

/**
 * Everything that changes the light during a walk: a play's look, flickering
 * lamps, lamps switched on and off, and the light a person carries. All of it goes through one `LightBeat`,
 * so together they can't flash more often than it allows. A frame costs the
 * same however large the model is.
 */
export class WalkLighting {
  private readonly beat = new LightBeat();
  private readonly flashlight: WalkFlashlight;
  private readonly listeners = new Set<(state: WalkLightState) => void>();
  private on = false;
  private told: WalkLightState = "none";
  /** Asked for and not shown yet. */
  private wantsLook: { readonly look: ViewAtmosphere | null } | null = null;
  private wantsLight: boolean | null = null;
  private wantsSwitched = new Set<string>();
  private sinceLook = Infinity;
  private gentle = false;
  private readonly lessMotion = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  constructor(scene: THREE.Scene, private readonly host: WalkLightingHost) {
    this.flashlight = new WalkFlashlight(scene);
  }

  private readonly key = (e: KeyboardEvent) => {
    if (e.code !== WALK_LIGHT_KEY.code || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    if (this.state() === "none") return;
    e.preventDefault();
    this.wantsLight = !(this.wantsLight ?? this.state() === "on");
  };

  start(): void {
    if (this.on) return;
    this.on = true;
    if (typeof window !== "undefined") window.addEventListener("keydown", this.key);
    this.follow();
  }

  /** The walk is over: the view is lit its own way again. */
  stop(): void {
    this.wantsSwitched.clear();
    if (!this.on) return;
    this.on = false;
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.key);
    this.wantsLook = null;
    this.wantsLight = null;
    this.beat.resetLamps();
    this.host.lamps(this.beat.levels);
    this.host.relight(null);
    this.follow();
  }

  /** What a play asks for, over the view's own atmosphere. Shown on the next beat; the last one asked for wins. */
  setLook(look: ViewAtmosphere | null): void {
    if (this.on) this.wantsLook = { look };
  }

  /** These elements were switched, or lost or got back what they work from. Their lamps show it on the next beat, as they are then. */
  switch(ids: ReadonlySet<string>): void {
    for (const id of ids) this.wantsSwitched.add(id);
  }

  /** Hold lamps steady and let changes come no faster than one a second, as someone who asks for less motion gets anyway. */
  setSteady(on: boolean): void {
    this.gentle = on;
  }

  private get steady(): boolean {
    return this.gentle || (this.lessMotion?.matches ?? false);
  }

  state(): WalkLightState {
    return this.flashlight.state;
  }

  onChange(listener: (state: WalkLightState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The view's own mood changed, or a play's did. */
  follow(): void {
    this.flashlight.allow(this.on ? this.host.mood().flashlight : null);
    this.tell();
  }

  private tell(): void {
    const state = this.state();
    if (state === this.told) return;
    this.told = state;
    for (const listener of this.listeners) listener(state);
  }

  /** True when the picture changed. */
  step(dt: number): boolean {
    if (!this.on) return false;
    this.sinceLook += dt;
    const may = !this.steady || this.sinceLook >= STEADY_GAP_S;
    const look = may ? this.wantsLook : null;
    const switched = may && this.wantsSwitched.size > 0;
    const { change, moved } = this.beat.step(dt, this.steady ? 0 : this.host.mood().flicker, look !== null || switched || this.wantsLight !== null);
    if (moved) this.host.lamps(this.beat.levels);
    if (!change) return moved;
    if (look) {
      this.wantsLook = null;
      this.sinceLook = 0;
      this.host.relight(look.look);
      this.flashlight.allow(this.host.mood().flashlight);
    }
    if (switched) {
      const ids = this.wantsSwitched;
      this.wantsSwitched = new Set();
      if (this.host.switched(ids)) this.sinceLook = 0;
    }
    if (this.wantsLight !== null) {
      this.flashlight.switch(this.wantsLight);
      this.wantsLight = null;
    }
    this.tell();
    return true;
  }

  /** The light a person carries is in their own frame and nowhere else. */
  show(on: boolean, camera?: THREE.Camera): void {
    this.flashlight.show(on, camera);
  }

  dispose(): void {
    this.stop();
    this.flashlight.dispose();
    this.listeners.clear();
  }
}
