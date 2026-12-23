import * as THREE from "three";
import type { WalkDoorSpec } from "./walk-door";
import type { Solid } from "./native-geometry";
import { elementsOfKind, type ModelState, type BimElement, type ElementId } from "@permitzip/bim-kernel";
import type { WalkInteraction, WalkPose } from "./walk-together";
import { WalkHands } from "./walk-hands";
import { WalkThermostat } from "./walk-thermostat";
import type { WalkDoor } from "./walk-door";

export interface WalkTarget {
  id: ElementId;
  kind: "thermostat" | "door";
  mark: string;
  point: THREE.Vector3;
  visible: () => boolean;
  open?: () => { door: WalkDoor; restore: () => void } | null;
}

interface Motion {
  door: WalkDoor;
  restore: () => void;
  goal: number;
  fraction: number;
  delay: number;
}

const REACH = 2.4;

// Use a small aim tolerance for wall controls. Check occlusion only after narrowing
// to nearby targets. Floors above and below must never share a control.
export function findWalkTarget(targets: Iterable<WalkTarget>, camera: THREE.PerspectiveCamera, clear: (t: WalkTarget) => boolean) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const offset = new THREE.Vector3();
  let score = Infinity;
  let best: WalkTarget | undefined;
  for (const t of targets) {
    offset.subVectors(t.point, camera.position);
    const distance = offset.length();
    if (distance > REACH || Math.abs(offset.y) > 1.45) continue;
    const depth = forward.dot(offset);
    if (depth < .08) continue;
    const miss = offset.addScaledVector(forward, -depth).length();
    if (miss > (t.kind === "door" ? .8 : .28)) continue;
    const cost = miss + distance * .08;
    if (cost < score && t.visible() && clear(t)) {
      best = t;
      score = cost;
    }
  }
  return best;
}

/** Walk-only simulation. No command or model changes. */
export class WalkUse {
  readonly hands: WalkHands;
  private readonly panel: WalkThermostat;
  private doors = new Map<string, Motion>();
  private readings = new Map<string, number>();
  private targets = new Map<string, WalkTarget>();
  private target?: WalkTarget;
  private sent = 0;
  private elapsed = 0;
  private cooldown = 0;
  private hint = "";
  private previous = new THREE.Vector3();
  pending?: WalkInteraction;

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private canvas: HTMLCanvasElement,
    private clear: (target: WalkTarget) => boolean,
    private report: (message: string) => void,
  ) {
    this.hands = new WalkHands(scene);
    this.hands.group.visible = false;
    this.panel = new WalkThermostat(scene);
    this.previous.copy(camera.position);
    window.addEventListener("keydown", this.key);
    canvas.addEventListener("mousedown", this.click, true);
  }

  setTargets(targets: WalkTarget[]) {
    for (const motion of this.doors.values()) motion.restore();
    this.doors.clear();
    this.target = undefined;
    this.targets = new Map(targets.map(t => [t.id, t]));
    this.elapsed = 1;
  }

  private focus() {
    this.target = findWalkTarget(this.targets.values(), this.camera, t => this.clear(t));
    const t = this.target;
    const message = !t ? "" : t.kind === "door"
      ? (this.doors.get(t.id)?.goal ? "Close door" : "Open door")
      : "Adjust " + t.mark + " · − / + · Walk simulation";
    if (message !== this.hint) this.report(this.hint = message);
  }

  private key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input,select,textarea,button,[role=textbox]"))) return;
    const code = event.code;
    const delta = code === "Minus" || code === "NumpadSubtract" ? -1 : code === "Equal" || code === "NumpadAdd" ? 1 : 0;
    if ((code === "KeyE" || delta) && this.activate(delta)) event.preventDefault();
  };

  private click = (event: MouseEvent) => {
    if (event.button !== 0 || document.pointerLockElement !== this.canvas) return;
    if (this.activate(0)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  private activate(delta: number): boolean {
    this.focus();
    const t = this.target;
    if (!t || this.cooldown > 0 || (delta && t.kind === "door")) return false;
    if (t.kind === "thermostat") this.showPanel(t);
    const value = t.kind === "door" ? Number(!this.doors.get(t.id)?.goal)
      : THREE.MathUtils.clamp((this.readings.get(t.id) ?? 72) + (delta || this.panel.aim(this.camera)), 60, 85);
    const action = { kind: t.kind, id: t.id, value, seq: ++this.sent };
    if (!this.apply(t, action, true, delta)) return false;
    this.pending = action;
    this.cooldown = t.kind === "door" ? .98 : .65;
    return true;
  }

  receive(action: WalkInteraction, pose: WalkPose) {
    const t = this.targets.get(action.id);
    if (!t || t.kind !== action.kind || !t.visible()) return;
    const eye = new THREE.Vector3(pose.x, pose.y + pose.eyeHeight, pose.z);
    if (eye.distanceTo(t.point) > REACH + .5 || Math.abs(eye.y - t.point.y) > 1.6) return;
    this.apply(t, action, false, 0);
  }

  private apply(t: WalkTarget, action: WalkInteraction, local: boolean, delta: number) {
    if (t.kind === "thermostat") {
      if (!Number.isInteger(action.value) || action.value < 60 || action.value > 85) return false;
      if (local) this.hands.reach("press", this.panel.button(delta || this.panel.aim(this.camera)));
      this.readings.set(t.id, action.value);
      return true;
    }
    let motion = this.doors.get(t.id);
    if (!motion) {
      if (!action.value) return false;
      const opened = t.open?.();
      if (!opened) return false;
      motion = { ...opened, fraction: 0, goal: 0, delay: 0 };
      this.doors.set(t.id, motion);
    }
    motion.goal = action.value;
    motion.delay = .42;
    if (local) this.hands.reach("door", motion.door.handle(this.camera.position));
    return true;
  }

  step(dt: number) {
    const moving = this.camera.position.distanceToSquared(this.previous) > 1e-7;
    this.previous.copy(this.camera.position);
    this.hands.step(this.camera, dt, moving);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.elapsed += dt;
    if (this.elapsed >= .09) {
      this.elapsed = 0;
      this.focus();
    }
    for (const [id, m] of this.doors) {
      if (m.delay > 0) {
        m.delay -= dt;
        continue;
      }
      if (m.goal === 0 && (this.targets.get(id)?.point.distanceTo(this.camera.position) ?? Infinity) < .72) continue;
      if (m.goal !== m.fraction) {
        m.fraction = THREE.MathUtils.clamp(m.fraction + (m.goal ? dt : -dt) / .52, 0, 1);
        m.door.step(THREE.MathUtils.smoothstep(m.fraction, 0, 1));
      }
      if (!m.fraction && !m.goal) {
        m.restore();
        this.doors.delete(id);
      }
    }
  }

  private showPanel(t: WalkTarget) {
    this.panel.show(this.camera, t.point, t.mark, this.readings.get(t.id) ?? 72);
  }

  show(visible: boolean) {
    this.hands.group.visible = visible;
    if (visible && this.target?.kind === "thermostat") this.showPanel(this.target);
    else this.panel.hide();
  }

  dispose() {
    window.removeEventListener("keydown", this.key);
    this.canvas.removeEventListener("mousedown", this.click, true);
    this.setTargets([]);
    this.panel.dispose();
    this.hands.dispose();
    this.report("");
  }
}

export type ResolveWalkDoor = (el: BimElement, elements: ModelState["elements"]) => WalkDoorSpec | null;

/** Reuse the displayed solids. Hidden or unmodelled fixtures get no controls. */
export function walkTargets(
  view: ModelState, solids: ReadonlyMap<string, readonly Solid[]>, resolve: ResolveWalkDoor,
  shown: (id: ElementId) => boolean, activate: (id: ElementId, spec: WalkDoorSpec, body: readonly Solid[]) => ReturnType<NonNullable<WalkTarget["open"]>>,
): WalkTarget[] {
  const result: WalkTarget[] = [];
  for (const opening of elementsOfKind(view.elements, "opening")) {
    if (opening.openingType !== "door") continue;
    const id = opening.id;
    const body = solids.get(id);
    if (!body || body.reduce((n, s) => n + (s.mesh?.prismEnds?.length ?? 0), 0) <= 3) continue;
    const spec = resolve(opening, view.elements);
    const main = body.find(s => s.mesh?.prismEnds?.length);
    if (!spec || !main) continue;
    const point = new THREE.Vector3(...main.center);
    if (spec.sectional) point.set(opening.position.x / 1000, point.y, -opening.position.y / 1000);
    point.y += Math.min(1.4, main.size[1] / 2) - main.size[1] / 2;
    let active = false;
    result.push({ id, kind: "door", mark: opening.mark, point, visible: () => active || shown(id),
      open() {
        const opened = activate(id, spec, body);
        if (!opened) return null;
        active = true;
        return { door: opened.door, restore() { active = false; opened.restore(); } };
      } });
  }
  for (const part of elementsOfKind(view.elements, "part")) {
    const type = view.elements[part.typeId];
    if (type?.kind !== "part_type" || !/\bthermostat\b/i.test([part.typeId, type.definition.familyName, type.definition.typeName].join(" "))) continue;
    const solid = solids.get(part.id)?.[0];
    if (solid) result.push({ id: part.id, kind: "thermostat", mark: part.mark || "Thermostat",
      point: new THREE.Vector3(...solid.center), visible: () => shown(part.id) });
  }
  return result;
}
