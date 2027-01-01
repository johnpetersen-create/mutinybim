// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, levelElevationOf, type Command, type LengthLabel, type LinkedSurfaceSource, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
import { SHOWCASE_BATHTUB_TYPE } from "./showcase-cleanouts";
import { SHOWCASE_LAV_UNDERMOUNT, SHOWCASE_WC_COMMERCIAL } from "./showcase-parts";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the P-106 vent risers.
const X0 = 270_000;
const Y0 = 281_000;

export const VENT_OPEN_ENDS_SYSTEM = "sys-p119-vent";
export const VENT_OPEN_ENDS_DRAIN_SYSTEM = "sys-p119-drain";
/** Goes up through the roof. */
export const VENT_END_THROUGH = "p119-vent-a";
/** Ends open between the ceiling and the roof. */
export const VENT_END_ATTIC = "p119-vent-b";
/** Ends open in the room, under the ceiling. */
export const VENT_END_ROOM = "p119-vent-c";
/** Ends in the same attic with a cap, for a later floor. */
export const VENT_END_CAPPED = "p119-vent-d";
/** Ends open in a room where no roof is modeled, under Level 2. */
export const VENT_END_NO_ROOF = "p119-vent-e";
/** A lavatory whose own vent is capped, so its trap has no vent. */
export const VENT_CAPPED_LAV = "p119-lav-f";
/** A bathtub with its own vent through the roof, and the water closet its drain wet vents. */
export const VENT_WET_TUB = "p119-tub-g";
export const VENT_WET_WC = "p119-wc-h";
export const VENT_OPEN_ENDS_SHEET = "sheet-p119";
export const VENT_OPEN_ENDS_ELEVATION = "view-p119-vent-ends";
export const VENT_LINKED_ROOF_SCHEDULE = "view-p119-linked-roof";

const VENT = { id: VENT_OPEN_ENDS_SYSTEM, kind: "vent" as const, name: "Vent ends demo" };
const DRAIN = { id: VENT_OPEN_ENDS_DRAIN_SYSTEM, kind: "sanitary" as const, name: "Vent ends demo drain" };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const CEILING_FT = 9;
const ROOF_BASE_FT = 13;
const ROOF_THICKNESS_MM = 200;
/** Each vent: its id, its station along the drain, the height it ends at, whether it is capped, and its label on the sheet. */
const VENTS: readonly { readonly id: string; readonly x: number; readonly topFt: number; readonly capped?: true; readonly label: string }[] = [
  { id: VENT_END_THROUGH, x: 2, topFt: 15, label: "A: THROUGH ROOF" },
  { id: VENT_END_ATTIC, x: 6, topFt: 11, label: "B: OPEN IN ATTIC" },
  { id: VENT_END_ROOM, x: 10, topFt: 8, label: "C: OPEN IN ROOM" },
  { id: VENT_END_CAPPED, x: 14, topFt: 11, capped: true, label: "D: CAPPED" },
];
/** Beside the roof: a vent with no roof over it, and three fixtures. Stations along the elevation, in feet. */
const AT = { noRoof: 17.8, lav: 23, tub: 33, wc: 38 } as const;
const VENT_E_TOP_FT = 8;
/** The family name of P-119's bathtub, which P-001's plumbing legend leaves out with the rest of this study. */
export const VENT_OPEN_ENDS_TUB_FAMILY = "Bathtub, vent at the foot";
const TUB_VENT_X = -850;
const TUB_VENT_HEIGHT = 600;
const VENT_DIAMETER = 1.5 * IN;
/** The Showcase bathtub with a vent connector at its foot. */
const TUB_WITH_VENT: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:bathtub-alcove-vented@1",
  definition: {
    ...SHOWCASE_BATHTUB_TYPE.definition,
    familyName: VENT_OPEN_ENDS_TUB_FAMILY,
    // The vent stands beyond the 60-inch tub. Show the stub and its neck
    // back to the tub rather than leaving the riser floating in space.
    geometry: [
      ...SHOWCASE_BATHTUB_TYPE.definition.geometry,
      { kind: "cylinder", axis: "x", center: [(TUB_VENT_X - 30 * IN) / 2, 0, VENT_DIAMETER / 2], height: -TUB_VENT_X - 30 * IN, radius: VENT_DIAMETER / 2 },
      { kind: "cylinder", axis: "z", center: [TUB_VENT_X, 0, TUB_VENT_HEIGHT / 2], height: TUB_VENT_HEIGHT, radius: VENT_DIAMETER / 2 },
    ],
    description: "Showcase bathtub with a vent connector, for the wet vent on the vent ends sheet.",
    connectors: [
      ...SHOWCASE_BATHTUB_TYPE.definition.connectors,
      { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [TUB_VENT_X, 0, TUB_VENT_HEIGHT], direction: [0, 0, 1], shape: "round", diameter: VENT_DIAMETER, flowDirection: "out" },
    ],
  },
};
/** The linked roof's top at its west and east edges. */
const LINKED_ROOF_TOPS_FT = [10, 18] as const;
const tubCover = [pt(X0 + 28 * FT, Y0 - 3 * FT), pt(X0 + 40 * FT, Y0 - 3 * FT), pt(X0 + 40 * FT, Y0 + 3 * FT), pt(X0 + 28 * FT, Y0 + 3 * FT)];
const cover = [pt(X0, Y0 - 3 * FT), pt(X0 + 16 * FT, Y0 - 3 * FT), pt(X0 + 16 * FT, Y0 + 3 * FT), pt(X0, Y0 + 3 * FT)];

/**
 * P-119: four 3" vents off one drain, under one ceiling and one roof. A goes
 * through the roof. B ends open in the attic and C in the room below, and the
 * vent-roof-review check reports both. D ends in the attic with a cap and is
 * left alone. E ends open beside that roof, below Level 2, and vent-roof-review
 * reports it too. Two short drains beside them show the trap check: lavatory F's
 * own vent is capped, which unvented-fixture-trap reports; bathtub G's vent goes
 * through a roof and its drain wet vents water closet H, which is fine. Synthetic, on its own systems, far outside the campus and hidden
 * in every other view. A table gives the same check with a linked model's roof
 * over them.
 */
export function showcaseVentOpenEndRuns(): readonly Command[] {
  return [
    { type: "create_element", elementId: "p119-roof", levelId: "L1", kind: "architecture.roof", placement: { kind: "area", outline: cover }, size: { thicknessMm: ROOF_THICKNESS_MM }, values: { "architecture.base_offset_mm": Math.round(ROOF_BASE_FT * FT) } },
    { type: "create_ceiling", ceilings: [{ ceilingId: "p119-ceiling", levelId: "L1", outline: cover, heightMm: Math.round(CEILING_FT * FT) }] },
    { type: "route_run", idPrefix: "p119-drain", levelId: "L1", domain: "pipe", size: pvc(4), system: DRAIN, elevationMm: Math.round(-1 * FT), slopeInPerFt: 0.25, flow: "with_points", points: [pt(X0, Y0), pt(X0 + 19 * FT, Y0)] },
    ...VENTS.map((v): Command => ({
      type: "route_run", idPrefix: v.id, levelId: "L1", domain: "pipe", size: pvc(3), system: VENT, elevationMm: Math.round(v.topFt * FT),
      from: { kind: "run_branch", segmentId: "p119-drain-s1", face: "top" },
      points: [pt(X0 + v.x * FT, Y0), { ...pt(X0 + v.x * FT, Y0), elevationMm: Math.round(v.topFt * FT) }],
      ...(v.capped ? { capEnd: true } : {}),
    })),
    {
      type: "route_run", idPrefix: VENT_END_NO_ROOF, levelId: "L1", domain: "pipe", size: pvc(3), system: VENT, elevationMm: Math.round(VENT_E_TOP_FT * FT),
      from: { kind: "run_branch", segmentId: "p119-drain-s1", face: "top" },
      points: [pt(X0 + AT.noRoof * FT, Y0), { ...pt(X0 + AT.noRoof * FT, Y0), elevationMm: Math.round(VENT_E_TOP_FT * FT) }],
    },
    ...fixtureRuns(),
  ];
}

/** Lavatory F on its own short drain, its vent capped; bathtub G and water closet H on another, wet vented by G's vent. */
function fixtureRuns(): readonly Command[] {
  const south = Y0 - 1.5 * FT;
  const drainMm = Math.round(-1 * FT);
  const drain = (idPrefix: string, x0: number, x1: number): Command => ({
    type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: pvc(3), system: DRAIN, elevationMm: drainMm, slopeInPerFt: 0.25, flow: "with_points", points: [pt(X0 + x0 * FT, Y0), pt(X0 + x1 * FT, Y0)],
  });
  const waste = (partId: string, connectorId: string, x: number, inches: number, into: string): Command => ({
    type: "route_run", idPrefix: `${partId}-d`, levelId: "L1", domain: "pipe", size: pvc(inches), system: DRAIN, elevationMm: drainMm,
    from: { kind: "part", partId, connectorId }, points: [pt(X0 + x * FT, south), pt(X0 + x * FT, Y0)], to: { kind: "run_branch", segmentId: into },
  });
  const vent = (partId: string, at: { readonly x: number; readonly y: number }, topFt: number, capEnd: boolean): Command => ({
    type: "route_run", idPrefix: `${partId}-v`, levelId: "L1", domain: "pipe", size: pvc(1.5), system: VENT, elevationMm: Math.round(topFt * FT),
    from: { kind: "part", partId, connectorId: "v" }, points: [{ ...at, elevationMm: Math.round(topFt * FT) }], capEnd,
  });
  const place = (partId: string, typeId: string, position: { readonly x: number; readonly y: number }, mark: string, partType?: PartTypeDefinition): Command => ({
    type: "place_part", partId, typeId, ...(partType ? { partType } : {}), levelId: "L1", position, offsetMm: 0, rotationDeg: 0, mark,
  });
  const lav = pt(X0 + AT.lav * FT, south - 315);
  const tub = pt(X0 + AT.tub * FT, south);
  return [
    { type: "create_element", elementId: "p119-roof-tub", levelId: "L1", kind: "architecture.roof", placement: { kind: "area", outline: tubCover }, size: { thicknessMm: ROOF_THICKNESS_MM }, values: { "architecture.base_offset_mm": Math.round(ROOF_BASE_FT * FT) } },
    drain("p119-drain-f", AT.lav - 1.5, AT.lav + 1.5),
    place(VENT_CAPPED_LAV, SHOWCASE_LAV_UNDERMOUNT.id, lav, "L-P119"),
    waste(VENT_CAPPED_LAV, "w", AT.lav, 1.5, "p119-drain-f-s1"),
    vent(VENT_CAPPED_LAV, pt(lav.x, lav.y + 50), 8, true),
    drain("p119-drain-g", AT.tub - 1.5, AT.wc + 1.5),
    place(VENT_WET_TUB, TUB_WITH_VENT.id, tub, "BT-P119", TUB_WITH_VENT.definition),
    waste(VENT_WET_TUB, "w", AT.tub, 1.5, "p119-drain-g-s1"),
    vent(VENT_WET_TUB, pt(tub.x + TUB_VENT_X, tub.y), 15, false),
    place(VENT_WET_WC, SHOWCASE_WC_COMMERCIAL.id, pt(X0 + AT.wc * FT, south - 305), "WC-P119"),
    waste(VENT_WET_WC, "w", AT.wc, 3, "p119-drain-g-s1"),
  ];
}

/** Each label of the pieces beside the first roof: where it stands on the elevation, in feet along the drain and above Level 1. */
const BESIDE_LABELS: readonly { readonly id: string; readonly x: number; readonly z: number; readonly text: string }[] = [
  { id: VENT_END_NO_ROOF, x: AT.noRoof, z: VENT_E_TOP_FT, text: "E: OPEN, NO ROOF" },
  { id: VENT_CAPPED_LAV, x: AT.lav, z: 8, text: "F: LAVATORY, VENT CAPPED" },
  { id: VENT_WET_TUB, x: AT.tub - 2.8, z: 15, text: "G: BATHTUB, VENTED" },
  { id: VENT_WET_WC, x: AT.wc - 1, z: 5, text: "H: WET VENTED BY G" },
];

/** The same cover as a linked model's roof: a slope that rises west to east. `faces: false` is a host that sent only its bounds. */
export function ventOpenEndsLinkedRoof(model: ModelState, faces: boolean): LinkedSurfaceSource {
  const base = levelElevationOf(model.elements, "L1");
  const [west, east] = LINKED_ROOF_TOPS_FT.map((ft) => base + ft * FT) as [number, number];
  const [a, b, c, d] = cover.map((p) => [p.x, p.y, p.x > X0 ? east : west]) as [number[], number[], number[], number[]];
  return {
    linkId: "showcase-sloped-roof", modelId: "showcase-sloped-roof", label: "Linked architect's model", discipline: "architecture",
    elements: [{
      globalId: "0ShowcaseSlopedRoof001", name: "Sloped roof", ifcClass: "IFCROOF", kind: "roof",
      box: [X0, Y0 - 3 * FT, west, X0 + 16 * FT, Y0 + 3 * FT, east],
      ...(faces ? { trianglesMm: [...a, ...b, ...c, ...a, ...c, ...d] } : {}),
    }],
  };
}

/** A height that follows the model's display units. */
const height = (ft: number): LengthLabel => ({ kind: "length", units: "imperial", mm: ft * FT, prefix: "", suffix: "" });

const ROOF_ANSWERS: Record<string, string> = {
  vent_pipe_open_below_roof: "Reported: ends open below the roof",
  vent_pipe_linked_roof_by_hand: "Reported: check by hand",
};

/** What the vent check says of each vent with our roof taken away and the linked one in its place, its faces read or only its bounds. */
export function ventLinkedRoofRows(model: ModelState): Record<string, string | LengthLabel>[] {
  const { "p119-roof": _ours, ...elements } = model.elements;
  const read = (faces: boolean) => {
    const found = analyzeVentLayout({ elements, settings: model.settings }, undefined, [ventOpenEndsLinkedRoof(model, faces)]).findings;
    return (id: string) => {
      const code = found.find((f) => f.rule === "vent-roof-review" && f.elementIds.some((el) => el.startsWith(`${id}-`)))?.code;
      return code ? ROOF_ANSWERS[code] ?? code : "Nothing reported";
    };
  };
  const [measured, bounds] = [read(true), read(false)];
  const [west, east] = LINKED_ROOF_TOPS_FT;
  return VENTS.map((v) => ({
    vent: v.label, top: height(v.topFt), roof: height(west + ((east - west) * v.x) / 16), measured: measured(v.id), bounds: bounds(v.id),
  }));
}

function linkedRoofSchedule(model: ModelState): Command {
  const name = "The same vents under a linked model's sloped roof";
  const columns = [["vent", "VENT"], ["top", "ENDS AT"], ["roof", "ROOF TOP THERE"], ["measured", "ROOF'S FACES READ"], ["bounds", "ONLY ITS BOUNDS READ"]] as const;
  return {
    type: "create_view", viewId: VENT_LINKED_ROOF_SCHEDULE, name, viewType: "schedule",
    props: {
      discipline: "plumbing",
      scheduleV2: {
        name,
        source: { kind: "static", columns: columns.map(([key, label]) => ({ key, label })), rows: ventLinkedRoofRows(model) },
        columns: columns.map(([key, heading]) => ({ id: key, kind: "field" as const, path: key, heading })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2.2, emptyText: "—" },
        footerNotes: [
          "The linked roof rises from west to east and stands in for the roof drawn here.",
          "Its bounds give only its highest point, so the check asks for a look by hand instead of calling a vent too low.",
        ],
      },
    },
  };
}

/** The sheet, its elevation and its note, with every piece kept to that view. Run after `showcaseVentOpenEndRuns`. */
export function showcaseVentOpenEndSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p119-vent-ends";
  const base = levelElevationOf(model.elements, "L1");
  const ids = [
    "p119-roof",
    "p119-roof-tub",
    "p119-ceiling",
    VENT_CAPPED_LAV,
    VENT_WET_TUB,
    VENT_WET_WC,
    ...elementsOfKind(model.elements, "run_segment").map((el) => el.id),
    ...elementsOfKind(model.elements, "run_fitting").map((el) => el.id),
  ].filter((id) => id.startsWith("p119-"));
  return [
    { type: "create_group", groupId, name: "P-119 Vent Ends", description: "Vents that end open, capped or through a roof, and the fixtures on them; shown only on P-119.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: VENT_OPEN_ENDS_ELEVATION,
      name: "Vents under a ceiling and a roof, looking north",
      viewType: "elevation",
      crop: { min: pt(FT, base - 3 * FT), max: pt(45 * FT, base + 17 * FT) },
      props: {
        scale: 24,
        discipline: "plumbing",
        groupDisplay: { [groupId]: "show" },
        section: { start: pt(X0 - 3 * FT, Y0 - 4 * FT), end: pt(X0 + 42 * FT, Y0 - 4 * FT), depthMm: Math.round(8 * FT), direction: 1 },
      },
    },
    // Beside each vent's top. The section starts 3 ft west of the drain.
    ...VENTS.map((v): Command => ({
      type: "add_drawing_item", itemId: `tag-${v.id}`, ownerId: VENT_OPEN_ENDS_ELEVATION, shape: "text",
      points: [pt((v.x + 3.3) * FT, base + (v.topFt - 0.7) * FT)], text: v.label, textSize: 2.4,
    })),
    ...BESIDE_LABELS.map((v): Command => ({
      type: "add_drawing_item", itemId: `tag-${v.id}`, ownerId: VENT_OPEN_ENDS_ELEVATION, shape: "text",
      points: [pt((v.x + 3.3) * FT, base + (v.z - 0.7) * FT)], text: v.text, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId: VENT_OPEN_ENDS_SHEET, number: "P-119", name: "VENTS THAT END OPEN BELOW THE ROOF", discipline: "plumbing", group: "Plumbing", sortOrder: 619 },
    { type: "place_viewport", viewportId: "vp-p119-vent-ends", sheetId: VENT_OPEN_ENDS_SHEET, viewId: VENT_OPEN_ENDS_ELEVATION, center: { x: 330, y: 260 }, scale: 24 },
    linkedRoofSchedule(model),
    { type: "place_viewport", viewportId: "vp-p119-linked-roof", sheetId: VENT_OPEN_ENDS_SHEET, viewId: VENT_LINKED_ROOF_SCHEDULE, center: { x: 330, y: 460 }, title: "none" },
    {
      type: "create_text_note",
      itemId: "note-p119-vent-ends",
      ownerId: VENT_OPEN_ENDS_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: VENTS THAT END OPEN BELOW THE ROOF (ELEVATION BELOW, LEFT TO RIGHT: A TO H)", bold: true }] },
        { runs: [{ text: "Four 3\" PVC vents rise off one 4\" drain, under a ceiling at 9 ft and a flat roof. A goes up through the roof. B ends open in the attic at 11 ft. C ends open in the room at 8 ft. D ends in the attic at 11 ft with a cap, for later use. E ends open at 8 ft beside that roof, in a room under Level 2." }] },
        { runs: [{ text: "The vent-roof-review check reports B and C: each vent pipe ends open below the top of the roof modeled over it. It reports E because no roof is modeled over it and Level 2 is higher. It reports nothing for A or D. An air admittance valve, a cap or a connection point on the end also leaves a vent out." }] },
        { runs: [{ text: "Lavatory F's own vent is capped, so no air reaches its trap: the unvented-fixture-trap check reports it as an error. Water closet H has no vent of its own, and is fine: bathtub G on the same drain has a vent through the roof, and a horizontal wet vent may start at any fixture of a bathroom group except a floor drain." }] },
        { runs: [{ text: "Run them: checks.clashes(ctx, { onlyRules: [\"vent-roof-review\", \"unvented-fixture-trap\"], scope: \"all\" }). The first compares heights with the highest roof over each vent, drawn in this model or in a linked one. Links are stored with the project, not in the model, so the table below carries what that check gives. It does not check how far a vent stands above the roof, or its distance from openings." }] },
      ],
    },
  ];
}
