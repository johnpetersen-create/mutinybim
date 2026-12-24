import type { ElementId } from "../types";
import { runningNode, type EffectEdit, type EffectGraph, type EffectItem } from "./graph";

const NOTHING: ReadonlySet<ElementId> = new Set();
const NONE = new Map<never, never>();

/**
 * What is on and what is off in one walk, starting from how the model is drawn.
 * It writes no model. It holds only what differs from the model as it stands,
 * so starting costs nothing, and a change visits only what follows from it.
 */
export class EffectRun {
  private readonly now = new Map<EffectItem, boolean>();
  /** Nodes someone has set themselves, by id, so they survive an edit to the model. */
  private readonly set = new Map<string, boolean>();
  private readonly listeners = new Set<(elementIds: ReadonlySet<string>) => void>();
  /** How many nodes the last change looked at. */
  visited = 0;

  constructor(private readonly graph: EffectGraph) {}

  /** Hear which elements a change reached. Returns what stops it. */
  onChange(listener: (elementIds: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Whether a node is on. One the graph doesn't have is on. */
  isOn(nodeId: string): boolean {
    const item = this.graph.find(nodeId);
    return !item || this.at(item);
  }

  /** Whether what an element works from is on. True when the model states nothing for it. */
  isSupplied(elementId: string): boolean {
    return this.graph.suppliesOf(elementId).every(this.at);
  }

  /** Whether an element is running. Null when the model states nothing for it. */
  isRunning(elementId: string): boolean | null {
    return this.graph.has(elementId) ? this.isOn(runningNode(elementId)) : null;
  }

  /** What to tell a person about an element that isn't supplied; null when it is. */
  without(elementId: string): string | null {
    return this.isSupplied(elementId) ? null : this.graph.withoutOf(elementId);
  }

  /** The elements that aren't running, or have nothing to run from. */
  stopped(): ReadonlySet<ElementId> {
    const out = new Set<ElementId>();
    // Whatever isn't as the model has it, and what the model has off.
    for (const items of [this.now.keys(), this.graph.offAsDrawn()]) {
      for (const item of items) if (item.elementId !== undefined && !this.at(item) && this.graph.has(item.elementId)) out.add(item.elementId);
    }
    return out;
  }

  /** Turn a node on or off. Returns the elements that changed. */
  put(node: string, on: boolean): ReadonlySet<ElementId> {
    if (this.set.get(node) === on) return NOTHING;
    this.set.set(node, on);
    const item = this.graph.find(node);
    if (!item) return NOTHING;
    const turned = new Set<EffectItem>();
    const changed = new Set<ElementId>();
    const order = this.graph.inOrder([item]);
    this.visited = order.length;
    for (const next of order) {
      if (next !== item && !next.from.some((from) => turned.has(from))) continue;
      const { elementId } = next;
      if (this.work(next)) {
        turned.add(next);
        if (elementId !== undefined) changed.add(elementId);
      } else if (elementId !== undefined) {
        // Stopped either way, but it may have lost what it runs from, or have it back.
        const supplies = this.graph.suppliesOf(elementId);
        if (supplies.every(this.at) !== supplies.every((s) => this.at(s) !== turned.has(s))) changed.add(elementId);
      }
    }
    return this.tell(changed);
  }

  /** The model changed, and its graph with it: keep what people have set, on whatever still exists. */
  follow({ items, was, supplies, revealed }: EffectEdit): void {
    const order = this.graph.inOrder(items);
    const before = new Map(order.map((item) => [item, this.now.get(item) ?? was.get(item) ?? item.on]));
    const on = (item: EffectItem) => before.get(item) ?? this.at(item);
    this.visited = order.length;
    for (const item of order) this.work(item);
    const changed = new Set<ElementId>();
    for (const item of order) {
      const { elementId } = item;
      if (elementId === undefined || supplies.has(elementId)) continue;
      if (this.at(item) !== before.get(item) || this.isSupplied(elementId) !== this.graph.suppliesOf(elementId).every(on)) changed.add(elementId);
    }
    // One the model states nothing for any more is among them, and counts as running.
    const own = new Map([...items].map((item) => [item.id, item]));
    for (const [elementId, had] of supplies) {
      const item = own.get(runningNode(elementId)) ?? this.graph.find(runningNode(elementId));
      if ((item && this.at(item) !== on(item)) || this.isSupplied(elementId) !== had.every(on)) changed.add(elementId);
    }
    // One answered for at last was taken to be running, as if nothing were linked to it.
    for (const id of revealed) if (this.isRunning(id) === false || !this.isSupplied(id)) changed.add(id);
    this.tell(changed);
  }

  /** Put back everything anyone set, as the model has it. */
  startOver(): void {
    const items = new Set([...this.set.keys()].flatMap((id) => this.graph.find(id) ?? []));
    this.set.clear();
    this.follow({ items, was: NONE, supplies: NONE, revealed: NOTHING });
  }

  private tell(changed: Set<ElementId>): ReadonlySet<ElementId> {
    for (const id of changed) if (!this.graph.answers(id)) changed.delete(id);
    if (changed.size > 0) for (const listener of this.listeners) listener(changed);
    return changed;
  }

  /** Why an element isn't running: what is turned off above it, nearest first, by name. */
  because(elementId: string): string[] {
    const own = this.graph.find(runningNode(elementId));
    const seen = new Set(own ? [own] : []);
    const names = new Set<string>();
    for (const item of seen) {
      if (this.at(item)) continue;
      if (!this.left(item)) names.add(item.name);
      for (const from of item.from) seen.add(from);
    }
    return [...names];
  }

  private readonly at = (item: EffectItem): boolean => this.now.get(item) ?? item.on;

  /** Whether a node itself is left on, whatever it follows. */
  private left(item: EffectItem): boolean {
    return !item.stated || (this.set.get(item.id) ?? !item.leftOff);
  }

  /** Work a node out again. True when it turned. */
  private work(item: EffectItem): boolean {
    const was = this.at(item);
    const on = this.left(item) && this.graph.follows(item, this.at);
    if (on === item.on) this.now.delete(item);
    else this.now.set(item, on);
    return on !== was;
  }
}
