// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  asce7EditionOf, dressedLumber, FRAMING_KEYS, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, GRAVITY_TRANSFER_SHEET_ID, isRefused, ndsBasisOf, ndsCodeOfRecord, pathMemberGeometry, pathMemberKeys,
  planWoodTrussRun, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, roofSettingValues, SAMPLE_MEMBER_VALUES, saveWoodDesignCommand, structuralLoadingStandardOfRecord, studPackValue, transferSettingValues,
  WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, WOOD_DESIGN_SHEET_ID, woodTrussLayout, woodTrussPartType, type WoodTrussData,
} from "@permitzip/bim-pack-structural";
import { GRAVITY_TRANSFER_IDS } from "./showcase-gravity-transfer";

/**
 * S-624: supplier trusses to footings. Four trusses T1 and a two-ply girder
 * truss GT1 on two 2x6 walls, each truss with its supplier's reactions by load
 * case, wind uplift included; a stud pack under each end of GT1, designed under
 * what the path brings it with wind on the wall (struct.wood_beam_column); and
 * a floor joist of S-611 designed as the path loads it (struct.wood_member),
 * with its moment and shear envelopes. Both run under the Showcase's own NDS and
 * ASCE 7 Codes of Record. Every reaction and design value is invented.
 */
const FT = 304.8;
const IN = 25.4;
const LBF = 4.4482216152605;
const X0 = 1_000_000;
const Y0 = 840_000;
/** Along the walls, and out to out of them: the trusses' span. */
const W = 16 * 12;
const SPAN = 16 * 12;
const WALL_IN = 97.125;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
const SYN = "Synthetic Showcase value";

export const LOAD_PATH_SHEET = "sheet-s624-load-path";
export const LOAD_PATH_GROUP = "group-s624-load-path";
export const LOAD_PATH_IDS = {
  walls: ["s624-south", "s624-north"], wallFraming: ["s624-framing-south", "s624-framing-north"], footings: ["s624-f1", "s624-f2"], roof: "s624-roof", roofFraming: "s624-roof-framing",
  common: ["s624-t1-1", "s624-t1-2", "s624-t1-3", "s624-t1-4"], girder: ["s624-gt1-1"], transfer: "s624-transfer", plan: "view-s624-plan", section: "view-s624-section",
} as const;
const ids = LOAD_PATH_IDS;
/** GT1's centre along the walls. */
const GIRDER_AT = 96;

/** Reactions at each bearing by case, pounds: dead, roof live, snow, wind down, wind up. */
type Reactions = readonly [number, number, number, number, number];
const CASES = ["dead", "roof_live", "snow", "wind_down", "wind_up"] as const;
function truss(mark: string, plies: number, r: Reactions, revision: string): WoodTrussData {
  const layout = woodTrussLayout({ configuration: "king_post", spanMm: SPAN * IN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 12 * IN, overhangRightMm: 12 * IN, bottomChordDepthMm: 5.5 * IN });
  if ("problem" in layout) throw new Error(`S-624 ${mark}: ${layout.problem}`);
  const size = (s: string) => ({ size: s, depthMm: dressedLumber(s)?.widthMm ?? 0, grade: "SAMPLE" });
  return {
    schema: 1, mark, configuration: "king_post", plies, plyThicknessMm: 1.5 * IN, spanMm: SPAN * IN, pitch: "6/12", slope: 0.5, heelMm: 9 * IN, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, ...size("2x6") })), webs: layout.webs.map((w) => ({ ...w, ...size("2x4") })), plates: [],
    bearings: [0, SPAN - 5.5].map((from, i) => ({ id: `BRG${i + 1}`, fromMm: from * IN, widthMm: 5.5 * IN, elevationMm: 0, cases: CASES.map((c, k) => ({ case: c, verticalN: (r[k] ?? 0) * LBF })) })),
    supplier: { name: "Example Truss Co.", job: "S-624", drawing: mark, revision }, source: `Synthetic: Example Truss Co. drawing ${mark}, revision ${revision}`, ...(plies === 1 ? { spacingMm: 24 * IN } : {}),
  };
}
export const girderTruss = (snowLb = 2400, revision = "A"): WoodTrussData => truss("GT1", 2, [1400, 1900, snowLb, 500, -1600], revision);
export const trussType = (typeId: string, data: WoodTrussData) => {
  const made = woodTrussPartType(data);
  if (!made.ok) throw new Error(`S-624 ${data.mark}: ${made.problems.join(" ")}`);
  return { typeId, definition: made.definition };
};

export function showcaseLoadPath(): readonly Command[] {
  const [south, north] = ids.walls;
  const values = (r: { readonly values: Readonly<Record<string, string | number | null>> } | { readonly refused: string }) => {
    if ("refused" in r) throw new Error(`S-624: ${r.refused}`);
    return Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null));
  };
  const record = (elementId: string, category: string, classId: string, x: number, y: number, v: Record<string, unknown>, size = { widthMm: 300, depthMm: 300 }): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg: 0 }, size, values: v } as Command);
  const wall = (elementId: string, y: number): Command => ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(0, y), end: at(W, y) }, size: { thicknessMm: 5.5 * IN, heightMm: WALL_IN * IN } } as Command);
  const pack = studPackValue([{ id: "GT1", atMm: GIRDER_AT * IN, plies: 3 }]);
  if ("refused" in pack) throw new Error(`S-624: ${pack.refused}`);
  const framing = (elementId: string, wallId: string, y: number): Command => record(elementId, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, W / 2, y, {
    [FRAMING_KEYS.wall]: wallId, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1, [FRAMING_KEYS.packs]: pack.value,
  }, { widthMm: Math.round(W * IN), depthMm: Math.round(5.5 * IN) });
  // Each strip's key leaves downwards, clear of the trusses' part marks and the reaction lines.
  const footing = (elementId: string, y: number, mark: string): Command => record(elementId, "footing", "struct.footing_pad", W / 2, y, { "struct.footing_thickness_mm": Math.round(10 * IN), mark, "struct.key_side": "down_left" }, { widthMm: Math.round((W + 24) * IN), depthMm: Math.round(24 * IN) });
  // The trusses run square to the walls; each one's centre is at its x.
  const place = (typeId: string, parts: readonly string[], x: number) => planWoodTrussRun({ typeId, ids: [...parts], levelId: "L1", at: at(x, 0), spanDeg: 90, spacingMm: 24 * IN, toward: "right", heightMm: WALL_IN * IN });
  return [
    wall(south, 2.75), wall(north, SPAN - 2.75),
    framing(ids.wallFraming[0], south, 2.75), framing(ids.wallFraming[1], north, SPAN - 2.75),
    footing(ids.footings[0], 2.75, "S624-F1"), footing(ids.footings[1], SPAN - 2.75, "S624-F2"),
    { type: "save_part_types", label: "S-624 trusses", types: [trussType("s624-t1", truss("T1", 1, [330, 420, 510, 120, -400], "A")), trussType("s624-gt1", girderTruss())] },
    ...place("s624-t1", ids.common.slice(0, 2), 24), ...place("s624-gt1", ids.girder, GIRDER_AT), ...place("s624-t1", ids.common.slice(2), 144),
    {
      type: "create_element", elementId: ids.roof, kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline: [at(0, -12), at(W, -12), at(W, SPAN + 12), at(0, SPAN + 12)] }, size: { thicknessMm: Math.round(IN) },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round((WALL_IN + 3) * IN * 10) / 10, mark: "S624 ROOF" },
    } as Command,
    record(ids.roofFraming, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, W / 2, SPAN / 2, values(roofSettingValues({ roofId: ids.roof, system: "trusses", trusses: [...ids.common, ...ids.girder], supports: [south, north] })), { widthMm: Math.round(W * IN), depthMm: Math.round(SPAN * IN) }),
    record(ids.transfer, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, -30, -30, values(transferSettingValues({
      framing: [ids.roofFraming],
      added: [south, north].map((on, i) => ({ id: `WALL${i + 1}`, on, case: "dead" as const, plf: 80, source: "Synthetic: 10 psf of wall, 8 ft high" })),
    }))),
  ];
}

/** One of S-611's floor joists, wall to girder, as its path names it. */
export const s611JoistKey = (m: ModelState): string => {
  const transfer = m.elements[GRAVITY_TRANSFER_IDS.transfer];
  const key = transfer ? pathMemberKeys(m.elements, transfer, "imperial").find((k) => k.startsWith("beam:") && /~J\d+:.*>G1$/.test(k)) : undefined;
  if (!key) throw new Error("S-624: S-611's joist is not on its load path.");
  return key;
};
export const PACK_KEYS = ids.walls.map((w) => `pack:${w}/GT1`);

/** Designs worked out on the model as built, the views and the sheet. */
export function showcaseLoadPathSheet(m: ModelState): readonly Command[] {
  const code = ndsCodeOfRecord(m.elements);
  const std = structuralLoadingStandardOfRecord(m);
  const edition = asce7EditionOf(std.edition);
  if (!code.ok || !edition) throw new Error(`S-624: ${code.ok ? std.message : code.reason}`);
  const design = (transferId: string, memberKey: string, input: Record<string, unknown>): Command => {
    const transfer = m.elements[transferId];
    const g = transfer ? pathMemberGeometry(m.elements, transfer, memberKey, "imperial") : { refused: `${transferId} is gone` };
    if (isRefused(g)) throw new Error(`S-624: ${g.refused}`);
    const extra = g.kind === "beam" ? { supports: g.geometry.supports.map((s) => ({ ...s, bearing_length_in: 5.5 })) } : { side_load: ["W", "Wu"].map((c) => ({ case: c, plf: Math.round(25 * (g.sideWidthFt ?? 0) * 1000) / 1000 })) };
    return commandSchema.parse(saveWoodDesignCommand({
      framingId: transferId, openingId: null, memberKey, path: true, savedAt: "2026-12-26", revision: "A",
      input: { method: "ASD", values: SAMPLE_MEMBER_VALUES, ...input, ...g.geometry, ...extra, nds: ndsBasisOf(code.record), asce7: { edition, source_reference: std.sourceReference ?? "the project's ASCE 7 Code of Record" } },
    }));
  };
  const pack = {
    ke: 1, weak_axis: "braced_by_sheathing", eccentricity_in: { strong: 0, weak: 0 }, compression_edge: "continuously_braced", ft_psi: 700, load_source: "Gravity path of S-624, by case; 25 psf of synthetic wind on the wall",
    side_deflection: { limit: 240, wind_share: 0.42, source: SYN }, bears_on: { top: "designed_elsewhere", bottom: { fc_perp_psi: 500, source: "Synthetic plate", clear_of_end: true } },
  };
  const joist = s611JoistKey(m);
  const show = { groupDisplay: { [LOAD_PATH_GROUP]: "show" as const }, discipline: "structure" };
  const sheetId = LOAD_PATH_SHEET;
  const block = (itemId: string, x: number, y: number, subjectId: string, title: string, template: string, options?: Record<string, unknown>): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.5, block: { template: title, subjectId, title, calc: { template, ...(options ? { options } : {}) } } } as Command);
  return [
    ...PACK_KEYS.map((k) => design(ids.transfer, k, pack)),
    design(GRAVITY_TRANSFER_IDS.transfer, joist, { repetitive_member: true, load_source: "Gravity path of S-611, by case", self_weight: "in_loads", top_edge: "continuously_braced", bottom_edge: "at_supports", live_deflection_limit: 360, total_deflection_limit: 240 }),
    { type: "create_group", groupId: LOAD_PATH_GROUP, name: "S-624 Truss Load Path", description: "One synthetic bay under supplier trusses, carried to its footings; shown only on S-624.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: LOAD_PATH_GROUP, ids: [...ids.walls, ...ids.wallFraming, ...ids.footings, ids.roof, ids.roofFraming, ...ids.common, ...ids.girder, ids.transfer] },
    { type: "create_view", viewId: ids.plan, name: "Truss Load Path, Level 1", viewType: "floor_plan", crop: { min: at(-36, -36), max: at(W + 36, SPAN + 36) }, props: { ...show, level: "Level 1", scale: 48, detailLevel: "medium" } } as Command,
    { type: "create_view", viewId: ids.section, name: "South Wall, Stud Pack under GT1", viewType: "section", crop: { min: { x: -2 * FT, y: -2 * FT }, max: { x: 20 * FT, y: 15 * FT } }, props: { ...show, scale: 32, section: { start: at(-24, 8), end: at(W + 24, 8), depthMm: 2 * FT, direction: -1, referencingViewId: ids.plan } } } as Command,
    { type: "create_sheet", sheetId, number: "S-624", name: "TRUSS LOAD PATH AND MEMBER DESIGN", discipline: "structure", group: "Structural", sortOrder: 367.99997 },
    { type: "place_viewport", viewportId: "vp-s624-plan", sheetId, viewId: ids.plan, center: { x: 150, y: 150 } },
    { type: "place_viewport", viewportId: "vp-s624-section", sheetId, viewId: ids.section, center: { x: 150, y: 410 } },
    block("calc-s624-path", 300, 24, ids.transfer, "TRUSS REACTIONS TO FOOTINGS, BY CASE (NOT A DESIGN)", GRAVITY_TRANSFER_SHEET_ID, { memberRows: 0 }),
    block("calc-s624-pack", 300, 330, ids.transfer, "STUD PACK UNDER GT1, SOUTH WALL (SYNTHETIC)", WOOD_DESIGN_SHEET_ID, { member: PACK_KEYS[0] }),
    block("calc-s624-joist", 590, 24, GRAVITY_TRANSFER_IDS.transfer, "FLOOR JOIST OF S-611, WALL TO GIRDER (SYNTHETIC)", WOOD_DESIGN_SHEET_ID, { member: joist }),
    {
      type: "create_text_note", itemId: "note-s624-basis", ownerId: sheetId, at: { x: 590, y: 500 }, width: 260, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "WHOSE NUMBER IS WHOSE", bold: true }] }, ...[
        "1. THE TRUSS REACTIONS ARE THE SUPPLIER'S, ONE CASE AT A TIME. THE TRUSSES THEMSELVES ARE NOT CHECKED HERE.",
        "2. DOWN IS POSITIVE. THE WIND THAT LIFTS STAYS APART FROM THE WIND THAT PRESSES, AND IS NEVER ADDED TO IT.",
        "3. A NEW TRUSS REVISION MAKES THE PACKS UNDER IT STALE.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
