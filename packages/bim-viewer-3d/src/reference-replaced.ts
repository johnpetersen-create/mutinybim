import { elementEntries, type BimElement, type ModelState } from "@permitzip/bim-kernel";

/**
 * Linked elements the open model already has its own element for. A
 * conversion ("Propose changes") lands each linked element as an element of
 * ours that remembers where it came from: `provenance.ifcGlobalId` with
 * `provenance.source`, the linked model version it was read from. While that
 * element is in the model and has a body to draw, the linked model's copy is
 * drawn under it, so the viewer hides the copy: nothing shows twice.
 *
 * Showing something twice is a smaller mistake than something vanishing, so
 * when in doubt the linked copy stays:
 *
 * - An element with no body (a footing with no thickness, a wall a window
 *   fills, a room) hides nothing. Whether a view, level, phase or work group
 *   shows the element doesn't count: those filters act on the element, and
 *   the linked copy staying hidden keeps them from bringing back doubles.
 * - A copy is hidden only in the link the element came from (`versionIds` of
 *   each link). A link that doesn't list its versions is matched by GlobalId,
 *   and only when exactly one such link has that GlobalId.
 *
 * Only what is in the model now counts: delete the converted element and the
 * linked one shows again; undo, and it hides again.
 */

/** Per linked version (`provenance.source`), the GlobalIds converted from it. */
export type ReplacedBySource = ReadonlyMap<string, ReadonlySet<string>>;

export const NO_REPLACED: ReplacedBySource = new Map();

/** The tie a converted element keeps to its linked source, or null. */
export function convertedFrom(el: BimElement): { readonly globalId: string; readonly source: string } | null {
  if ("deleted" in el && el.deleted) return null;
  const provenance: unknown = Reflect.get(el, "provenance");
  if (typeof provenance !== "object" || provenance === null) return null;
  const globalId: unknown = Reflect.get(provenance, "ifcGlobalId");
  const source: unknown = Reflect.get(provenance, "source");
  return typeof globalId === "string" && globalId !== "" && typeof source === "string" && source !== "" ? { globalId, source } : null;
}

/** The converted elements of `model` that have a body (`hasBody`), by the linked version they came from. */
export function replacedGlobalIds(model: ModelState, hasBody: (el: BimElement) => boolean): ReplacedBySource {
  const out = new Map<string, Set<string>>();
  for (const [, el] of elementEntries(model.elements)) {
    const tie = convertedFrom(el);
    if (!tie || !hasBody(el)) continue;
    let ids = out.get(tie.source);
    if (!ids) out.set(tie.source, (ids = new Set()));
    ids.add(tie.globalId);
  }
  return out;
}

/** The linked versions the open model has converted elements from (with or without a body), for words beside a link. */
export function convertedSources(model: ModelState): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [, el] of elementEntries(model.elements)) {
    const tie = convertedFrom(el);
    if (tie) out.add(tie.source);
  }
  return out;
}

export function sameReplaced(a: ReplacedBySource, b: ReplacedBySource): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [source, ids] of a) {
    const other = b.get(source);
    if (!other || other.size !== ids.size) return false;
    for (const id of ids) if (!other.has(id)) return false;
  }
  return true;
}

/** What one linked model offers for matching: its versions (absent: it doesn't say) and a GlobalId lookup. */
export interface ReplacedTarget<K> {
  readonly key: K;
  readonly versionIds?: readonly string[];
  lookup(globalIds: string[]): Promise<ReadonlyMap<string, number>>;
}

/**
 * Which items to hide in each linked model. A source version is matched to
 * the links that list it; when none lists it, to the links that list no
 * versions. Within those, a GlobalId is hidden only where exactly one of them
 * has it (two copies of one house stay whole).
 */
export async function replacedItems<K>(wanted: ReplacedBySource, targets: readonly ReplacedTarget<K>[]): Promise<Map<K, number[]>> {
  const out = new Map<K, number[]>();
  if (wanted.size === 0) return out;
  const listing = new Map<string, ReplacedTarget<K>[]>();
  const silent: ReplacedTarget<K>[] = [];
  for (const t of targets) {
    if (!t.versionIds) silent.push(t);
    else for (const v of t.versionIds) (listing.get(v) ?? listing.set(v, []).get(v)!).push(t);
  }
  const candidates = (source: string) => listing.get(source) ?? silent;
  const asked = new Map<ReplacedTarget<K>, Set<string>>();
  for (const [source, ids] of wanted) {
    for (const t of candidates(source)) {
      const set = asked.get(t) ?? asked.set(t, new Set()).get(t)!;
      for (const id of ids) set.add(id);
    }
  }
  const found = new Map<ReplacedTarget<K>, ReadonlyMap<string, number>>();
  for (const [t, ids] of asked) found.set(t, await t.lookup([...ids]));
  const hide = new Map<ReplacedTarget<K>, Set<number>>();
  for (const [source, ids] of wanted) {
    const cands = candidates(source);
    for (const id of ids) {
      let hit: ReplacedTarget<K> | null = null;
      let hits = 0;
      for (const t of cands) {
        if (found.get(t)?.has(id)) {
          hit = t;
          hits++;
        }
      }
      if (hits !== 1 || !hit) continue;
      const local = found.get(hit)!.get(id)!;
      (hide.get(hit) ?? hide.set(hit, new Set()).get(hit)!).add(local);
    }
  }
  for (const [t, ids] of hide) out.set(t.key, [...ids]);
  return out;
}

/** Fragments' item reader, narrowed to what following "is made of" needs. */
export type PartsReader = (ids: number[], config: {
  readonly attributesDefault: boolean;
  readonly relationsDefault: { readonly attributes: boolean; readonly relations: boolean };
  readonly relations: Record<string, { readonly attributes: boolean; readonly relations: boolean }>;
}) => Promise<ReadonlyArray<Record<string, unknown>>>;

const PARTS_QUERY = {
  attributesDefault: true,
  relationsDefault: { attributes: false, relations: false },
  relations: { IsDecomposedBy: { attributes: true, relations: false } },
} as const;

const SLABS = ["IFCSLAB", "IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE"] as const;
/**
 * The parts a converted whole stands for, by the whole's IFC class: what the
 * IFC import builds it from. A stair is built from its flights and the landing
 * between them (a landing at its top or foot comes in on its own, by its own
 * id); a roof with no body of its own only from slabs (it isn't converted when
 * any part is something else). Railings, stringers, beams and the parts of any
 * other whole (a curtain wall, an assembly) don't come in with it, so they stay.
 */
const STANDS_FOR: Readonly<Record<string, ReadonlySet<string>>> = {
  IFCSTAIR: new Set(["IFCSTAIRFLIGHT", ...SLABS]),
  IFCROOF: new Set(SLABS),
};

function attributeValue(item: unknown, key: string): unknown {
  if (typeof item !== "object" || item === null) return undefined;
  const attr: unknown = Reflect.get(item, key);
  return typeof attr === "object" && attr !== null ? Reflect.get(attr, "value") : undefined;
}

function localIdOf(item: unknown): number | null {
  const value = attributeValue(item, "_localId");
  return typeof value === "number" ? value : null;
}

function categoryOf(item: unknown): string {
  const value = attributeValue(item, "_category");
  return typeof value === "string" ? value.toUpperCase() : "";
}

/**
 * The parts a converted stair or roof stands for (IfcRelAggregates, which
 * Fragments keeps as `IsDecomposedBy`): the whole carries only its own
 * GlobalId, while its flights, landings and slabs draw under it. Only those
 * kinds of part are hidden, one level down; a part that converted as an
 * element of its own is hidden by its own id. Nothing else is followed, so a
 * room never hides what is in it.
 */
export async function decomposedParts(read: PartsReader, ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const own = new Set(ids);
  const parts = new Set<number>();
  for (const item of await read([...ids], PARTS_QUERY)) {
    const takes = STANDS_FOR[categoryOf(item)];
    const children: unknown = item["IsDecomposedBy"];
    if (!takes || !Array.isArray(children)) continue;
    for (const child of children) {
      const id = localIdOf(child);
      if (id !== null && !own.has(id) && takes.has(categoryOf(child))) parts.add(id);
    }
  }
  return [...parts];
}
