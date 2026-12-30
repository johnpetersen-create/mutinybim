import * as THREE from "three";
import { LOOK_INSIDE_DEPTH_MM, LOOK_INSIDE_RADIUS_MM, lookInside, WALK_INSIDE_KEY, windowFrame, type InsideStep, type InsideWindow, type ModelState } from "@permitzip/bim-kernel";
import type { WalkInside as InsideAim } from "@permitzip/bim-sync";
import { kernelToScene, MM, sceneToPoint } from "./coords";
import { isTyping } from "./walk-keys";
import { onWalkFocusLost } from "./walk";
import { CutSource, cutLines, windowFace, windowSide, type WindowHole } from "./window-cut";

/** How far away a surface can be opened (m), and someone else's window drawn. */
export const INSIDE_REACH_M = 4;
const SEEN_FROM_M = 15;
/** Other people's windows drawn at once, the nearest ones. */
const MAX_OTHERS = 4;
/** The aim starts this far before the surface, so what stands just off it is met too (m). */
const BEFORE_M = 0.2;
/** Aims closer than this are the same window (m, and the same for the way it looks). */
const STILL = 0.004;
/** How much of the window the last layer still shows, and the widest step between two layers, as shares of its radius. */
const LAST = 0.5;
const WIDEST = 0.14;
const RIM_M = 0.014;
/** Off what it lies on, so the two never flicker (m). */
const LIFT = 0.0015;

export interface InsideSpot {
  readonly at: THREE.Vector3;
  readonly way: THREE.Vector3;
}

/** One element as it is drawn, taken out of the drawing for as long as it is open. */
export interface OpenedDrawing {
  readonly shapes: readonly { readonly source: CutSource; readonly material: THREE.Material | THREE.Material[] }[];
  /** Its outline: two ends each, scene metres. */
  readonly lines: readonly { readonly ends: Float64Array; readonly material: THREE.Material | THREE.Material[] }[];
  restore(): void;
}

/** A material, and whether it is on lines and not on a surface. */
export interface InsideLook {
  readonly material: THREE.Material;
  readonly lines: boolean;
}

export interface WalkInsideHost {
  readonly scene: THREE.Scene;
  /** What is in the middle of the view, within `reach` metres. */
  aim(reach: number): InsideSpot | null;
  /** Ask the model as it is drawn, with its own add-ons. */
  inModel<R>(ask: (model: ModelState) => R): R | null;
  /** The elements near a point (m), and which of them the drawing leaves out. */
  near(at: THREE.Vector3, reach: number): { readonly drawn: Iterable<string>; readonly unseen: Iterable<string> };
  /** Take an element out of the drawing, as it was drawn. Null when it isn't drawn. */
  open(id: string): OpenedDrawing | null;
  /** What this walker bumps into and points at in place of an element that is open: all of it, as if it were shut. */
  stand(id: string, whole: THREE.Mesh): () => void;
  /** The material a layer is drawn in. Null: one for a layer the model has no look for. */
  material(materialId: string | null): THREE.Material;
  /** What an element is drawn in, where it is in sight. */
  looks(id: string): readonly InsideLook[];
  /** Whether all of these can be drawn without a stop. The first time starts them. Asked in each frame until they can. */
  ready(looks: readonly InsideLook[]): boolean;
}

/** What someone looks into, for the screen. `by`: null for this walker, else whose window it is. */
export interface InsideView {
  readonly by: string | null;
  readonly window: InsideWindow;
}

interface Pane {
  readonly spot: InsideSpot;
  readonly window: InsideWindow | null;
  readonly hole: WindowHole | null;
  readonly drawn: THREE.Group;
  readonly name: string | null;
  readonly color: THREE.Color;
}

interface Open {
  readonly drawing: OpenedDrawing;
  readonly shapes: readonly { readonly source: CutSource; readonly mesh: THREE.Mesh; readonly standIn: THREE.Mesh; readonly leave: () => void }[];
  readonly lines: readonly { readonly ends: Float64Array; readonly drawn: THREE.LineSegments }[];
}

/**
 * The hand-held viewer of a walk: while its key is down, a round window opens
 * in whatever is in front of the walker and shows what the model has there.
 * The kernel says what that is (`lookInside`); this cuts the hole and draws the
 * layers down its side. Pipes, ducts and members in it are the building's own
 * drawing, seen through a real hole. With the key up it does nothing at all.
 */
export class WalkInside {
  private stopWatching?: () => void;
  readonly group = new THREE.Group();
  private held = false;
  private on = false;
  private readonly panes = new Map<string, Pane>();
  /** What the others said last. */
  private readonly others = new Map<string, { readonly spot: InsideSpot; readonly name: string; readonly color: THREE.Color }>();
  private readonly opened = new Map<string, Open>();
  private readonly listeners = new Set<(view: InsideView | null) => void>();
  private told: InsideWindow | null = null;
  /** Windows changed since the holes were last cut. */
  private dirty = false;
  /** Materials that can be drawn without a stop, and the looks a window waits for before it opens. */
  private readonly built = new WeakSet<THREE.Material>();
  private readonly awaited = new Map<THREE.Material, InsideLook>();
  private readonly rim = new Map<number, THREE.MeshBasicMaterial>();
  /** How long the last window took to work out and cut, ms. */
  lastMs = 0;

  constructor(private readonly host: WalkInsideHost) {
    this.group.name = "Look inside";
  }

  private readonly down = (e: KeyboardEvent) => {
    if (e.code !== WALK_INSIDE_KEY.code || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    e.preventDefault();
    this.held = true;
  };
  private readonly up = (e: KeyboardEvent) => {
    if (e.code === WALK_INSIDE_KEY.code) this.held = false;
  };
  /** Its release is never heard once the page has lost the keyboard. */
  private readonly lost = () => { this.held = false; };

  start(): void {
    if (this.on) return;
    this.on = true;
    this.host.scene.add(this.group);
    if (typeof window === "undefined") return;
    window.addEventListener("keydown", this.down);
    window.addEventListener("keyup", this.up, { capture: true });
    this.stopWatching = onWalkFocusLost(window, this.lost);
  }

  stop(): void {
    if (!this.on) return;
    this.on = this.held = false;
    this.others.clear();
    this.awaited.clear();
    for (const key of [...this.panes.keys()]) this.close(key);
    this.settle();
    this.tell();
    this.group.removeFromParent();
    if (typeof window === "undefined") return;
    window.removeEventListener("keydown", this.down);
    window.removeEventListener("keyup", this.up, { capture: true });
    this.stopWatching?.();
  }

  dispose(): void {
    this.stop();
    for (const material of this.rim.values()) material.dispose();
    this.rim.clear();
  }

  /** Where this walker's own window is, for others. Undefined while it is closed. */
  said(): InsideAim | undefined {
    const pane = this.panes.get("");
    if (!pane?.window) return undefined;
    const { at, way } = pane.spot;
    return { x: at.x, y: at.y, z: at.z, dx: way.x, dy: way.y, dz: way.z };
  }

  /** Hear what is under the window: this walker's own, else the nearest one someone else holds open. */
  onChange(listener: (view: InsideView | null) => void): () => void {
    this.listeners.add(listener);
    listener(this.view());
    return () => this.listeners.delete(listener);
  }

  view(): InsideView | null {
    const own = this.panes.get("");
    if (own?.window) return { by: null, window: own.window };
    for (const { window, name } of this.panes.values()) if (window && name !== null) return { by: name, window };
    return null;
  }

  /** The cut mesh in this group is what a measurement can reach. The walker still meets the whole body. */
  isOpen(id: string | null): boolean {
    return id !== null && this.opened.has(id);
  }

  /** What someone else looks into, or null once they stop. */
  hear(connection: string, person: { readonly name: string; readonly color: THREE.Color } | null, aim: InsideAim | null): void {
    if (person && aim) this.others.set(connection, { name: person.name, color: person.color, spot: { at: new THREE.Vector3(aim.x, aim.y, aim.z), way: new THREE.Vector3(aim.dx, aim.dy, aim.dz).normalize() } });
    else this.others.delete(connection);
  }

  /** One frame. True when something drawn changed. Costs nothing while nobody holds a viewer up. */
  step(eye: THREE.Vector3): boolean {
    if (!this.held && this.others.size === 0 && this.panes.size === 0) return false;
    const from = performance.now();
    if (this.awaited.size > 0 && this.host.ready([...this.awaited.values()])) {
      for (const material of this.awaited.keys()) this.built.add(material);
      this.awaited.clear();
    }
    // The nearest others' windows, each where they last said it is.
    const near = [...this.others].map(([key, other]) => ({ key, ...other, away: other.spot.at.distanceTo(eye) })).filter(({ away }) => away <= SEEN_FROM_M).sort((a, b) => a.away - b.away).slice(0, MAX_OTHERS);
    for (const key of [...this.panes.keys()]) if (key !== "" && !near.some((other) => other.key === key)) this.close(key);
    for (const { key, spot, name, color } of near) this.show(key, spot, name, color);
    if (this.held) {
      const spot = this.host.aim(INSIDE_REACH_M);
      if (spot) this.show("", spot, null, WHITE);
      else this.close("");
    } else this.close("");
    const changed = this.settle();
    if (changed) this.lastMs = performance.now() - from;
    return changed;
  }

  /** The building was drawn again: what was open is drawn whole now, and is opened again. */
  redrawn(): void {
    if (this.opened.size === 0 && this.panes.size === 0) return;
    for (const open of this.opened.values()) this.forget(open);
    this.opened.clear();
    for (const [key, { spot, name, color }] of [...this.panes]) {
      this.close(key);
      this.show(key, spot, name, color, true);
    }
    this.settle();
  }

  /** Open a window or move it. Until what it needs can be drawn the picture stays as it is, unless it can't be put off. */
  private show(key: string, spot: InsideSpot, name: string | null, color: THREE.Color, atOnce = false): void {
    const was = this.panes.get(key);
    if (was && was.spot.at.distanceTo(spot.at) < STILL && was.spot.way.distanceTo(spot.way) < STILL) return;
    const window = this.ask(spot);
    if (window && window.opened.length > 0 && !atOnce && this.waitsFor(window, color)) return;
    if (was) this.drop(was);
    const drawn = new THREE.Group();
    const hole = window && window.opened.length > 0 ? this.draw(window, drawn, color) : null;
    this.group.add(drawn);
    this.panes.set(key, { spot, window, hole, drawn, name, color });
    this.dirty = true;
  }

  private waitsFor({ steps, opened }: InsideWindow, color: THREE.Color): boolean {
    const surface = (material: THREE.Material): InsideLook => ({ material, lines: false });
    const looks = [surface(this.rimOf(color)), ...opened.flatMap(({ elementId }) => this.host.looks(elementId)), ...steps.flatMap(({ materialId }) => (materialId === null ? [] : [surface(this.host.material(materialId))]))];
    const fresh = looks.filter(({ material }) => !this.built.has(material));
    for (const look of fresh) this.awaited.set(look.material, look);
    return fresh.length > 0;
  }

  private ask({ at, way }: InsideSpot): InsideWindow | null {
    const start = at.clone().addScaledVector(way, -BEFORE_M);
    // As deep as a window goes, from the middle of that.
    const deep = LOOK_INSIDE_DEPTH_MM * MM / 2;
    const { drawn, unseen } = this.host.near(at.clone().addScaledVector(way, deep), deep + LOOK_INSIDE_RADIUS_MM * MM);
    const to = sceneToPoint(start.clone().add(way)), from = sceneToPoint(start);
    return this.host.inModel((model) => lookInside(model, { from, direction: { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z }, ids: [...drawn, ...this.opened.keys()], unseen: [...unseen].filter((id) => !this.opened.has(id)) }));
  }

  /** The layers down the side of the window and what closes its end. Returns the hole they stand in. */
  private draw(window: InsideWindow, into: THREE.Group, color: THREE.Color): WindowHole {
    const { steps, through, depthMm } = window;
    const scene = (p: { readonly x: number; readonly y: number; readonly z: number }) => new THREE.Vector3(...kernelToScene(p.x, p.y, p.z));
    const { u, v } = windowFrame(window.axis);
    const last = steps[steps.length - 1];
    // What closes it: the near face of its last layer, or the far side of the only one.
    const closes = !through && last && steps.length > 1 && !last.hollow ? last : null;
    const deep = (closes ? closes.fromMm : depthMm) * MM;
    const hole: WindowHole = {
      at: scene(window.at), axis: scene(window.axis).normalize(), u: scene(u).normalize(), v: scene(v).normalize(),
      radius: window.radiusMm * MM,
      // Past the far face when it opens right through, and short of it when it doesn't.
      depth: deep + (closes ? 1 : through ? 5 : -1) * MM,
    };
    const solid = steps.filter((step, i) => i > 0 && !step.hollow && step !== closes).length;
    const inward = solid > 0 ? Math.min(WIDEST, (1 - LAST) / solid) * hole.radius : 0;
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(hole.at);
      mesh.receiveShadow = true;
      into.add(mesh);
      return mesh;
    };
    let radius = hole.radius;
    for (const [i, step] of steps.entries()) {
      const material = this.look(step);
      const from = step.fromMm * MM;
      if (step === closes) {
        add(windowFace(hole, 0, radius, from), material);
        break;
      }
      if (i > 0 && !step.hollow) {
        add(windowFace(hole, radius - inward, radius, from), material);
        radius -= inward;
      }
      add(windowSide(hole, radius, from, Math.min(step.toMm * MM, deep)), material);
    }
    if (!closes && !through && last) {
      // Only the drawing stands off the back to avoid flicker. A measurement
      // must land on the model face even when looking at it on a slant.
      const cap = add(windowFace(hole, 0, radius, deep), this.look(last));
      cap.position.addScaledVector(hole.axis, -2 * LIFT);
      cap.raycast = (ray, hits) => {
        const face = new THREE.Mesh(cap.geometry, cap.material);
        face.matrixWorld.makeTranslation(hole.at);
        face.raycast(ray, hits);
      };
    }
    const rim = windowFace(hole, hole.radius, hole.radius + RIM_M, -2 * LIFT);
    const ring = new THREE.Mesh(rim, this.rimOf(color));
    ring.position.copy(hole.at);
    ring.raycast = () => {};
    into.add(ring);
    return hole;
  }

  private look(step: InsideStep): THREE.Material {
    if (step.materialId !== null) return this.host.material(step.materialId);
    const own = (this.opened.get(step.elementId) ?? this.take(step.elementId))?.drawing.shapes[0]?.material;
    return own && !Array.isArray(own) ? own : this.host.material(null);
  }

  private rimOf(color: THREE.Color): THREE.MeshBasicMaterial {
    const hex = color.getHex();
    let material = this.rim.get(hex);
    if (!material) this.rim.set(hex, material = new THREE.MeshBasicMaterial({ color, toneMapped: false }));
    return material;
  }

  private take(id: string): Open | null {
    const drawing = this.host.open(id);
    if (!drawing) return null;
    const shapes = drawing.shapes.map(({ source, material }) => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      const standIn = new THREE.Mesh(source.cut([]), material);
      mesh.position.copy(source.origin);
      standIn.position.copy(source.origin);
      return { source, mesh, standIn, leave: this.host.stand(id, standIn) };
    });
    const lines = drawing.lines.map(({ ends, material }) => {
      const drawn = new THREE.LineSegments(new THREE.BufferGeometry(), material);
      if (ends.length > 0) drawn.position.fromArray(ends);
      drawn.raycast = () => {};
      this.group.add(drawn);
      return { ends, drawn };
    });
    const open = { drawing, shapes, lines };
    this.opened.set(id, open);
    this.dirty = true;
    return open;
  }

  /** Cut every hole into what it opens, and give back what no window is in any more. */
  private settle(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    const holes = new Map<string, WindowHole[]>();
    for (const { window, hole } of this.panes.values()) {
      if (!window || !hole) continue;
      for (const { elementId } of window.opened) holes.set(elementId, [...(holes.get(elementId) ?? []), hole]);
    }
    for (const [id, open] of this.opened) {
      if (holes.has(id)) continue;
      open.drawing.restore();
      this.forget(open);
      this.opened.delete(id);
    }
    for (const [id, cuts] of holes) {
      const open = this.opened.get(id) ?? this.take(id);
      for (const { source, mesh } of open?.shapes ?? []) {
        mesh.geometry.dispose();
        mesh.geometry = source.cut(cuts);
      }
      for (const { ends, drawn } of open?.lines ?? []) {
        drawn.geometry.dispose();
        drawn.geometry = cutLines(ends, cuts, drawn.position);
      }
    }
    this.dirty = false;
    this.tell();
    return true;
  }

  private forget({ shapes, lines }: Open): void {
    for (const { mesh, standIn, leave } of shapes) {
      leave();
      standIn.geometry.dispose();
      mesh.geometry.dispose();
      mesh.removeFromParent();
    }
    for (const { drawn } of lines) {
      drawn.geometry.dispose();
      drawn.removeFromParent();
    }
  }

  private close(key: string): void {
    const pane = this.panes.get(key);
    if (!pane) return;
    this.drop(pane);
    this.panes.delete(key);
    this.dirty = true;
  }

  private drop({ drawn }: Pane): void {
    for (const child of drawn.children) if (child instanceof THREE.Mesh) (child.geometry as THREE.BufferGeometry).dispose();
    drawn.removeFromParent();
  }

  private tell(): void {
    const view = this.view();
    if ((view?.window ?? null) === this.told) return;
    this.told = view?.window ?? null;
    for (const listener of this.listeners) listener(view);
  }
}

const WHITE = new THREE.Color(0xffffff);
