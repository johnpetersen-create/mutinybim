/**
 * Hardware-set records: one catalog record per set, keyed by its id. Doors name a set in their
 * "Hardware set (Openings)" field, by its id exactly as saved (letter case and spaces included); renaming a set
 * follows onto those doors and deleting one is refused while a door names it.
 */
import { catalogEntryOf, elementsOfKind, type BimElement, type CatalogEntryTypeRow, type CatalogEntryUse, type ElementId } from "@permitzip/bim-kernel";
import { z } from "zod";
import { HARDWARE_SET_KEY, HARDWARE_SET_PREFIX, HARDWARE_SET_TYPE } from "./ids";

export const CLOSING_DEVICES = ["none", "closer", "spring_hinge", "operator"] as const;
export const LATCHING = ["none", "positive_latch", "panic_hardware", "fire_exit_hardware"] as const;
export const HOLD_OPEN = ["none", "mechanical", "electromagnetic_released"] as const;
export const PAIR_HARDWARE = ["none", "flush_bolts", "coordinator", "vertical_rod_pair"] as const;
export const HANDED = ["non_handed", "LH", "RH", "LHR", "RHR"] as const;
/** OP-6: whether the set's lock is electrified, and if so what it does when it loses power. */
export const ELECTRIFIED_LOCKS = ["none", "fail_safe", "fail_secure"] as const;
/** OP-6: what an electrified lock does on the side people leave from. */
export const EGRESS_SIDES = ["free", "held_when_locked"] as const;
/**
 * Batch 7: a lock that isn't electrified, by how its egress side opens once it's locked. It has no fail state: a
 * fail state belongs only to an electrified lock.
 */
export const MECHANICAL_LOCKS = ["none", "one_operation", "several_operations", "key_tool_or_knowledge"] as const;
/** Batch 9: whether a pair's closing device closes each leaf or only the active one (ignored on a single leaf). */
export const CLOSING_LEAVES = ["each_leaf", "active_leaf_only"] as const;
/**
 * Batch 12: how a passive restraint on the egress side opens: with the latch's own motion (interconnected), or by an
 * operation of its own. A restraint is named by the designer's label only; no device list is kept.
 */
export const RESTRAINT_RELEASES = ["with_latch", "separate"] as const;
export const RESTRAINTS_MAX = 4;
const RESTRAINT_SCHEMA = z.object({ label: z.string().trim().min(1).max(24), release: z.enum(RESTRAINT_RELEASES) }).strict();

export const HARDWARE_SET_SCHEMA = z
  .object({
    type: z.literal(HARDWARE_SET_TYPE),
    /** The key: doors store it, and name the set only when their text is exactly this (batch 10). */
    id: z.string().trim().min(1).max(40),
    /** Display title. */
    name: z.string().trim().min(1).max(120),
    closingDevice: z.enum(CLOSING_DEVICES),
    latching: z.enum(LATCHING),
    holdOpen: z.enum(HOLD_OPEN),
    pairHardware: z.enum(PAIR_HARDWARE),
    handed: z.enum(HANDED),
    // OP-6: optional, so sets saved before OP-6 still read (absent means not electrified).
    electrifiedLock: z.enum(ELECTRIFIED_LOCKS).optional(),
    egressSide: z.enum(EGRESS_SIDES).optional(),
    // Batch 7: optional; absent means no lock that isn't electrified.
    mechanicalLock: z.enum(MECHANICAL_LOCKS).optional(),
    // Batch 9: optional; absent means the set doesn't say.
    closingLeaves: z.enum(CLOSING_LEAVES).optional(),
    // Batch 12: optional; the passive restraints on the egress side besides the latch (a bolt, a second lock), each
    // with how it opens. Absent means the set lists none.
    egressRestraints: z.array(RESTRAINT_SCHEMA).max(RESTRAINTS_MAX).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const electrified = s.electrifiedLock !== undefined && s.electrifiedLock !== "none";
    if (electrified && s.egressSide === undefined) ctx.addIssue({ code: "custom", path: ["egressSide"], message: "an electrified lock needs egressSide (free or held_when_locked)" });
    if (!electrified && s.egressSide !== undefined) ctx.addIssue({ code: "custom", path: ["egressSide"], message: "egressSide describes an electrified lock; set electrifiedLock to fail_safe or fail_secure, or leave egressSide out" });
    const restraints = s.egressRestraints ?? [];
    if (s.latching === "none" && restraints.some((r) => r.release === "with_latch")) ctx.addIssue({ code: "custom", path: ["egressRestraints"], message: "a restraint released with the latch needs latching; mark it separate, or set latching" });
    const seen = new Set<string>();
    for (const r of restraints) {
      const k = r.label.toLowerCase();
      if (seen.has(k)) ctx.addIssue({ code: "custom", path: ["egressRestraints"], message: `restraint "${r.label}" is listed twice; give each restraint its own label` });
      seen.add(k);
    }
  });

export type HardwareSetEntry = z.infer<typeof HARDWARE_SET_SCHEMA>;

/** Latching that opens the egress side with one push on a bar or pad. */
const PUSH_TO_EXIT: ReadonlySet<string> = new Set<(typeof LATCHING)[number]>(["panic_hardware", "fire_exit_hardware"]);

/**
 * Why a set contradicts itself, or null. Mike's idea #324: panic or fire exit hardware opens the egress side with one
 * push, so a set can't also say its lock needs a key, a tool or special knowledge on that side. Only that pair for now;
 * other contradictions (a hold-open with no closer, an electrified lock with no power) are not checked here.
 */
export function hardwareSetContradiction(s: Pick<HardwareSetEntry, "latching" | "mechanicalLock">): string | null {
  if (PUSH_TO_EXIT.has(s.latching) && s.mechanicalLock === "key_tool_or_knowledge") {
    const what = s.latching === "panic_hardware" ? "panic hardware" : "fire exit hardware";
    return `${what} opens the egress side with one push, but mechanicalLock says that side needs a key, a tool or special knowledge; set mechanicalLock to none or one_operation, or pick another latching`;
  }
  return null;
}

/**
 * The schema a set is saved with: the record's own schema, and a set that contradicts itself is refused. Doors and
 * rules read stored sets with `HARDWARE_SET_SCHEMA` alone, so a set saved before this check still reads, and the
 * egress rules still flag the doors that name it.
 */
export const HARDWARE_SET_SAVE_SCHEMA = HARDWARE_SET_SCHEMA.superRefine((s, ctx) => {
  const why = hardwareSetContradiction(s);
  if (why !== null) ctx.addIssue({ code: "custom", path: ["mechanicalLock"], message: why });
});

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "openings.hardware_set": HardwareSetEntry;
  }
}

type Elements = Readonly<Record<string, BimElement>>;

/** The set id a door names, read from the instance only; null when it names none. */
function namedSet(el: BimElement): string | null {
  if (el.kind !== "opening" || el.openingType !== "door") return null;
  const v = el.values?.[HARDWARE_SET_KEY];
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * The saved set's own id, as written in its record, for any spelling the kernel files under the same key; null when
 * no set is saved there.
 */
export function savedSetId(elements: Elements, name: string): string | null {
  const stored = catalogEntryOf(elements, HARDWARE_SET_TYPE, name);
  const id = stored ? Reflect.get(stored, "id") : undefined;
  return typeof id === "string" ? id : null;
}

/**
 * The doors that name the set filed under `key`. Batch 10: only doors whose text is the set's id exactly, so a
 * rename never attaches a door the checks reported as naming no saved set (spaces at its ends, or another letter
 * case), and such a door doesn't block deleting the set.
 */
function findUses(elements: Elements, key: string): readonly CatalogEntryUse[] {
  const id = savedSetId(elements, key);
  if (id === null) return [];
  const out: CatalogEntryUse[] = [];
  for (const el of elementsOfKind(elements, "opening")) {
    if (namedSet(el) === id) out.push({ id: el.id as ElementId, name: el.mark || el.id });
  }
  return out;
}

const field = (entry: object, name: string): string => {
  const v: unknown = Reflect.get(entry, name);
  return typeof v === "string" ? v : "";
};

export const HARDWARE_SET_ROW: CatalogEntryTypeRow = {
  type: HARDWARE_SET_TYPE,
  idPrefix: HARDWARE_SET_PREFIX,
  label: "Hardware set",
  schema: HARDWARE_SET_SAVE_SCHEMA,
  nameOf: (entry) => field(entry, "id"),
  summary: (entry) => `${field(entry, "id")} ${field(entry, "name")}`.trim(),
  references: {
    plural: "doors",
    find: findUses,
    rename: (el, name) => {
      if (namedSet(el) === null || el.kind !== "opening") return null;
      return { element: { ...el, values: { ...(el.values ?? {}), [HARDWARE_SET_KEY]: name } }, authored: { field: `values.${HARDWARE_SET_KEY}`, value: name } };
    },
  },
};
