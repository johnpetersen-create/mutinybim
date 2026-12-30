import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { USE_SETTING_PREFIX } from "../use/settings";
import type { BimElement, ModelState, ParamValue } from "../types";
import { OPENING_COMBINE_KEY, OPENING_CUT_KEYS, OPENING_PAST_TOP_KEY, OPENING_SHAPE_KEY, OPENING_SILL_KEY } from "../hosting/rows";
import { PLAY_VALUES_POINT, type PlayValuesRow } from "./face";

/** What the kernel's own kinds read: what a part or a run is made of, and how an opening is cut. */
const KERNEL_VALUES: ReadonlySet<string> = new Set(["host.side", OPENING_SILL_KEY, OPENING_SHAPE_KEY, OPENING_PAST_TOP_KEY, OPENING_COMBINE_KEY, ...Object.values(OPENING_CUT_KEYS), "material", "material_id", "pipeMaterial"]);

interface AddOnReads {
  readonly keys: ReadonlyMap<string, PlayValuesRow>;
  readonly scoped: readonly NonNullable<PlayValuesRow["forClass"]>[];
  readonly unseen: ReadonlySet<string>;
}

const readsOf = new WeakMap<PackSet, AddOnReads>();

/** What the add-ons in force say about their own values and records. */
function addOnReads(): AddOnReads {
  const packs = activePackSet();
  let reads = readsOf.get(packs);
  if (!reads) {
    const rows = packs.items(PLAY_VALUES_POINT);
    reads = { scoped: rows.flatMap((row) => row.forClass ? [row.forClass] : []), keys: new Map(rows.flatMap((row) => row.keys.map((key) => [key, row] as const))), unseen: new Set(rows.flatMap((row) => row.unseenKinds ?? [])) };
    readsOf.set(packs, reads);
  }
  return reads;
}

export function neverSeen(kind: string): boolean {
  return addOnReads().unseen.has(kind);
}

/** Whether a guest's walk reads the value kept under `key`: how it looks, how it is used, or one an add-on asks for. */
export function playValueKept(key: string): boolean {
  if (key.startsWith("material.") || key.startsWith(USE_SETTING_PREFIX) || KERNEL_VALUES.has(key)) return true;
  return addOnReads().keys.has(key);
}

export function playValues(values: Readonly<Record<string, ParamValue>>, own?: ReadonlySet<string>): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!own?.has(key) && !playValueKept(key)) continue;
    const row = addOnReads().keys.get(key);
    const said = row?.read ? row.read(key, value) : value;
    if (said !== null) out[key] = said;
  }
  return out;
}

/** A class may need values that would reveal project text on a different record or a part type. */
export function addClassValues(out: Record<string, ParamValue>, classId: string, el: BimElement, elements: ModelState["elements"]): void {
  for (const row of addOnReads().scoped) {
    if (row.classId !== classId) continue;
    const own = row.read(el, elements);
    for (const key of row.keys) if (Object.hasOwn(own, key) && own[key] !== undefined) out[key] = own[key];
  }
}
