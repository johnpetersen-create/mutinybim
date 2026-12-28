/**
 * Batch 16: the add-on's Showcase sheet, for a host that loads the add-on by choice. It is a list of raw commands, so
 * the host parses and runs them with its own command schema after installing `OPENINGS_PACK` (and the Architecture
 * add-on, which owns walls and doors). Nothing here runs unless a host asks for it.
 *
 * The sheet shows three made-up doors in one 1-hour wall: a stair exit, an electrified office door and an exterior
 * door, each wired to the opening library and to a door hardware set, with the door hardware schedule on the sheet.
 * The office door is marked NR and the exterior door has no fire rating written, so their rating findings show the
 * two kinds of unrated door apart (idea 229).
 * Every table value is made up and is not compliance guidance. Batch 18: the example tables go into a model once, and
 * never beside a table the model already has (see `ShowcaseOptions.tables`). 0.9.0: a fourth door, on a short wall
 * of its own 14 m south (clear of the Showcase site), shows the plan-overlap warning: a base cabinet in its leaf swing,
 * and one just past its hinge that stays clear.
 */
import { catalogRecords, type BimElement, type CatalogEntryType } from "@permitzip/bim-kernel";
import { DOOR_SCHEDULE } from "./schedules";
import { EXIT_TABLE_TYPE, LIBRARY_KEYS, OCCUPANT_LOAD_KEY, RATING_TABLE_TYPE } from "./ids";

/** Where the sheet's walls and doors go, and the prefix of every id it creates. */
export interface ShowcaseOptions {
  /** The level the wall and doors go on. The host's own level; the commands don't create one. */
  readonly levelId: string;
  /** The wall's start point, in millimetres. Default 0, 0. */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Prefix for every id the commands create, and (when not the default) the mark of the sheet's and view's names. Default "op". */
  readonly idPrefix?: string;
  /**
   * Batch 18 (#437 review): whether the example rating and exit tables go in. "if_missing" (the default) adds each
   * one only when the model has no table of that type at all (a second Showcase, or the project's own tables, any
   * scope or stage), so a model never holds two applicable tables because of the Showcase; it needs `elements`.
   * "never" adds none.
   */
  readonly tables?: "if_missing" | "never";
  /** The elements of the model the commands will run in. Required when `tables` is "if_missing". */
  readonly elements?: Readonly<Record<string, BimElement>>;
}

/** The example tables' ids: one per model, whatever the prefix, so even a repeated save is the same record. */
export const OPENINGS_SHOWCASE_TABLE_IDS = { rating: "openings-showcase-rating-table", exit: "openings-showcase-exit-table" } as const;

/** The sheet's number and name. */
export const OPENINGS_SHOWCASE_SHEET = { number: "OP-101", name: "OPENINGS (OPT-IN ADD-ON): DOOR HARDWARE" } as const;

/** The doors on the sheet, by mark: what each shows. */
export const OPENINGS_SHOWCASE_DOORS = {
  "OP-1": "a 60 min stair exit door from the opening library, with a panic set: its holds and reviews",
  "OP-2": "an electrified acoustic office door with a reader, marked NR: the electrified and product reviews, and a rating finding that says it was marked not rated",
  "OP-3": "an exterior hollow-metal door whose weathering set's states are lost in the workbook: the not-checked finding, and a rating finding that says no rating is written",
  "OP-4": "a door whose leaf swing overlaps a base cabinet in plan (height not checked); a cabinet just past its hinge stays clear",
  "OP-5": "a 45 min rolling door in the same 1-hour wall: read by the same rating rule and schedule as the hinged doors (0.10.0)",
  "OP-6": "an exit door with the hardware of the working door on the Showcase's sheet G-455: its deadbolt draws with the latch, so one motion opens it (0.10.1)",
} as const;

const EXAMPLE = { source: "Example values only; not compliance guidance" } as const;

/**
 * The commands that add the Openings sheet. Run them, in order, in a pack set holding `OPENINGS_PACK` and Architecture.
 * Batch 18: every call returns new objects (the schedule definition and citations are copies), so editing the commands,
 * or the model they built, can't change the next call or `DOOR_SCHEDULE`.
 */
export function openingsShowcaseCommands(options: ShowcaseOptions): readonly Record<string, unknown>[] {
  const { levelId } = options;
  const mode = options.tables ?? "if_missing";
  if (mode === "if_missing" && options.elements === undefined) throw new Error('openingsShowcaseCommands: pass the model\'s elements, so the example tables go in only where the model has none, or tables: "never"');
  const has = (type: string) => options.elements !== undefined && catalogRecords({ elements: options.elements }, type as CatalogEntryType).length > 0;
  const wantRating = mode === "if_missing" && !has(RATING_TABLE_TYPE);
  const wantExit = mode === "if_missing" && !has(EXIT_TABLE_TYPE);
  const { x, y } = options.origin ?? { x: 0, y: 0 };
  const p = options.idPrefix ?? "op";
  const wall = `${p}-wall`;
  const swingWall = `${p}-wall-swing`;
  const cabinet = (id: string, cx: number, cy: number) => ({
    type: "create_element",
    elementId: `${p}-casework-${id}`,
    kind: "component",
    levelId,
    category: "casework",
    label: "base cabinet",
    placement: { kind: "point", position: { x: cx, y: cy }, rotationDeg: 0 },
    size: { widthMm: 600, depthMm: 600, heightMm: 900 },
  });
  const own = p === "op" ? "" : ` [${p}]`;
  const set = (id: string) => `${p}-hw-${id}`;
  const lib = (v: Record<string, string>) => Object.fromEntries(Object.entries(v).map(([k, val]) => [LIBRARY_KEYS[k as keyof typeof LIBRARY_KEYS], val]));
  const door = (n: number, s: number, values: Record<string, unknown>, hostId = wall) => ({
    type: "create_hosted",
    elementId: `${p}-door-${n}`,
    kind: "opening",
    openingType: "door",
    mark: `OP-${n}`,
    hostId,
    s,
    side: 1,
    size: { widthMm: 900, heightMm: 2100 },
    values: { "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.door_handing": "RH", ...values },
  });
  const hardwareSet = (id: string, name: string, fields: Record<string, unknown>) => ({
    type: "save_catalog_entry",
    entry: { type: "openings.hardware_set", id: set(id), name, closingDevice: "closer", latching: "positive_latch", holdOpen: "none", pairHardware: "none", handed: "RH", ...fields },
  });
  const NO = { fire: "NO", egress: "NO", accessible: "NO", electrified: "NO", securityDevices: "NO", weathering: "NO" };
  const ratingTable = {
      type: "save_catalog_entry",
      entry: {
        type: "openings.rating_table",
        id: OPENINGS_SHOWCASE_TABLE_IDS.rating,
        slot: "openings.fire_rating_matrix",
        scope: "project",
        name: "Example rating table (Openings Showcase)",
        columns: [
          { key: "wall_rating_hr", label: "Wall rating", unit: "h" },
          { key: "min_door_rating_hr", label: "Minimum door rating", unit: "h" },
        ],
        rows: [
          [1, 0.6],
          [2, 1.25],
        ],
        citation: { ...EXAMPLE },
      },
    };
  const exitTable = {
      type: "save_catalog_entry",
      entry: {
        type: "openings.egress_table",
        id: OPENINGS_SHOWCASE_TABLE_IDS.exit,
        slot: "openings.exit_door_matrix",
        scope: "project",
        name: "Example exit table (Openings Showcase)",
        columns: [
          { key: "min_occupants", label: "From occupants", unit: "occ" },
          { key: "min_clear_width_mm", label: "Minimum clear width", unit: "mm" },
          { key: "swing_with_egress", label: "Must swing with egress (1 = yes)" },
        ],
        rows: [
          [1, 777, 0],
          [35, 888, 1],
        ],
        citation: { ...EXAMPLE },
      },
    };
  return [
    ...(wantRating ? [ratingTable] : []),
    ...(wantExit ? [exitTable] : []),
    { type: "create_element", elementId: wall, kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x, y }, end: { x: x + 9000, y } }, values: { "arch.fire_resistance": 1 } },
    hardwareSet("stair", "Stair exit: closer, latch, panic", {}),
    hardwareSet("office", "Office: electrified lock, fail-secure, free egress", { electrifiedLock: "fail_secure", egressSide: "free" }),
    hardwareSet("exterior", "Exterior: closer, latch", {}),
    hardwareSet("working", "Working door: closer, mortise lock with deadbolt", { handed: "LHR", mechanicalLock: "one_operation", egressRestraints: [{ label: "deadbolt", release: "with_latch" }] }),
    door(1, 1500, {
      "arch.fire_rating": "60 min",
      [OCCUPANT_LOAD_KEY]: 60,
      "openings.egress_direction": "INWARD",
      "openings.hardware_set": set("stair"),
      ...lib({ ...NO, doorType: "DT-HM-FR-60-SYS", frameType: "FT-HM-FR-60-SYS", hardwareSet: "HW-AC-STC46-98-9975-PANIC", securityType: "SEC-NONE", fire: "YES", fireRating: "60 min", egress: "YES" }),
    }),
    door(2, 4500, {
      "arch.fire_rating": "NR",
      "openings.hardware_set": set("office"),
      ...lib({ ...NO, doorType: "DT-HM-AC-STC46-1.6MM", frameType: "FT-HM-AC-STC46-1.6MM", hardwareSet: "HW-AC-STC46-L9492-EPT", securityType: "SEC-EM-READER", electrified: "YES", securityDevices: "YES" }),
    }),
    door(3, 7500, {
      "openings.hardware_set": set("exterior"),
      ...lib({ ...NO, doorType: "DT-HM-AC-STC46-1.6MM", frameType: "FT-HM-AC-STC46-1.6MM", hardwareSet: "HW-OFC-MOR-STOR", securityType: "SEC-NONE", weatheringSet: "WT-HM-EXT-NORMAL", weathering: "YES" }),
    }),
    // 0.9.0: the plan-overlap demo. OP-4 is right-hinged and opens north, so its leaf sweeps x 1095..1905 mm (from the
    // wall start), up to 810 mm out. The first cabinet sits in that sweep; the second starts 55 mm past the hinge jamb.
    { type: "create_element", elementId: swingWall, kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x, y: y - 14000 }, end: { x: x + 3000, y: y - 14000 } } },
    door(4, 1500, { "openings.hardware_set": set("exterior") }, swingWall),
    cabinet("in-swing", x + 1300, y - 13500),
    cabinet("clear", x + 2260, y - 13500),
    // 0.10.0 (#358): a rolling door in the same rated wall, with no library fields: the rating rule reads it like the others.
    door(5, 3000, { "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "45 min", "openings.hardware_set": set("exterior") }),
    // 0.10.1: the set of the door people can work in the Showcase (G-455), designated an exit so the one-motion rule reads its deadbolt.
    // Like that door it is left hand reverse: from the key side its hinges are on the left and it opens toward you, the way people leave.
    door(6, 6000, { "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LHR", "host.side": -1, "arch.fire_rating": "60 min", "openings.egress_door": true, "openings.egress_direction": "OUTWARD", [OCCUPANT_LOAD_KEY]: 20, "openings.hardware_set": set("working") }),
    { type: "create_view", viewId: `${p}-view-door-hardware`, name: `Door Hardware Schedule (Openings)${own}`, viewType: "schedule", props: { discipline: "architecture", scheduleV2: structuredClone(DOOR_SCHEDULE.item.definition) } },
    { type: "create_sheet", sheetId: `${p}-sheet`, number: `${OPENINGS_SHOWCASE_SHEET.number}${own}`, name: `${OPENINGS_SHOWCASE_SHEET.name}${own}`, discipline: "architecture", group: "Openings (add-on)", sortOrder: 901 },
    { type: "place_viewport", viewportId: `${p}-vp-door-hardware`, sheetId: `${p}-sheet`, viewId: `${p}-view-door-hardware`, center: { x: 420, y: 300 } },
    { type: "create_text_note", itemId: `${p}-rating-handover-note`, ownerId: `${p}-sheet`, at: { x: 24, y: 24 }, width: 270, textSize: 4,
      paragraphs: [
        { runs: [{ text: "RATING HANDOVER — SYNTHETIC EXAMPLE", bold: true }] },
        { runs: [{ text: "OP-2 is marked NR (explicit). OP-3 has no rating annotation. Neither is a rated duration." }] },
        { runs: [{ text: "The rating handover read reports the annotation source. The reviewer supplies the reading method, if known." }] },
      ] },
    {
      type: "create_text_note", itemId: `${p}-access-gaps-note`, ownerId: `${p}-sheet`, at: { x: 24, y: 72 }, width: 270, textSize: 4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE EXERCISE: CARD READER REVIEW", bold: true }] },
        { runs: [{ text: "Without a supplied access level, OP-2 is flagged. Try the openings.access_gaps example to compare the result when a made-up level names it." }] },
        { runs: [{ text: "A review only. No account, credential or access rule is changed." }] },
      ],
    },
  ];
}
