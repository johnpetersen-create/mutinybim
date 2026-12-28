/**
 * "Miswire a door": one made-up door, wired right, then one mistake at a time. Each mistake should raise
 * exactly one finding, and that finding should name the door. Made-up values only; the rating table here is
 * invented and is not compliance guidance.
 */
import { PackSet, runPackLint } from "@permitzip/bim-pack";
import { installedFirstPartyPacks, withPackSet } from "@permitzip/bim-pack/runtime";
import { ARCHITECTURE_ADDON } from "@permitzip/bim-first-party";
import { commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { OPENINGS_PACK } from "../src";

export const DOOR = "D-101";
const WALL = "W-101";
const SET = "HW-101";

const GOOD_SET = { closingDevice: "closer", latching: "positive_latch", holdOpen: "none", pairHardware: "none", handed: "RH" };

type Restraint = { readonly label: string; readonly release: "with_latch" | "separate" };
const saveSet = (fields: Partial<Record<keyof typeof GOOD_SET | "electrifiedLock" | "egressSide" | "mechanicalLock" | "closingLeaves", string>> & { readonly egressRestraints?: readonly Restraint[] }) => ({
  type: "save_catalog_entry",
  entry: { type: "openings.hardware_set", id: SET, name: "Closer, latch, right hand", ...GOOD_SET, ...fields },
  replaces: SET,
});
const setDoor = (values: Record<string, unknown>) => ({ type: "set_element_values", elementIds: [DOOR], values });
const setWall = (values: Record<string, unknown>) => ({ type: "set_element_values", elementIds: [WALL], values });

/** The door wired right: a 45 min exit door in a 1-hour wall serving 60 people, swinging the way they leave, closer, positive latch, right-hand set. */
const START: readonly unknown[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  {
    type: "save_catalog_entry",
    entry: {
      type: "openings.rating_table",
      id: "example-rating-table",
      slot: "openings.fire_rating_matrix",
      scope: "project",
      name: "Example rating table",
      columns: [
        { key: "wall_rating_hr", label: "Wall rating", unit: "h" },
        { key: "min_door_rating_hr", label: "Minimum door rating", unit: "h" },
      ],
      rows: [
        [1, 0.6],
        [2, 1.25],
      ],
      citation: { source: "Example values only; not compliance guidance" },
    },
  },
  {
    type: "save_catalog_entry",
    entry: {
      type: "openings.egress_table",
      id: "example-exit-table",
      slot: "openings.exit_door_matrix",
      scope: "project",
      name: "Example exit table",
      columns: [
        { key: "min_occupants", label: "From occupants", unit: "occ" },
        { key: "min_clear_width_mm", label: "Minimum clear width", unit: "mm" },
        { key: "swing_with_egress", label: "Must swing with egress (1 = yes)" },
      ],
      rows: [
        [1, 777, 0],
        [35, 888, 1],
        [140, 1666, 1],
      ],
      citation: { source: "Example values only; not compliance guidance" },
    },
  },
  { type: "create_element", elementId: WALL, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, values: { "arch.fire_resistance": 1 } },
  { type: "create_hosted", elementId: DOOR, kind: "opening", openingType: "door", mark: DOOR, hostId: WALL, s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 }, values: { "arch.fire_rating": "45 min", "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.door_handing": "RH", "openings.occupant_load": 60, "openings.egress_direction": "INWARD" } },
  { type: "save_catalog_entry", entry: { type: "openings.hardware_set", id: SET, name: "Closer, latch, right hand", ...GOOD_SET } },
  setDoor({ "openings.hardware_set": SET }),
];

export interface Mistake {
  /** What went wrong, in door words. */
  readonly what: string;
  /** The rule that should catch it. */
  readonly rule: string;
  readonly change: readonly unknown[];
}

export const MISTAKES: readonly Mistake[] = [
  { what: "The door's rating is dropped to 20 min, too low for its 1-hour wall", rule: "openings.door_rating_mismatch", change: [setDoor({ "arch.fire_rating": "20 min" })] },
  { what: "The closer is left off the hardware set", rule: "openings.rated_door_closer", change: [saveSet({ closingDevice: "none" })] },
  { what: "The latch is left off the hardware set", rule: "openings.rated_door_latching", change: [saveSet({ latching: "none" })] },
  { what: "The door becomes a pair, and its set closes only the active leaf", rule: "openings.rated_door_leaf_closing", change: [setDoor({ "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" }), saveSet({ pairHardware: "coordinator", closingLeaves: "active_leaf_only" })] },
  { what: "A mechanical hold-open goes on, with no fire or smoke release", rule: "openings.rated_door_hold_open", change: [saveSet({ holdOpen: "mechanical" })] },
  { what: "The door loses its hardware set", rule: "openings.hardware_set_missing", change: [setDoor({ "openings.hardware_set": null })] },
  { what: "The set is ordered left hand for a right-hand door", rule: "openings.hardware_handing_mismatch", change: [saveSet({ handed: "LH" })] },
  { what: "Flush bolts (pair hardware) go on a single leaf", rule: "openings.pair_hardware_on_single_leaf", change: [saveSet({ pairHardware: "flush_bolts" })] },
  { what: "The door becomes a pair, and its set has no pair hardware", rule: "openings.pair_hardware_missing", change: [setDoor({ "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" })] },
  { what: 'The rating is typed "45 mn", which doesn\'t read as a time', rule: "openings.door_rating_unreadable", change: [setDoor({ "arch.fire_rating": "45 mn" })] },
  { what: "The wall becomes 3-hour, and the rating table has no row for it", rule: "openings.rating_not_checked", change: [setWall({ "arch.fire_resistance": 3 })] },
  { what: "People leave the other way, so the door now swings against egress", rule: "openings.exit_swing_direction", change: [setDoor({ "openings.egress_direction": "OUTWARD" })] },
  { what: "The room grows to 150 people, too many for a single 900 mm leaf", rule: "openings.exit_clear_width", change: [setDoor({ "openings.occupant_load": 150 })] },
  { what: "Nobody says which way people leave", rule: "openings.exit_not_checked", change: [setDoor({ "openings.egress_direction": null })] },
  { what: "A fail-secure electrified lock goes on that holds the side people leave from", rule: "openings.egress_blocked", change: [saveSet({ electrifiedLock: "fail_secure", egressSide: "held_when_locked" })] },
  { what: "The set says its lock takes more than one operation to open", rule: "openings.egress_lock_operation", change: [saveSet({ mechanicalLock: "several_operations" })] },
  { what: "The set says its lock needs a key, a tool or special knowledge to open", rule: "openings.egress_lock_key", change: [saveSet({ mechanicalLock: "key_tool_or_knowledge" })] },
  { what: "A fail-safe electrified lock goes on that holds the side people leave from (a warning: releases aren't modelled)", rule: "openings.egress_held_fail_safe", change: [saveSet({ electrifiedLock: "fail_safe", egressSide: "held_when_locked" })] },
  { what: "The set lists a bolt beside the latch that opens separately, so getting out takes two operations", rule: "openings.egress_single_motion", change: [saveSet({ egressRestraints: [{ label: "bolt", release: "separate" }] })] },
  // An exit door whose swing the table checks would also say its swing can't be checked, so this door stops serving as one.
  { what: "The door stops serving as an exit, and its operation becomes USERDEFINED, which doesn't say how many leaves it has", rule: "openings.door_operation_not_checked", change: [setDoor({ "openings.occupant_load": null, "architecture.door_operation": "USERDEFINED" })] },
];

export interface Step {
  readonly what: string;
  readonly expected: string;
  readonly found: ReadonlyArray<{ readonly rule: string; readonly severity: string; readonly message: string }>;
}

function demoSet(): PackSet {
  // In a host (or a test) the Architecture add-on is already installed; run on its own, add it.
  return installedFirstPartyPacks().some((p) => p.manifest.id === "architecture") ? PackSet.create([OPENINGS_PACK]) : PackSet.create([ARCHITECTURE_ADDON, OPENINGS_PACK]);
}

function run(set: PackSet, model: ModelState, raws: readonly unknown[]): ModelState {
  return withPackSet(set, () =>
    withUpgradePolicy(() => true, () =>
      raws.reduce<ModelState>((m, raw) => {
        const res = executeCommand(m, commandSchema.parse(raw));
        if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
        return { ...res.model, revision: (m.revision + 1) as Revision };
      }, model),
    ),
  );
}

const openingsFindings = (set: PackSet, m: ModelState) =>
  runPackLint(m, set)
    .filter((f) => f.rule.startsWith("openings."))
    .map((f) => ({ rule: f.rule, severity: f.severity, message: f.message }));

/** The good door's findings (should be none), then one step per mistake, each from the good door. */
export function miswireDemo(): { readonly start: Step["found"]; readonly steps: readonly Step[] } {
  const set = demoSet();
  const empty: ModelState = { modelId: "openings-miswire-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const good = run(set, empty, START);
  return {
    start: openingsFindings(set, good),
    steps: MISTAKES.map((m) => ({ what: m.what, expected: m.rule, found: openingsFindings(set, run(set, good, m.change)) })),
  };
}

/** The demo as plain text. */
export function demoText(): string {
  const { start, steps } = miswireDemo();
  const out = [
    "Miswire a door: one mistake at a time, one finding each time.",
    `Door ${DOOR}: a 45 min exit door in a 1-hour wall, serving 60 people and swinging the way they leave,`,
    "with a closer, positive latching and a right-hand hardware set.",
    `Wired right, it raises ${start.length} findings.`,
    "",
  ];
  let ok = 0;
  steps.forEach((s, i) => {
    const pass = s.found.length === 1 && s.found[0]!.rule === s.expected && s.found[0]!.message.includes(DOOR);
    if (pass) ok++;
    out.push(`${i + 1}. ${s.what}.`);
    for (const f of s.found) out.push(`   [${f.severity}] ${f.rule}`, `   ${f.message}`);
    if (s.found.length === 0) out.push("   (no finding)");
    out.push(`   ${pass ? "OK: exactly one finding, naming the door" : `NOT OK: expected only ${s.expected}`}`, "");
  });
  out.push(`${ok} of ${steps.length} mistakes were each caught by exactly one check.`);
  return out.join("\n");
}
