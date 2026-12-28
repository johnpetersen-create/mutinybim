import { changesBetween, elementsOfKind, type ElementChange } from "../store";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { Listed, ReadIndex, withElementReads } from "../elements/reads";
import type { PartInteraction } from "../part-model/interactions";
import { driveOf, DRIVE_USE_ID } from "../part-model/drive";
import { playInteractions } from "../part-model/play";
import type { PartTypeDefinition } from "../parts";
import { asElementId, type BimElement, type ModelState, type PartInstance, type Vec2 } from "../types";
import { followsSetting, rideSettings, withUseSettings } from "./settings";

/**
 * What a person can use while walking through a model, whatever it is and
 * whichever add-on knows about it. A usable is a part's interaction
 * (part-model/interactions.ts) with what only code can add: where to aim at
 * something with no bodies of its own, and links worked out from the element.
 *
 * It comes from one of two places. A part type says what its parts do
 * (`interactions`), and that stands. For everything else an add-on answers
 * through `kernel.usable_source`. An element's own `use.*` values
 * (settings.ts) then change what either one gave.
 */
export interface Usable extends PartInteraction {
  /** How it is aimed at. Absent: a person looks straight at its bodies. */
  readonly aim?: UseAim;
  /** The signal it sends when it is used, in place of what its `signal` parameter holds. */
  readonly link?: string;
  /** The signal it also answers, besides being used. */
  readonly hears?: string;
  /** The node of the model's links it turns on and off (effects/uses.ts): found from `turns`, or worked out from the links. */
  readonly works?: { readonly node: string; readonly startsOff: boolean };
}

/** Aiming near something in place of straight at it. Lengths are millimetres. */
export interface UseAim {
  /** How far off the line of sight it may be. */
  readonly missMm: number;
  /** Where it is in plan. Absent: the middle of its drawing. */
  readonly at?: Vec2;
  /** A wide thing runs this far each way from the middle, along a unit direction in plan. */
  readonly span?: { readonly along: Vec2; readonly halfMm: number };
  /** How far its marker stands off the middle, toward the person. Absent: just clear of its drawing. */
  readonly standoffMm?: number;
}

type Elements = ModelState["elements"];

/** One add-on's answer to what people can use. It reads the model and never changes it. */
export interface UsableSourceRow {
  readonly id: string;
  readonly label: string;
  /** The kinds of element it answers for ("opening", "part", an add-on's own). */
  readonly kinds: readonly string[];
  /** The classes whose elements offer the `use.*` settings as fields, besides parts. */
  readonly classes?: readonly string[];
  /** What parts of this type do when the type doesn't say. Asked once a type. */
  ofType?(type: Extract<BimElement, { kind: "part_type" }>): readonly Usable[];
  /**
   * What this one element does. Look up the records it depends on by id: it
   * is asked again only when one of them changes. Listing every element
   * makes it depend on the whole model.
   */
  ofElement?(el: BimElement, elements: Elements): readonly Usable[];
  /**
   * Whether this placed part is put on `carrier`, one of this row's kinds, so
   * it goes along when that moves (ride.ts). Asked about parts near the
   * carrier when it starts to move, never about the whole model.
   */
  carries?(carrier: BimElement, part: PartInstance, elements: Elements): boolean;
}

/** Things people use while walking (v1). A part type's own interactions come first. */
export const USABLE_SOURCE_POINT = defineExtensionPoint<UsableSourceRow>({
  id: "kernel.usable_source",
  version: 1,
  label: "Things people use while walking",
  idOf: (row) => row.id,
});

/** Problems with usable source rows (pack conformance), in words. */
export function usableSourceRowProblems(rows: readonly UsableSourceRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.label.trim() ? [] : [`usable source ${row.id} has no label`]),
    ...(row.kinds.length > 0 ? [] : [`usable source ${row.id} names no element kinds`]),
    ...(typeof row.ofType === "function" || typeof row.ofElement === "function" ? [] : [`usable source ${row.id} needs ofType or ofElement`]),
    ...(typeof row.ofType === "function" && !row.kinds.includes("part") ? [`usable source ${row.id} has ofType, so its kinds include "part"`] : []),
  ]);
}

const NONE: readonly Usable[] = Object.freeze([]);

/** An add-on that fails says nothing about one element; it never stops a walk or a script. */
function asked(ask: () => readonly Usable[]): readonly Usable[] {
  try {
    return ask();
  } catch {
    return NONE;
  }
}

/** What a part type says its parts do. Getting on one that is driven is a use too, with no state to be in. */
function ownUses(def: PartTypeDefinition): readonly Usable[] {
  const uses = playInteractions(def);
  const drive = driveOf(def);
  return drive ? [...uses, { id: DRIVE_USE_ID, name: drive.name, trigger: "use" }] : uses;
}

function typeUses(type: BimElement | undefined, rows: readonly UsableSourceRow[]): readonly Usable[] {
  if (type?.kind !== "part_type") return NONE;
  const own = ownUses(type.definition);
  if (own.length > 0 || type.definition.interactions) return own;
  for (const row of rows) {
    const found = row.ofType && asked(() => row.ofType?.(type) ?? NONE);
    if (found && found.length > 0) return found;
  }
  return NONE;
}

/** What an element's type or its add-on says people do with it, before its own settings. */
function givenUses(el: BimElement, elements: Elements, rows: readonly UsableSourceRow[], ofType: (type: BimElement | undefined) => readonly Usable[]): readonly Usable[] {
  if (el.kind === "part") {
    const type = elements[el.typeId];
    const given = ofType(type);
    if (given.length > 0 || (type?.kind === "part_type" && type.definition.interactions)) return given;
  }
  for (const row of rows) {
    if (!row.ofElement || !row.kinds.includes(el.kind)) continue;
    const found = asked(() => row.ofElement?.(el, elements) ?? NONE);
    if (found.length > 0) return found;
  }
  return NONE;
}

const sourceRows = () => activePackSet().items(USABLE_SOURCE_POINT);

/** What people can do with one element. `settings` false leaves its own `use.*` values out. */
export function usablesOf(elements: Elements, id: string, settings = true): readonly Usable[] {
  const el = elements[asElementId(id)];
  if (!el) return NONE;
  const rows = sourceRows();
  const given = givenUses(el, elements, rows, (type) => typeUses(type, rows));
  return settings ? withUseSettings(given, el, elements) : given;
}

/** The kinds of element people can use anything on, with the add-ons in force. */
export function usableKinds(): ReadonlySet<string> {
  return new Set(["part", ...sourceRows().flatMap((row) => row.kinds)]);
}

interface Entry {
  readonly uses: readonly Usable[];
  /** What it says it goes along with (`use.rides_on`). */
  readonly on?: string;
  /** What it says it follows (`use.follows`). */
  readonly follows?: string;
}

/**
 * Everything people can use in a model, kept across edits. After an edit it
 * asks again only about elements that changed or that read something that
 * did, so an element nobody touched keeps the very same answer, and an edit
 * costs what it touched and not the size of the model.
 */
export class UsableIndex {
  private entries = new Map<string, Entry>();
  private elements: Elements | null = null;
  private packs: PackSet | null = null;
  private rows: readonly UsableSourceRow[] = [];
  private readers = new ReadIndex();
  private riders = new Listed();
  private triggered = new Listed();
  private follows = new Map<string, string>();
  /** What the model's links add to an element's uses (effects/uses.ts). */
  private readonly linked = new Map<string, readonly Usable[]>();
  /** Asked about since `takeAsked`. Null: every one. */
  private touched: Set<string> | null = null;
  private types = new WeakMap<BimElement, readonly Usable[]>();
  /** How many elements the last `read` had to ask about. */
  asked = 0;

  /** Read with the model's add-ons in force: switching one on or off asks again. */
  read(elements: Elements): void {
    const packs = activePackSet();
    if (elements === this.elements && packs === this.packs) return;
    this.asked = 0;
    const rows = packs.items(USABLE_SOURCE_POINT);
    this.packs = packs;
    const kinds = usableKinds();
    if (this.elements && rows.length === this.rows.length && rows.every((row, i) => row === this.rows[i])) this.follow(changesBetween(this.elements, elements), elements, kinds);
    else {
      this.rows = rows;
      this.entries = new Map();
      this.types = new WeakMap();
      this.readers = new ReadIndex();
      this.riders = new Listed();
      this.triggered = new Listed();
      this.follows = new Map();
      this.touched = null;
      for (const kind of kinds) for (const el of elementsOfKind(elements, kind as BimElement["kind"])) this.ask(el.id, el, elements);
    }
    this.elements = elements;
  }

  /** Ask again about what changed and what read it, and nothing else. */
  private follow(changes: readonly ElementChange[], elements: Elements, kinds: ReadonlySet<string>): void {
    const again = this.readers.touchedBy(changes);
    for (const { id } of changes) again.add(id);
    for (const id of again) {
      const el = elements[asElementId(id)];
      if (el && kinds.has(el.kind)) this.ask(id, el, elements);
      else {
        this.readers.put(id, null);
        this.put(id, null);
      }
    }
  }

  private put(id: string, entry: Entry | null): void {
    const before = this.entries.get(id);
    if (before) {
      if (before.on !== undefined) this.riders.remove(before.on, id);
      for (const { trigger } of before.uses) this.triggered.remove(trigger, id);
    }
    this.follows.delete(id);
    this.touched?.add(id);
    if (!entry) {
      this.entries.delete(id);
      return;
    }
    this.entries.set(id, entry);
    if (entry.on !== undefined) this.riders.add(entry.on, id);
    if (entry.follows !== undefined) this.follows.set(id, entry.follows);
    for (const { trigger } of entry.uses) this.triggered.add(trigger, id);
  }

  private ask(id: string, el: BimElement, elements: Elements): void {
    this.asked++;
    const { result, reads } = withElementReads(elements, (read) => {
      const given = givenUses(el, read, this.rows, (type) => {
        if (!type) return NONE;
        let known = this.types.get(type);
        if (!known) this.types.set(type, (known = typeUses(type, this.rows)));
        return known;
      });
      const on = el.kind === "part" ? rideSettings(el, read).on : undefined;
      const follows = followsSetting(el, read);
      return { uses: withUseSettings(given, el, read), ...(on !== undefined ? { on } : {}), ...(follows !== undefined ? { follows } : {}) };
    });
    this.readers.put(id, reads);
    this.put(id, result);
  }

  /** What people can do with this element: the same list until something it depends on changes. */
  usesOf(id: string): readonly Usable[] {
    return this.linked.get(id) ?? this.ownUsesOf(id);
  }

  /** The same without what the model's links add. */
  ownUsesOf(id: string): readonly Usable[] {
    return this.entries.get(id)?.uses ?? NONE;
  }

  /** Set or take away what the model's links say people can turn on and off at an element (effects/uses.ts). */
  link(id: string, uses: readonly Usable[] | null): void {
    if (uses) this.linked.set(id, uses);
    else this.linked.delete(id);
  }

  /** The elements asked about since this was last called, whose own uses may differ. Null: all of them. */
  takeAsked(): ReadonlySet<string> | null {
    const { touched } = this;
    this.touched = new Set();
    return touched;
  }

  /** What an element says it follows (`use.follows`). */
  followOf(id: string): string | undefined {
    return this.follows.get(id);
  }

  /** Elements that say what they follow. */
  following(): Iterable<string> {
    return this.follows.keys();
  }

  /** Elements with a use set off by one of these triggers. */
  withTrigger(...triggers: readonly string[]): Iterable<string> {
    return new Set(triggers.flatMap((trigger) => [...this.triggered.get(trigger)]));
  }

  /** Parts that name this element as what they go along with, wherever they are. */
  ridersOf(id: string): readonly string[] {
    return [...this.riders.get(id)];
  }

  /** Every element with something to use. */
  *ids(): Iterable<string> {
    for (const [id, { uses }] of this.entries) if (uses.length > 0) yield id;
    for (const id of this.linked.keys()) if (this.ownUsesOf(id).length === 0) yield id;
  }
}
