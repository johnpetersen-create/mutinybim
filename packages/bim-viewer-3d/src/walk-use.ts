import * as THREE from "three";
import type { Solid } from "./native-geometry";
import { asElementId, PartPlay, STILL_MOVER, useFraction, usePrompt, useStep, walkActionLabel, type ElementId, type ParamValue, type Usable, type UseState, type UseOrder, type OrderedUse, WALK_LETTERS, WALK_LOCKED } from "@permitzip/bim-kernel";
import { MAX_WALK_STATES, walkUseMessage, type WalkState } from "@permitzip/bim-sync";
import type { WalkInteraction, WalkPose } from "./walk-together";
import { WalkHands } from "./walk-hands";
import { HAND_LEAD_SECONDS, holdSeconds, touch } from "./walk-hold";
import { isTyping } from "./walk-keys";
import type { WalkMover, WalkMoverMotion, WalkReadout } from "./walk-mover-point";
import { builtinMover, moverFor, OWN_JOINTS, plainUse } from "./walk-movers";
import type { WalkDriving, WalkPartUse, WalkPrompt } from "./walk-play";
import type { HandHold, Held } from "./walk-grip";
import { nearestWalkPoint, NOTICE_M, WalkMarkers, WalkNear, type WalkUsable } from "./walk-near";
import { WalkWrist, type WristHost } from "./walk-wrist";

const USE_CODE = `Key${WALK_LETTERS.up}`;

export interface WalkTarget extends WalkUsable {
  id: ElementId;
  /** What draws it moving, a mover's id. A "part" is drawn by its own joints and aimed at body by body (`WalkParts`); here it only gets its marker. */
  kind: string;
  /** That mover, found with the model's add-ons in force. Absent: one of the viewer's own. */
  mover?: WalkMover;
  mark: string;
  /** What is drawn moving when a person uses it. Absent: whatever its mover is plainly for. */
  use?: Usable;
  /** Everything a person can do here by looking at it, one of them at a time. Absent: `use`. */
  choices?: readonly Usable[];
  /** How far off its point a person may look, when it is bigger than its uses say (mm). */
  missMm?: number;
  /** Why it can't be moved here, in words. */
  problem?: string;
  /** Whether another element is this one's own frame or hardware, so it is never in the way of it. */
  owns?: (solids: readonly Solid[]) => boolean;
  open?: () => { door: Omit<WalkMoverMotion, "dispose">; restore: () => void } | null;
}

/** How long a finger stays on a key or a plain spot. */
const PRESS_SECONDS = 0.38;
const WAITING_FOR_HISTORY = "Waiting for shared controls";

type Motion = NonNullable<ReturnType<NonNullable<WalkTarget["open"]>>>;

/** Things a person aims at body by body (walk-play.ts). What the walker looks straight at comes first. */
export interface WalkParts {
  /** Where everything people used stands, asked each time: it is a new one when they start over. Absent: this keeps its own. */
  readonly play?: PartPlay;
  facing(): WalkPrompt | null;
  /** Use what the walker faces; `delta` turns a level that many steps. */
  use(delta?: number, order?: UseOrder): WalkPartUse | null;
  /** Game rounds have an independent reset protocol. Until ordered epochs are shared, leave those uses on their old path. */
  ordered?(): boolean;
  historyReady?(): boolean;
  /** What they are at the wheel of. A click there is a look round, not a way off. */
  driving?(): string | null;
  /** They drove or carried it off, so it is not where the model has it. */
  moved?(id: string): boolean;
  /** Whether a game keeps this from their hand now. `tried`: they pressed the key, so say why. */
  locked?(id: string, useId: string, tried: boolean): boolean;
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3, reached?: readonly UseState[], connection?: string, order?: UseOrder): boolean;
  /** What the model's links say about something: "No power", and what a call from it runs. */
  readonly links?: { readonly reading: boolean; without(id: string): string | null; called(use: Usable): string };
  /** What each hand holds on to for now: a wheel, two rungs. */
  holding?(): Held | null;
  /** What a finger on a wall asks of the walk. Absent: walls aren't touched. */
  readonly wrist?: WristHost;
}

const REACH = 2.4;
const NOTHING: Held = [null, null];

const moverOf = (t: WalkTarget): WalkMover | undefined => t.mover ?? builtinMover(t.kind);
const useOf = (t: WalkTarget): Usable | undefined => t.use ?? plainUse(t.kind);
/** What a person can do at it. A thing only a signal works has none, so no key and no marker. */
function choicesOf(t: WalkTarget): readonly Usable[] {
  if (t.choices) return t.choices;
  const use = useOf(t);
  return use?.trigger === "use" ? [use] : [];
}
const byHand = (t: WalkTarget) => t.kind === OWN_JOINTS || choicesOf(t).length > 0;

type SightLine = (target: WalkTarget, at: THREE.Vector3) => boolean;

// Look across the real width of a wide door. Keep both the reach limit and the
// occlusion ray on the aimed section, never the center behind a different wall.
function aimedPoint(t: WalkTarget, eye: THREE.Vector3, forward: THREE.Vector3, out: THREE.Vector3) {
  if (!t.span) return t.point;
  const { along, half } = t.span;
  const normal = out.set(-along.z, 0, along.x);
  const speed = forward.dot(normal);
  if (Math.abs(speed) < 1e-6) return;
  const depth = (t.point.dot(normal) - eye.dot(normal)) / speed;
  if (depth <= 0) return;
  const across = out.subVectors(eye, t.point).addScaledVector(forward, depth).dot(along);
  if (Math.abs(across) > half) return;
  return out.copy(t.point).addScaledVector(along, across);
}

// Use a small aim tolerance for wall controls. Check occlusion only after narrowing
// to nearby targets. Floors above and below must never share a control.
export function findWalkTarget(targets: Iterable<WalkTarget>, camera: THREE.PerspectiveCamera, clear: SightLine, readyAt?: THREE.Vector3) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const offset = new THREE.Vector3();
  const aim = new THREE.Vector3();
  let score = Infinity;
  let best: WalkTarget | undefined;
  for (const t of targets) {
    if (t.kind === OWN_JOINTS || !byHand(t)) continue;
    const at = aimedPoint(t, camera.position, forward, aim);
    if (!at) continue;
    offset.subVectors(at, camera.position);
    const distance = offset.length();
    if (distance > REACH || Math.abs(offset.y) > 1.45) continue;
    const depth = forward.dot(offset);
    if (depth < .08) continue;
    const miss = offset.addScaledVector(forward, -depth).length();
    if (miss > Math.max(t.missMm ?? 0, choicesOf(t)[0]?.aim?.missMm ?? 0) / 1000) continue;
    const cost = miss + distance * .08;
    if (cost < score && t.visible() && clear(t, at)) {
      readyAt?.copy(at);
      best = t;
      score = cost;
    }
  }
  return best;
}

/** Walk-only simulation. No command or model changes. */
export class WalkUse {
  readonly hands: WalkHands;
  /** The wall under their finger, and how thick it is. */
  readonly wrist: WalkWrist | null;
  private readonly readouts = new Map<WalkMover, WalkReadout>();
  /** The drawings taken over while they are away from where the model has them. */
  private readonly motions = new Map<string, Motion>();
  private targets = new WalkNear<WalkTarget>();
  private readonly markers: WalkMarkers;
  private readonly own?: PartPlay;
  private target?: WalkTarget;
  /** Which of a target's choices the walker has picked, by its id. */
  private readonly picked = new Map<string, string>();
  /** Greetings can arrive before a panel has its handles. Keep at most one greeting's worth. */
  private readonly waiting = new Map<string, UseState>();
  /** The one thing the use key works now. */
  private ready?: string;
  private readonly readyAt = new THREE.Vector3();
  private readonly nearest = new THREE.Vector3();
  private sent = 0;
  private readonly origin = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private orderedAt = 0;
  private orderedReset = false;
  private readonly queued: WalkInteraction[] = [];
  private order(): UseOrder {
    this.orderedAt = Math.max(Date.now(), this.orderedAt + 1);
    return { at: this.orderedAt, origin: this.origin, seq: this.sent + 1, eye: [this.camera.position.x, this.camera.position.y, this.camera.position.z] };
  }

  /** Only the new ordered path queues: legacy actions preserve their behavior. */
  takePending(): WalkInteraction | undefined { return this.queued.shift() ?? this.pending; }
  private elapsed = 0;
  private cooldown = 0;
  private hint = JSON.stringify(["", false, null]);
  /** The hint on screen offers the use key. */
  private offered = false;
  /** Suspended while Walk navigation is paused (e.g. Live Edit), keeping ordinary door/light interactions separate. */
  private paused = false;
  /** A reading or target changed, so the panel in front of the walker did too. */
  private changed = false;
  private previous = new THREE.Vector3();
  pending?: WalkInteraction;

  constructor(
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private canvas: HTMLCanvasElement,
    private clear: SightLine,
    /** What to show the walker, and whether the use key does anything about it. */
    private report: (message: string, usable: boolean, driving?: WalkDriving) => void,
    private parts?: WalkParts,
    actorId?: string,
  ) {
    this.hands = new WalkHands(scene, actorId);
    this.hands.group.visible = false;
    this.wrist = parts?.wrist ? new WalkWrist(scene, parts.wrist) : null;
    this.markers = new WalkMarkers(scene);
    this.markers.root.visible = false;
    this.previous.copy(camera.position);
    if (!parts?.play) {
      this.own = new PartPlay((id) => {
        const t = this.targets.get(id);
        const use = t && useOf(t);
        return use ? { uses: [use], values: {} } : null;
      }, () => []);
    }
    window.addEventListener("keydown", this.key);
    canvas.addEventListener("mousedown", this.click, true);
  }

  private get play(): PartPlay {
    const play = this.parts?.play ?? this.own;
    if (!play) throw new Error("A walk keeps its play from start to end");
    return play;
  }

  setTargets(targets: WalkTarget[]) {
    for (const motion of this.motions.values()) motion.restore();
    this.motions.clear();
    this.target = undefined;
    this.targets = new WalkNear(targets);
    this.markers.notice([], this.camera.position);
    this.elapsed = 1;
    // Drawn again after an edit: what was open still is.
    if (targets.length > 0) for (const id of this.play.usedIds()) if (!this.play.atHome(id)) this.move(id, this.play.valuesOf(id));
    this.hands.redrawn();
  }

  /** Everything stands where the model has it again, because its play started over: give the drawings back. */
  disableOrdered(): void {
    this.orderedReset = true;
    this.queued.length = 0;
    if (this.pending?.order) this.pending = undefined;
  }

  /** Compatibility fallback is not a game reset. Keep the most recent
   * pending press (the old transport sent just one) and the current play. */
  fallbackOrdered(): void {
    this.orderedReset = true;
    this.play.stopOrdering();
    this.queued.length = 0;
    if (this.pending?.order) {
      const { order: _order, ...legacy } = this.pending;
      this.pending = legacy;
    }
  }

  startOver() {
    this.disableOrdered();
    this.pending = undefined;
    this.waiting.clear();
    for (const motion of this.motions.values()) motion.restore();
    this.motions.clear();
    this.changed = true;
  }

  /** What can be done at these changed, and nothing else did. */
  relink(ids: Iterable<string>, targets: readonly WalkTarget[]) {
    const linked = this.waiting.size > 0 ? new Set(ids) : null;
    for (const id of linked ?? ids) {
      this.motions.get(id)?.restore();
      this.motions.delete(id);
      this.targets.remove(id);
    }
    for (const t of targets) {
      this.targets.put(t);
      if (!this.play.atHome(t.id)) this.move(t.id, this.play.valuesOf(t.id));
    }
    if (linked) for (const [key, state] of this.waiting) {
      if (!linked.has(state.element)) continue;
      this.waiting.delete(key);
      // As on arrival, place only if no one has worked this use here in the meantime.
      if (!this.targets.get(state.element)?.problem) this.play.place(state);
    }
    this.elapsed = 1;
  }

  private chosen(t: WalkTarget): Usable | undefined {
    const choices = choicesOf(t);
    return choices.find((use) => use.id === this.picked.get(t.id)) ?? choices[0];
  }

  private say(t: WalkTarget, use: Usable): string {
    const { links } = this.parts ?? {};
    const without = links?.without(t.id);
    if (without && !this.play.able(t.id, use)) return `${without} · ${use.name}`;
    return [
      usePrompt(use, this.play.valueOf(t.id, use), t.mark),
      use.mover === STILL_MOVER ? t.mark : "",
      links?.called(use), without, choicesOf(t).length > 1 && !use.level ? "− / + to choose" : "",
    ].filter(Boolean).join(" · ");
  }

  private waitingForHistory(id: string): boolean {
    return !this.orderedReset && this.parts?.ordered?.() === true && this.play.canOrder(id) && this.parts.historyReady?.() === false;
  }

  private focus() {
    const part = this.parts?.facing();
    const before = this.target;
    this.target = part ? undefined : findWalkTarget(this.targets.within(this.camera.position, REACH), this.camera, this.clear, this.readyAt);
    const t = this.target;
    const use = t && this.chosen(t);
    this.ready = part?.partId ?? t?.id;
    if (t !== before) this.changed = true;
    const problem = this.targets.get(this.ready ?? "")?.problem;
    const waiting = part !== null && part !== undefined && !problem && this.waitingForHistory(part.partId);
    const message = problem ? problem
      : waiting ? WAITING_FOR_HISTORY
      : part ? part.text ?? walkActionLabel(part.action, part.name)
      : t && use && this.parts?.locked?.(t.id, use.id, false) ? `${WALK_LOCKED} · ${t.mark.trim() || use.name}`
      : t && use ? this.say(t, use) : "";
    const usable = message !== "" && !problem && !waiting && !part?.idle && (!t || !use || this.play.able(t.id, use));
    this.showHint(message, usable, problem || waiting ? undefined : part?.driving);
  }

  private showHint(message: string, usable: boolean, driving?: WalkDriving) {
    const hint = JSON.stringify([message, usable, driving ?? null]);
    if (hint !== this.hint) {
      this.hint = hint;
      this.offered = usable;
      if (driving) this.report(message, usable, driving);
      else this.report(message, usable);
    }
  }

  /** Pause or resume ordinary Walk use interactions (doors, lights, thermostats). */
  setPaused(paused: boolean): void {
    const next = Boolean(paused);
    if (next === this.paused) return;
    this.paused = next;
    if (next) {
      this.target = undefined;
      this.ready = undefined;
      this.showHint("", false);
      this.markers.root.visible = false;
      this.wrist?.hide();
    } else {
      this.changed = true;
      this.elapsed = 1;
    }
  }

  /** Whether the walker is being told that the use key does something here, so it does nothing else. */
  offersUse(): boolean {
    return !this.paused && this.offered;
  }

  private key = (event: KeyboardEvent) => {
    if (this.paused || event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTyping(event.target)) return;
    const code = event.code;
    const delta = code === "Minus" || code === "NumpadSubtract" ? -1 : code === "Equal" || code === "NumpadAdd" ? 1 : 0;
    if ((code === USE_CODE || delta) && this.activate(delta)) event.preventDefault();
  };

  private click = (event: MouseEvent) => {
    if (this.paused || event.button !== 0 || document.pointerLockElement !== this.canvas || this.parts?.driving?.()) return;
    if (this.activate(0)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  private activate(delta: number): boolean {
    const faced = this.parts?.facing();
    if (faced && this.targets.get(faced.partId)?.problem) return false;
    if (faced && this.waitingForHistory(faced.partId)) {
      this.showHint(WAITING_FOR_HISTORY, false);
      return true;
    }
    const order = !this.orderedReset && this.parts?.ordered?.() ? this.order() : undefined;
    const used = order ? this.parts?.use(delta || undefined, order) : delta ? this.parts?.use(delta) : this.parts?.use();
    if (used) {
      const { prompt, state, hold, local, ordered } = used;
      if (local) return true;
      const mover = this.targets.get(prompt.partId);
      this.hands.take(hold ?? (mover && this.holdOf(mover)) ?? touch(prompt.at, this.camera.position, PRESS_SECONDS), this.camera);
      this.pending = walkUseMessage({ id: prompt.partId, use: prompt.interactionId, value: state, seq: ++this.sent }, !prompt.contributed, this.reached(prompt.partId, prompt.interactionId));
      if (ordered && order) {
        this.pending = { ...this.pending, order };
        this.queued.push(this.pending);
      }
      return true;
    }
    this.focus();
    const t = this.target;
    const use = t && this.chosen(t);
    if (!t || !use || t.problem) return false;
    if (delta && !use.level) return this.pick(t, use, delta);
    if (this.cooldown > 0 || this.parts?.locked?.(t.id, use.id, true)) return false;
    const readout = this.readout(t);
    if (readout) this.showReadout(t, readout);
    const step = delta || readout?.aim(this.camera) || 1;
    const to = useStep(use, this.play.valueOf(t.id, use), step);
    if (!this.apply(t, use, to, "used")) return false;
    this.hands.take(readout?.press(step, PRESS_SECONDS) ?? this.holdOf(t) ?? touch(this.surface(t), this.camera.position, PRESS_SECONDS), this.camera);
    // The same thing again only once it has arrived.
    this.cooldown = use.level ? .65 : Math.min(.98, (use.delaySeconds ?? 0) + (use.seconds ?? 0) + .04);
    this.pending = walkUseMessage({ id: t.id, use: use.id, value: to, seq: ++this.sent }, false, this.reached(t.id, use.id));
    return true;
  }

  /** Step to another of the things a person can do here. */
  private pick(t: WalkTarget, use: Usable, by: number): boolean {
    const choices = choicesOf(t);
    const next = choices[(choices.indexOf(use) + by + choices.length) % choices.length];
    if (!next || next === use) return false;
    this.picked.set(t.id, next.id);
    this.focus();
    return true;
  }

  /** Where a hand touches it: its point is the middle of its body, and one that stays still is touched just this side of that. */
  private surface(t: WalkTarget): THREE.Vector3 {
    const eye = this.camera.position;
    return t.kind === STILL_MOVER ? t.point.clone().lerp(eye, Math.min(1, .05 / t.point.distanceTo(eye))) : t.point;
  }

  /** What a mover says a hand holds while it is used. */
  private holdOf(t: WalkTarget): HandHold | null {
    const use = useOf(t);
    const motion = this.motions.get(t.id) ?? (t.problem || this.play.atHome(t.id) ? null : this.start(t));
    return (use && motion?.door.hold?.(this.camera.position, holdSeconds(use, HAND_LEAD_SECONDS))) ?? null;
  }

  receive(action: WalkInteraction, pose: WalkPose, connection?: string) {
    if (action.order && (this.orderedReset || !this.parts?.ordered?.())) return;
    const order = this.play.canOrder(action.id) ? action.order : undefined;
    if (order && order.at > Date.now() + 86400000) return;
    const eye = new THREE.Vector3(pose.x, pose.y + pose.eyeHeight, pose.z);
    const t = this.targets.get(action.id);
    // An older version sends what it was as `kind`: the same word the use has.
    const id = action.use ?? action.kind;
    const use = t && choicesOf(t).find((u) => u.id === id);
    const reached = action.reached?.map(({ id: element, use: reachedUse, value }) => ({ element, use: reachedUse, value }));
    if (order) {
      if (action.use !== undefined && this.parts?.receive(action.id, action.use, action.value, eye, reached, connection, order)) this.orderedAt = Math.max(this.orderedAt, order.at);
      return;
    }
    if (!t || !use?.aim || t.kind === OWN_JOINTS) {
      if (action.use !== undefined) this.parts?.receive(action.id, action.use, action.value, eye, reached, connection);
      return;
    }
    if (t.problem || !t.visible()) return;
    if (eye.distanceTo(nearestWalkPoint(t, eye, this.nearest)) > REACH + .5 || Math.abs(eye.y - t.point.y) > 1.6) return;
    this.apply(t, use, action.value, "peer", reached);
  }

  private reached(id: string, useId: string): WalkState[] {
    return this.play.reachedBy(id, useId).map(({ element, use, value }) => ({ id: element, use, value }));
  }

  /** Where everything stands, for someone who joins. */
  states(): WalkState[] {
    return this.play.states().map(({ element: id, use, value }) => ({ id, use, value, ...(this.play.hasOrdered(id) ? { ordered: true as const } : {}) }));
  }

  /** Someone who was here first says where things stand. What this walker already used stays as they left it. */
  join(states: readonly WalkState[]) {
    for (const { id: element, use, value, drive, ordered } of states) {
      if (drive || ordered || this.targets.get(element)?.problem) continue;
      const state = { element, use, value };
      if (this.play.place(state) || !this.parts?.links?.reading || this.waiting.size >= MAX_WALK_STATES) continue;
      if (this.play.stateOf(element, use) !== null || this.play.readingOf(element, use) !== null) continue;
      const key = JSON.stringify([element, use]);
      if (!this.waiting.has(key)) this.waiting.set(key, state);
    }
  }

  history(): WalkInteraction[] {
    if (this.orderedReset || !this.parts?.ordered?.()) return [];
    return this.play.orderedActions().map(({ element, use, value, order, reached, elapsedMs }) => ({
      ...walkUseMessage({id: element, use, value, seq: order.seq}, true, (reached ?? []).map((r) => ({id: r.element, use: r.use, value: r.value}))),
      order, ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    }));
  }

  joinHistory(history: readonly WalkInteraction[]): void {
    if (this.orderedReset || !this.parts?.ordered?.()) return;
    const journal: OrderedUse[] = [];
    for (const action of history) {
      if (!action.order || !action.use || action.order.at > Date.now() + 86400000 || this.targets.get(action.id)?.problem) continue;
      const reached = action.reached?.map((r) => ({ element: r.id, use: r.use, value: r.value }));
      const ordered: OrderedUse = {
        element: action.id, use: action.use, value: action.value, order: action.order, lead: HAND_LEAD_SECONDS,
        ...(reached ? { reached } : {}), ...(action.elapsedMs !== undefined ? { elapsedMs: action.elapsedMs } : {}),
      };
      journal.push(ordered);
    }
    this.orderedAt = Math.max(this.orderedAt, this.play.joinOrdered(journal));
  }

  private apply(t: WalkTarget, use: Usable, value: number, by: "used" | "peer", reached?: readonly UseState[]): boolean {
    // Play tells of the try, and moves nothing.
    if (!this.play.able(t.id, use)) return this.play.use(t.id, use.id, value, by);
    if (t.open && use.id === useOf(t)?.id && !this.motions.has(t.id)) {
      if (value === this.play.valueOf(t.id, use)) return false;
      if (!this.start(t)) return false;
    }
    this.changed = true;
    return this.play.use(t.id, use.id, value, by, reached, by === "used" ? HAND_LEAD_SECONDS : 0);
  }

  private start(t: WalkTarget): Motion | null {
    let motion: Motion | null = null;
    try {
      motion = t.open?.() ?? null;
    } catch {
      t.problem = `${t.mark || useOf(t)?.name || "This"} can't move here: drawing it failed`;
    }
    if (motion) this.motions.set(t.id, motion);
    return motion;
  }

  /** Draw one of these where play now has it. False when it is drawn some other way. */
  move(id: string, values: Readonly<Record<string, ParamValue>>): boolean {
    const t = this.targets.get(id);
    const use = t && useOf(t);
    if (!t?.open || !use || t.kind === OWN_JOINTS) return false;
    const motion = this.motions.get(id) ?? (t.problem ? null : this.start(t));
    if (!motion) return true;
    this.changed = true;
    let home = this.play.atHome(id);
    try {
      if (!home) motion.door.step(useFraction(use, values), values, this.play.leadOf(id));
    } catch {
      t.problem = `${t.mark || use.name} can't move here: drawing it failed`;
      home = true;
    }
    if (home) {
      this.motions.delete(id);
      motion.restore();
    }
    return true;
  }

  /** Whether any of these eyes is within this many millimetres; undefined for a thing that isn't aimed at from here. */
  near(id: string, mm: number, eyes: readonly THREE.Vector3[] = [this.camera.position]): boolean | undefined {
    const t = this.targets.get(id);
    if (!t || t.kind === STILL_MOVER || !useOf(t)?.aim) return undefined;
    return eyes.some((eye) => nearestWalkPoint(t, eye, this.nearest).distanceTo(eye) < mm / 1000);
  }

  /** Advance one frame. True when something drawn changed. */
  step(dt: number): boolean {
    if (this.paused) return false;
    // An unknown use after discovery must not take effect on a later edit.
    if (this.waiting.size && !this.parts?.links?.reading) this.waiting.clear();
    const moving = this.camera.position.distanceToSquared(this.previous) > 1e-7;
    this.previous.copy(this.camera.position);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.elapsed += dt;
    if (this.elapsed >= .09) {
      this.elapsed = 0;
      this.focus();
      const eye = this.camera.position;
      this.markers.notice(this.targets.within(eye, NOTICE_M).filter(t => byHand(t) && t.visible() && !this.parts?.moved?.(t.id)), eye);
    }
    if (this.markers.step(this.camera.position, this.ready, this.target?.span ? this.readyAt : undefined)) this.changed = true;
    if (this.own) for (const id of this.own.step(dt, (at, mm) => this.near(at, mm) ?? false).moved) this.move(id, this.own.valuesOf(id));
    for (const readout of this.readouts.values()) readout.step?.(dt);
    // Last, so a hand is on what it holds where that is in this frame.
    const held = this.parts?.holding?.() ?? null;
    if (this.wrist?.step(dt, this.camera, this.hands, held === null && this.ready === undefined)) this.changed = true;
    this.hands.keep(held ?? this.wrist?.holding() ?? NOTHING, this.camera);
    if (this.hands.step(this.camera, dt, moving) && (this.hands.isShown() || this.wrist?.text !== null)) this.changed = true;
    const { changed } = this;
    this.changed = false;
    return changed;
  }

  private readout(t: WalkTarget): WalkReadout | undefined {
    const mover = moverOf(t);
    const known = mover && this.readouts.get(mover);
    if (!mover || known) return known;
    const made = mover.readout?.(this.scene);
    if (made) this.readouts.set(mover, made);
    return made;
  }

  private showReadout(t: WalkTarget, readout: WalkReadout) {
    const use = useOf(t);
    if (!use) return;
    if (readout.show(this.camera, t.point, t.mark, this.play.valueOf(t.id, use)) === true) this.changed = true;
    const clear = readout.key?.();
    if (clear) this.markers.clearOf(clear);
  }

  /** Get what the hands are made of ready to draw, with the place's lights as they are now. */
  warm(renderer: THREE.WebGLRenderer, offscreen: boolean) {
    this.hands.warm(renderer, this.camera, offscreen, () => { this.changed = true; });
  }

  show(visible: boolean, skipRestingHands = false) {
    const active = visible && !this.paused;
    this.markers.root.visible = active;
    const t = active && !this.target?.problem ? this.target : undefined;
    const shown = t && this.readout(t);
    for (const readout of this.readouts.values()) if (readout !== shown) readout.hide();
    if (t && shown) this.showReadout(t, shown);
    if (active) this.wrist?.show(this.camera, this.hands);
    else this.wrist?.hide();
    // Skinning the two resting gloves alone submits over 60,000 triangles. Keep all
    // interactions and the wrist readout, even when a walk drops that decoration or hides hands.
    this.hands.group.visible = active && this.hands.isShown() && (!skipRestingHands || this.hands.busy() || this.wrist?.group.visible === true);
  }

  dispose() {
    window.removeEventListener("keydown", this.key);
    this.canvas.removeEventListener("mousedown", this.click, true);
    this.setTargets([]);
    for (const readout of this.readouts.values()) readout.dispose();
    this.readouts.clear();
    this.markers.dispose();
    this.wrist?.dispose();
    this.hands.dispose();
    this.report("", false);
  }
}

/** What the viewer lends to make targets from what is drawn. */
export interface WalkTargetHost {
  usesOf(id: string): readonly Usable[];
  /** An element's mark, "" without one. */
  markOf(id: string): string;
  solids(id: string): readonly Solid[] | undefined;
  shown(id: ElementId): boolean;
  /** Take the element's drawing over and have its mover draw it. */
  open(id: ElementId, use: Usable, solids: readonly Solid[], mover: WalkMover): Motion | null;
}

/** The bounds of a mesh in its own frame, once for every copy that shares its vertices. */
const meshBoxes = new WeakMap<Float32Array, THREE.Box3>();

/** A box round a solid, whichever way it is turned. A mesh may stand well away from the point it is placed by. */
function roundBox({ center, size: [length, height, width], yaw, mesh }: Solid): THREE.Box3 {
  const at = new THREE.Vector3(...center);
  if (mesh) {
    let own = meshBoxes.get(mesh.positions);
    if (!own) meshBoxes.set(mesh.positions, (own = new THREE.Box3().setFromArray(mesh.positions)));
    if (!own.isEmpty()) return own.clone().applyMatrix4(new THREE.Matrix4().makeRotationY(yaw)).translate(at);
  }
  const plan = Math.hypot(length, width);
  return new THREE.Box3().setFromCenterAndSize(at, new THREE.Vector3(plan, height, plan));
}

/** Everything drawn that people can use. Hidden or unmodelled things get no controls. Call it with the model's add-ons in force. */
export function walkTargets(ids: Iterable<string>, host: WalkTargetHost): WalkTarget[] {
  const result: WalkTarget[] = [];
  for (const each of ids) {
    const uses = host.usesOf(each);
    const solids = host.solids(each);
    if (!solids?.length) continue;
    const id = asElementId(each);
    // What it draws while it moves: one mover to an element, the first that is named. Any number can be thrown beside it.
    const use = uses.find(u => u.mover !== undefined && u.mover !== STILL_MOVER) ?? uses.find(u => u.mover !== undefined);
    const choices = uses.filter(u => u.trigger === "use" && u.mover !== undefined && (u === use || u.mover === STILL_MOVER));
    if (!use && !uses.some(u => u.trigger === "use")) continue;
    const { mover, why } = use ? moverFor(use) : { why: null };
    const body = mover?.body?.(solids, use?.how) || solids;
    if (mover?.body && body.length === 0) continue;
    const mark = host.markOf(each);
    const { at, span, standoffMm } = use?.aim ?? {};
    const box = new THREE.Box3();
    for (const solid of body) box.union(roundBox(solid));
    const point = box.getCenter(new THREE.Vector3());
    point.y = Math.min(point.y, box.min.y + 1.4);
    if (at) point.set(at.x / 1000, point.y, -at.y / 1000);
    let active = false;
    result.push({
      id, kind: use?.mover ?? OWN_JOINTS, mark: mark || (use?.level ? use.name : ""), point, ...(use ? { use, choices } : {}),
      ...(use?.mover === STILL_MOVER ? { missMm: (box.max.y - box.min.y) * 500 } : {}), ...(mover ? { mover } : {}),
      standoff: standoffMm === undefined ? (box.max.x - box.min.x) / 2 + .05 : standoffMm / 1000,
      span: span && { along: new THREE.Vector3(span.along.x, 0, -span.along.y).normalize(), half: span.halfMm / 1000 },
      visible: () => active || host.shown(id),
      ...(why ? { problem: `${mark || use?.name || "This"} can't move here: ${why}` } : {}),
      ...(use && mover?.owns ? { owns: mover.owns(use.how, body) } : {}),
      ...(use && mover?.start ? {
        open() {
          const moving = host.open(id, use, solids, mover);
          if (!moving) return null;
          active = true;
          return { door: moving.door, restore() { active = false; moving.restore(); } };
        },
      } : {}),
    });
  }
  return result;
}
