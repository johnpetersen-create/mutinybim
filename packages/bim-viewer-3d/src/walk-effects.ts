import { EffectIndex, EffectRun, type ModelState, type Usable, type UsableIndex } from "@permitzip/bim-kernel";
import { activePackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import type { EmitterState } from "./scene-lighting";

export interface WalkEffectsHost {
  /** Things started, stopped or lost what they work from. */
  changed(ids: ReadonlySet<string>): void;
  /** The links gave these other things to use, or took some away. */
  linked(ids: ReadonlySet<string>): void;
  /** What the walker is near, nearest first: its links are read before the rest. */
  near(): Iterable<string>;
  /** What an element is called on the drawings. */
  nameOf(id: string): string;
}

/** Nobody reads a longer list beside the use key. */
const MAX_CALLED = 3;
/** Where the walker is gets a look this often while links are read, in frames. */
const LOOK_EACH = 15;
/** Reading links takes this much of a frame at most, and a little more to put what it read to use. */
const FRAME_MS = 2;

function within(ms: number): () => boolean {
  let end = 0;
  return () => {
    const now = performance.now();
    end ||= now + ms;
    return now < end;
  };
}

/**
 * What is on and off in this walk (kernel effects/), and what to say and light
 * for it. What people throw is `PartPlay`'s to know; this only holds what
 * follows. Before a walk starts it reads nothing. A walk reads a little in
 * each frame, and once that is done a frame costs nothing.
 */
export class WalkEffects {
  private readonly index = new EffectIndex();
  private run: EffectRun | null = null;
  private elements: ModelState["elements"] | null = null;
  private packs: PackSet | null = null;
  private touched = false;
  private frames = 0;

  constructor(private readonly host: WalkEffectsHost) {}

  get started(): boolean {
    return this.run !== null;
  }

  /** A walk starts. Call it with the model's add-ons in force and `uses` read from the same model. `step` reads the links. */
  start(elements: ModelState["elements"], uses: UsableIndex): EffectRun {
    if (this.run) return this.run;
    this.change(elements, uses);
    const run = new EffectRun(this.index.graph);
    this.run = run;
    const change = (ids: ReadonlySet<string>) => {
      this.touched = true;
      this.host.changed(ids);
    };
    run.onChange(change);
    // A light whose switch the model draws off starts dark.
    const stopped = run.stopped();
    if (stopped.size > 0) change(stopped);
    return run;
  }

  /** The model may have changed: what people have thrown stays, on whatever is still there. Nothing when it hasn't, or nobody walks. */
  follow(elements: ModelState["elements"], uses: UsableIndex): void {
    if (!this.run || (elements === this.elements && activePackSet() === this.packs)) return;
    this.change(elements, uses);
  }

  private change(elements: ModelState["elements"], uses: UsableIndex): void {
    this.elements = elements;
    this.packs = activePackSet();
    this.index.change(elements, uses);
  }

  /** Whether links are still to be read for this walk. */
  get reading(): boolean {
    return this.run !== null && this.index.reading;
  }

  /** Whether what people can use at any of these is still to be read. The rest of a large model may take much longer. */
  readingAt(ids: Iterable<string>): boolean {
    return this.reading && [...ids].some((id) => !this.index.knows(id));
  }

  /** Read on, for as long as `more` says there is time. Call it with the model's add-ons in force. */
  step(more: () => boolean = within(FRAME_MS)): void {
    if (!this.run || !this.index.reading) return;
    if (this.frames++ % LOOK_EACH === 0) this.index.near(this.host.near());
    const edit = this.index.step(more);
    const linked = this.index.takeLinked();
    if (linked.size > 0) this.host.linked(linked);
    if (edit) this.run.follow(edit);
  }

  /** The walk is over: everything is back as the model has it. True when something had changed. */
  stop(): boolean {
    const { touched } = this;
    this.run = null;
    this.elements = null;
    this.touched = false;
    return touched;
  }

  /** "No power", or null while an element has what it works from. */
  without(id: string): string | null {
    return this.run?.without(id) ?? null;
  }

  light(id: string): EmitterState {
    const { run } = this;
    if (!run || run.isRunning(id) !== false) return "on";
    return run.isSupplied(id) ? "off" : "lost";
  }

  /** What a call for something to run reaches, and whether it does: "RTU-1: running". Empty for anything else. */
  called({ works }: Usable): string {
    const { run } = this;
    if (!run || !works?.startsOff) return "";
    return this.index.graph.reach(works.node).slice(0, MAX_CALLED).map((id) => `${this.host.nameOf(id)}: ${run.without(id) ?? (run.isRunning(id) ? "running" : "off")}`).join(" · ");
  }
}
