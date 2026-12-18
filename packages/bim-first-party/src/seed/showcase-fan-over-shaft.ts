// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * M-214: exhaust fans over shaft openings in concrete cap slabs on the Roof.
 * Each cap is 3.6 m x 1.8 m with a 1.2 m square shaft opening, and each fan
 * names its cap as its host (`host: { kind: "slab" }`). The coordination
 * check's floating-equipment rule read the host's top at the fan's insertion
 * point only, so a fan centred over the opening read as having no host: "its
 * host slab … is gone", with the slab standing there. It reads the fan's
 * footprint now. Fan M214-1's 1.5 m curb bears on the slab round the
 * opening: it stands on the cap, no finding. Fan M214-2 is 1.0 m square, all
 * of it over its cap's opening: a WARNING worded as over an opening, not a
 * host that is gone. Synthetic, far outside the campus.
 */
const pt = (x: number, y: number) => ({ x, y });
const X0 = 500_000;
const Y0 = 330_000;
/** Plan points in mm from the demo's corner. */
const at = (x: number, y: number) => pt(X0 + x, Y0 + y);
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

// Keep the published identifiers stable when the printed sheet number changes.
export const FAN_OVER_SHAFT_SHEET = "sheet-m214-fan-over-shaft";
export const FAN_OVER_SHAFT_VIEW = "view-m214-fan-over-shaft";
export const FAN_OVER_SHAFT_IDS = {
  capBearing: "m214-cap-1",
  capClear: "m214-cap-2",
  fanBearing: "m214-ef-1",
  fanClear: "m214-ef-2",
} as const;
const FAN_OVER_SHAFT_GROUP = "group-m214-fan-over-shaft";
/** Curb height under each fan, mm. */
export const FAN_CURB_MM = 300;
/** Cap thickness, mm. */
const CAP_MM = 200;

/** A curb-mounted roof exhaust fan `side` mm square (its curb's footprint); a plain box. */
function exhaustFan(side: number): PartTypeDefinition {
  return {
    familyName: "Roof exhaust fan",
    typeName: `Curb-mounted, ${side} mm curb`,
    category: "mechanical_equipment",
    typeParams: [{ name: "mounting", label: "Mounting", kind: "text" }],
    typeValues: { mounting: "roof curb" },
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 350], size: [side, side, 700] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [side, side] }, { kind: "circle", center: [0, 0], radius: Math.round(side * 0.35) }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

/** One 3.6 m x 1.8 m cap at `x0` (mm east of the demo's corner), its 1.2 m opening centred 0.9 m from its west and south edges. */
function cap(elementId: string, x0: number): Command {
  return {
    type: "create_element", kind: "slab", elementId, levelId: "ROOF", typeId: "type-slab-concrete",
    placement: { kind: "area", outline: rect(x0, 0, x0 + 3600, 1800), holes: [rect(x0 + 300, 300, x0 + 1500, 1500)] },
    size: { thicknessMm: CAP_MM },
  };
}

/** The two caps and their fans, each fan standing on its cap by its stated host, on a 300 mm curb. */
export function showcaseFanOverShaft(): readonly Command[] {
  const fan = (partId: string, side: number, capId: string, x: number, mark: string): Command => ({
    type: "place_part", partId, typeId: `showcase:m214-exhaust-fan-${side}@1`, partType: exhaustFan(side), levelId: "ROOF",
    position: at(x, 900), offsetMm: FAN_CURB_MM, mark, values: {}, host: { kind: "slab", elementId: capId }, curbMm: FAN_CURB_MM,
  });
  return [
    { type: "create_group", groupId: FAN_OVER_SHAFT_GROUP, name: "M-214 Fans over shaft openings", description: "Roof exhaust fans curb-mounted over shaft openings in their host slabs; shown only on M-214.", defaultVisibility: "hide" },
    cap(FAN_OVER_SHAFT_IDS.capBearing, 0),
    cap(FAN_OVER_SHAFT_IDS.capClear, 5000),
    // A 1.5 m curb over the 1.2 m opening: its edge bears on the cap round it.
    fan(FAN_OVER_SHAFT_IDS.fanBearing, 1500, FAN_OVER_SHAFT_IDS.capBearing, 900, "M214-1"),
    // A 1.0 m fan over the 1.2 m opening: none of the cap is under it.
    fan(FAN_OVER_SHAFT_IDS.fanClear, 1000, FAN_OVER_SHAFT_IDS.capClear, 5900, "M214-2"),
  ];
}

/** M-214's group, Roof plan, sheet and note. Run after `showcaseFanOverShaft`. */
export function showcaseFanOverShaftSheet(): readonly Command[] {
  const groupId = FAN_OVER_SHAFT_GROUP;
  const ids = Object.values(FAN_OVER_SHAFT_IDS);
  return [
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: FAN_OVER_SHAFT_VIEW,
      name: "Roof exhaust fans over shaft openings",
      viewType: "floor_plan",
      crop: { min: at(-900, -900), max: at(9500, 3600) },
      props: { level: "Roof", discipline: "mechanical", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    ...[
      { target: FAN_OVER_SHAFT_IDS.fanBearing, point: at(2400, 2700) },
      { target: FAN_OVER_SHAFT_IDS.fanClear, point: at(7400, 2700) },
    ].map(({ target, point }): Command => ({
      type: "add_drawing_item", itemId: "tag-" + target, ownerId: FAN_OVER_SHAFT_VIEW, shape: "tag", points: [point],
      tag: { elementId: target, template: "equipment", leader: true },
    })),
    { type: "create_sheet", sheetId: FAN_OVER_SHAFT_SHEET, number: "M-214", name: "ROOF EXHAUST FANS OVER SHAFT OPENINGS", discipline: "mechanical", group: "Mechanical", sortOrder: 416 },
    { type: "place_viewport", viewportId: "vp-m214-fan-over-shaft", sheetId: FAN_OVER_SHAFT_SHEET, viewId: FAN_OVER_SHAFT_VIEW, center: { x: 400, y: 330 }, scale: 24, title: "none" },
    {
      type: "create_text_note",
      itemId: "note-m214-fan-over-shaft",
      ownerId: FAN_OVER_SHAFT_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ROOF EXHAUST FANS OVER SHAFT OPENINGS (ROOF PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Each fan names its concrete cap slab as its host. Each cap is 3.6 m x 1.8 m with a 1.2 m square shaft opening. The coordination check's floating-equipment rule reads the fan's footprint against the opening, so an opening is distinct from a missing slab. This compares plan bounds only. Verify actual curb dimensions, support and loads separately." }] },
        { runs: [{ text: "READ IT ON THE PLAN", bold: true }] },
        { runs: [{ text: "1. M214-1 sits on a 1.5 m curb whose edge bears on the cap round the opening: it stands on the cap, no finding." }] },
        { runs: [{ text: "2. M214-2 is 1.0 m square, all of it over its cap's 1.2 m opening: a WARNING, \"has nothing under it: it is over an opening in its host slab m214-cap-2 on Roof, with none of the slab under its footprint\"." }] },
        { runs: [{ text: "3. Delete a cap and its fan's host is gone: \"its host slab … (deleted) is gone\". A curb that bears with the opening running out past it gets an INFO note to check its bearing." }] },
        { runs: [{ text: "Run it: checks.clashes(ctx, { types: [\"placement\"] }) or checks.clashReport(ctx, { types: [\"placement\"] }); building.surfacesAt(ctx, { element: \"m214-ef-1\" }) gives the cap's top as its floor. The Coordination panel lists the findings." }] },
      ],
    },
  ];
}
