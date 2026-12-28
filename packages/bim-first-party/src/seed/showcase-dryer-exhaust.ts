// SPDX-License-Identifier: Apache-2.0
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { OPENING_SHAPE_KEY, OPENING_SILL_KEY, builtinPartType, measuredRuns, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { DryerExhaustResult } from "@permitzip/bim-pack-mechanical";

/**
 * M-409: one dryer exhaust duct, measured from the model and held to two
 * example length rules. It fits one and not the other, so the sheet shows why
 * the rule has to be named. Synthetic, far outside the campus and hidden in
 * every other view. Mirrors the dryer-exhaust-length example.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 460_000;
const Y0 = 200_000;
const at = (dx: number, dy: number) => ({ x: Math.round(X0 + dx * FT), y: Math.round(Y0 + dy * FT) });

export const DRYER_EXHAUST_GROUP = "group-m409-dryer-exhaust";
export const DRYER_EXHAUST_SHEET = "sheet-m409";
export const DRYER_EXHAUST_NOTE = "note-m409-dryer-exhaust";
export const DRYER_EXHAUST_SYSTEM = "sys-m409-dryer-exhaust";
export const DRYER_EXHAUST_DRYER = "m409-cd-1";
export const DRYER_EXHAUST_CAP = "m409-wc-1";
export const DRYER_EXHAUST_PART_IDS: readonly string[] = [DRYER_EXHAUST_DRYER, DRYER_EXHAUST_CAP];
const PLAN = "view-m409-plan";
const WALL = "m409-wall";
const DRYER_TYPE = "showcase.m409.dryer";
const CAP_TYPE = "builtin:dryer-wall-cap-4@1";
const DUCT_MM = 8 * FT;

const elbow = { angle_deg: 90, construction: "smooth" } as const;
const shared = { duct_diameter_in: 4, transition_counts: false, max_transition_ft: 8 };
/** Example inputs. The real ones come from the dryer's instructions or the adopted code. */
export const DRYER_EXHAUST_BASES = [
  { name: "EXAMPLE DRYER MAKER'S LENGTH", basis: { ...shared, kind: "dryer_manufacturer", source: "example only", max_length_ft: 40, fitting_source: "example only", fittings: [{ ...elbow, allowance_ft: 4 }] } },
  { name: "EXAMPLE ADOPTED LENGTH", basis: { ...shared, kind: "adopted_code", source: "example only", max_length_ft: 20, fitting_source: "example only", fittings: [{ ...elbow, radius_in: 6, allowance_ft: 2 }] } },
] as const;

function dryer(): PartTypeDefinition {
  return {
    familyName: "Clothes dryer", typeName: "4 in. exhaust (M-409 demo)", category: "mechanical_equipment", description: "A clothes dryer drawn for the demo.",
    typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
    connectors: [{ id: "exhaust", label: "Exhaust", domain: "duct", systemKind: "exhaust_air", position: [0, 0, 36 * IN], direction: [0, 0, 1], shape: "round", diameter: 4 * IN, flowDirection: "out" }],
    geometry: [{ kind: "box", center: [0, 0, 18 * IN], size: [27 * IN, 28 * IN, 36 * IN] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [27 * IN, 28 * IN] }, { kind: "circle", center: [0, 0], radius: 9 * IN }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

export function showcaseDryerExhaust(model: ModelState): readonly Command[] {
  const cap = builtinPartType(CAP_TYPE);
  if (!cap) throw new Error(`showcase: missing built-in part type ${CAP_TYPE}`);
  return [
    { type: "create_element", elementId: WALL, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0, 0), end: at(20, 0) }, size: { heightMm: 10 * FT, thicknessMm: 6 * IN } },
    {
      type: "create_hosted", elementId: "m409-wo-1", kind: "opening", openingType: "opening", mark: "M409-WO-1", hostId: WALL, s: 4 * FT, side: 1,
      size: { widthMm: 4.5 * IN, heightMm: 4.5 * IN }, values: { [OPENING_SILL_KEY]: DUCT_MM - 2.25 * IN, [OPENING_SHAPE_KEY]: "round" },
    },
    { type: "place_part", partId: DRYER_EXHAUST_DRYER, typeId: DRYER_TYPE, partType: dryer(), levelId: "L1", position: at(14, 4), mark: "CD-1" },
    {
      type: "place_part", partId: DRYER_EXHAUST_CAP, typeId: CAP_TYPE, ...(model.elements[CAP_TYPE] ? {} : { partType: cap.definition }), levelId: "L1", position: at(4, 0),
      offsetMm: DUCT_MM - 3.5 * IN, mark: "WC-3", values: { room: "Laundry" }, host: { kind: "wall_face", elementId: WALL, stationMm: 4 * FT, side: -1 },
    },
    {
      type: "route_run", idPrefix: "m409-dx", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 4 * IN }, elevationMm: DUCT_MM, insulation: null,
      system: { id: DRYER_EXHAUST_SYSTEM, kind: "exhaust_air", name: "Dryer exhaust (M-409 demo)" }, points: [at(4, 4)],
      fittings: { elbow_round: { family: "duct.elbow.round_smooth", params: { r_over_w: 1.5 } } },
      from: { kind: "part", partId: DRYER_EXHAUST_DRYER, connectorId: "exhaust" }, to: { kind: "part", partId: DRYER_EXHAUST_CAP, connectorId: "inlet" },
    },
  ];
}

export function showcaseDryerExhaustResults(model: ModelState): readonly DryerExhaustResult[] {
  return DRYER_EXHAUST_BASES.map(({ basis }) => {
    const inputs = { basis, route: { start_id: DRYER_EXHAUST_DRYER, terminal_id: DRYER_EXHAUST_CAP, terminal_duct_ft: 8 / 12 }, transition_duct_ft: 5 };
    const result = builtinCalcRegistry().run({ calc: "mech.dryer_exhaust_length", inputs, model });
    if (!result.ok) throw new Error(`Showcase M-409: ${result.reason}`);
    return result.run.detail as DryerExhaustResult;
  });
}

/** The group, plan, sheet and note. Run after `showcaseDryerExhaust`. */
export function showcaseDryerExhaustSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("m409-")).map((el) => el.id);
  const lines = showcaseDryerExhaustResults(model).map((r, i) => {
    if (r.developedFt === null || r.allowableFt === null) throw new Error("Showcase M-409: the example isn't complete");
    return [
      { text: `${DRYER_EXHAUST_BASES[i]?.name}: ` },
      ...measuredRuns`${r.straightFt * FT} STRAIGHT + ${r.fittingAllowanceFt * FT} FOR 2 ELBOWS = ${r.developedFt * FT}, ${r.allowableFt * FT} ALLOWED. `,
      { text: r.status === "within_limit" ? "WITHIN THE LIMIT." : "OVER THE LIMIT." },
    ];
  });
  return [
    { type: "create_group", groupId: DRYER_EXHAUST_GROUP, name: "M-409 Dryer exhaust", description: "A dryer ducted to a wall cap to check its length. Shown only on M-409.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: DRYER_EXHAUST_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Dryer exhaust duct", viewType: "floor_plan", crop: { min: at(-1, -2), max: at(21, 8) },
      props: { level: "Level 1", discipline: "mechanical", scale: 12, showLineCodes: false, groupDisplay: { [DRYER_EXHAUST_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: DRYER_EXHAUST_SHEET, number: "M-409", name: "DRYER EXHAUST DUCT LENGTH", discipline: "mechanical", group: "Mechanical", sortOrder: 419 },
    { type: "place_viewport", viewportId: "vp-m409-plan", sheetId: DRYER_EXHAUST_SHEET, viewId: PLAN, center: { x: 390, y: 335 } },
    {
      type: "create_text_note", itemId: DRYER_EXHAUST_NOTE, ownerId: DRYER_EXHAUST_SHEET, at: { x: 110, y: 108 }, width: 590, textSize: 3.8,
      paragraphs: [
        { runs: [{ text: "DRYER EXHAUST DUCT CD-1 TO WC-3, CALCULATED AT SETUP", bold: true }] },
        ...[
          measuredRuns`MEASURED FROM THE MODEL: STRAIGHT DUCT BETWEEN ELBOW FACES, WITH THE CAP'S ${{ sizeMm: 8 * IN }} SLEEVE.`,
          ...lines,
          measuredRuns`THE LENGTHS ALLOWED, ELBOW ALLOWANCES AND ${5 * FT} TRANSITION DUCT ARE EXAMPLE INPUTS. NEITHER RULE HERE COUNTS THE TRANSITION DUCT.`,
          [{ text: "USE THE DRYER MAKER'S INSTRUCTIONS OR THE ADOPTED CODE. DUCT MATERIAL, JOINTS, OUTLET LOCATION, MAKEUP AIR AND AIRFLOW ARE NOT CHECKED." }],
        ].map((runs, i) => ({ runs: [{ text: `${i + 1}. ` }, ...runs] })),
      ],
    },
  ];
}
