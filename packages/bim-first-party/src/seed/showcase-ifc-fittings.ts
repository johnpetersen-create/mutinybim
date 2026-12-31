// SPDX-License-Identifier: Apache-2.0
import { landImport, planIfcImport, type Command, type ImportExtrusion, type ImportGroup, type ImportPoint, type ImportPort, type ImportProduct, type ImportSource, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-937: duct fittings brought in from an IFC file that leaves their kind unsaid, as Revit's IFC2X3 export writes
 * them: connection points with no place of their own, the system only in each piece's "Mechanical" property set.
 *
 * - A 600 x 300 supply duct with a 25 mm end cap plate on its west end: the duct ends at the joint and the cap
 *   spans the remaining 25 mm to the plate's far face.
 * - A round takeoff out of its north side 60 mm above the centre line, and one up out of its top 150 mm south of
 *   it: each comes in as a tap set that far across the face it leaves through.
 * - A round duct with a round end cap on its east end, drawn rising 0.05 mm over its 5 m: it comes in level.
 * - Two upright 600 x 300 ducts, one 600 along x and one turned 30°: each keeps the turn the file draws.
 * - An elbow between two 200 round ducts, its body one round section swept along one arc, whose surface isn't read:
 *   it comes in because the arc runs from one of its openings to the other, on the ducts' ends.
 * - A 2 in. PVC drain falling exactly 1/4 in. per ft, the least its system takes, with every digit the file has: it
 *   comes in, its end heights put on the grid a drawn drain is stored on.
 * - Beside it, the same drain at 1/16 in. per ft, flatter than its system takes: it comes in as drawn, with its slope
 *   at import. An edit can change its slope, but never to flatter than it came in.
 *
 * Read through the kernel's own import path (`planIfcImport` → `landImport`), as the IFC reader hands the products
 * over. Synthetic, in its own group, shown only on G-937.
 */
const SHEET = "sheet-g937-ifc-fittings";
const PLAN = "view-g937-ifc-fittings-plan";
const ELEVATION = "view-g937-ifc-fittings-elev";
const DRAIN_PLAN = "view-g937-ifc-fittings-drain";
const GROUP = "group-g937-ifc-fittings";
export const IFC_FITTINGS_SHOWCASE_SHEET = SHEET;
export const IFC_FITTINGS_SHOWCASE_GROUP = GROUP;
/** The import's source key: each record lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-fittings";
const STOREY = "showcase-ifc-fittings-level-1";
const SYSTEM = "showcase-ifc-fittings-supply";
const DRAIN_SYSTEM = "showcase-ifc-fittings-sanitary";

const G = {
  trunk: "3fItTiNgTrUnK0dQX3x8vU",
  cap: "3fItTiNgEnDcAp0dQX3x8v",
  sideTap: "3fItTiNgSiDeTaP0dQX3x8",
  sideBranch: "3fItTiNgSiDeBrAnCh0dQX",
  topTap: "3fItTiNgToPtAp0dQX3x8v",
  topBranch: "3fItTiNgToPbRaNcH0dQX3",
  round: "3fItTiNgRoUnD0dQX3x8vU",
  roundCap: "3fItTiNgRoUnDcAp0dQX3x",
  upright: "3fItTiNgUpRiGhT0dQX3x8",
  uprightTurned: "3fItTiNgUpRiGhT30dQX3x",
  elbowIn: "3fItTiNgElBoWiN0dQX3x8",
  elbow: "3fItTiNgElBoW0dQX3x8vU",
  elbowOut: "3fItTiNgElBoWoUt0dQX3x",
  drain: "3fItTiNgDrAiN0dQX3x8vU",
  flatDrain: "3fItTiNgFlAtDrAiN0dQX3",
} as const;
const id = (g: string) => `imp.${SOURCE_KEY}.${g}`;
export const IFC_FITTINGS_TRUNK_ID = id(G.trunk);
export const IFC_FITTINGS_ROUND_ID = id(G.round);
export const IFC_FITTINGS_UPRIGHT_ID = id(G.upright);
export const IFC_FITTINGS_UPRIGHT_TURNED_ID = id(G.uprightTurned);
export const IFC_FITTINGS_ELBOW_ID = id(G.elbow);
/** The supply system the import lands the ducts in: kept off the Showcase's air schematics, as other demo systems are. */
export const IFC_FITTINGS_SYSTEM_ID = id(SYSTEM);
export const IFC_FITTINGS_DRAIN_ID = id(G.drain);
export const IFC_FITTINGS_FLAT_DRAIN_ID = id(G.flatDrain);
export const IFC_FITTINGS_DRAIN_SYSTEM_ID = id(DRAIN_SYSTEM);
/** Every element the sheet's import lands: the four ducts and their four fittings, the two upright ducts, the elbow and its two ducts, and the two drains. */
export const IFC_FITTINGS_IDS = Object.values(G).map(id);

/** Far east, north of G-917's walls and slab. */
export const IFC_FITTINGS_ORIGIN = { x: 760_000, y: 420_000 } as const;
const X0 = IFC_FITTINGS_ORIGIN.x;
const Y0 = IFC_FITTINGS_ORIGIN.y;
/** The trunk's centre line, above Level 1. */
const Z = 3150;

const pt = (x: number, y: number, z: number): ImportPoint => ({ x: X0 + x, y: Y0 + y, z });
const MECHANICAL = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

function boundsOf(points: readonly ImportPoint[]) {
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  return { min, max };
}

/** A box from `a` to `b` (local mm), pushed along x: the extrusion the reader gives for a rectangle. */
function box(a: readonly [number, number, number], b: readonly [number, number, number]): ImportExtrusion {
  const [x0, y0, z0] = a;
  const [x1, y1, z1] = b;
  return { base: [pt(x0, y0, z0), pt(x0, y1, z0), pt(x0, y1, z1), pt(x0, y0, z1)], along: { x: x1 - x0, y: 0, z: 0 }, rectangle: { x: z1 - z0, y: y1 - y0 } };
}

/** An upright duct at `x`, `y` (local mm): a 600 by 300 rectangle, its 600 side turned `deg` from x, pushed up. */
function upright(x: number, y: number, deg: number): ImportExtrusion {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  const corner = (a: number, b: number) => pt(x + a * c - b * s, y + a * s + b * c, Z - 150);
  return { base: [corner(-300, -150), corner(300, -150), corner(300, 150), corner(-300, 150)], along: { x: 0, y: 0, z: 1200 }, rectangle: { x: 600, y: 300 } };
}

/** A round duct of `radius` from `a` along `along` (local mm), its section traced in 20 corners. */
function tube(a: readonly [number, number, number], along: ImportPoint, radius: number): ImportExtrusion {
  const l = Math.hypot(along.x, along.y, along.z);
  const u = { x: along.x / l, y: along.y / l, z: along.z / l };
  // Two directions square to the run.
  const e1 = Math.abs(u.z) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
  const e2 = { x: u.y * e1.z - u.z * e1.y, y: u.z * e1.x - u.x * e1.z, z: u.x * e1.y - u.y * e1.x };
  const centre = pt(...a);
  const base = Array.from({ length: 20 }, (_, i) => {
    const t = (i / 20) * 2 * Math.PI;
    return { x: centre.x + radius * (Math.cos(t) * e1.x + Math.sin(t) * e2.x), y: centre.y + radius * (Math.cos(t) * e1.y + Math.sin(t) * e2.y), z: centre.z + radius * (Math.cos(t) * e1.z + Math.sin(t) * e2.z) };
  });
  return { base, along, circle: { centre, radius } };
}

/** A port with no place, joined to `to`, as Revit's IFC2X3 export writes one. */
const port = (portId: string, to: string | null): ImportPort => ({ id: portId, name: portId.slice(-6), position: null, flow: "SOURCEANDSINK", connectedTo: to ? [to] : [], direction: null, across: null, domain: null, systemType: null, size: null });

function product(globalId: string, entity: "IfcDuctSegment" | "IfcDuctFitting", name: string, body: ImportExtrusion, ports: readonly ImportPort[]): ImportProduct {
  const points = body.base.flatMap((p) => [p, { x: p.x + body.along.x, y: p.y + body.along.y, z: p.z + body.along.z }]);
  const bounds = boundsOf(points);
  return {
    sourceId: globalId, entity, ...(entity === "IfcDuctFitting" ? { generalEntities: ["IfcFlowFitting"] } : {}), physical: true,
    predefinedType: null, objectType: null, name, longName: null, tag: null, storeyId: STOREY,
    typeId: null, typeName: null, hostId: null, groupIds: [SYSTEM],
    geometry: { extrusions: [body], bounds, unread: null },
    placement: { origin: { x: 0, y: 0, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
    properties: { Mechanical: MECHANICAL }, overall: { width: null, height: null }, material: null, ports,
  };
}

/** The elbow's corner and how far its openings are from it (local mm). */
const CORNER = [2000, 1200] as const;
const BEND = 150;

/** An elbow the reader knows only as one round section swept along one arc, with an opening placed on each duct's end and facing into it. */
function elbowProduct(): ImportProduct {
  const [x, y] = CORNER;
  const ends = [{ position: pt(x - BEND, y, Z), direction: { x: -1, y: 0, z: 0 } }, { position: pt(x, y + BEND, Z), direction: { x: 0, y: 1, z: 0 } }] as const;
  const ports: ImportPort[] = [{ ...port(`${G.elbow}-p1`, `${G.elbowIn}-p2`), ...ends[0] }, { ...port(`${G.elbow}-p2`, `${G.elbowOut}-p1`), ...ends[1] }];
  const elbow = product(G.elbow, "IfcDuctFitting", "Elbow 200", tube([x, y, Z], { x: 1, y: 0, z: 0 }, 100), ports);
  return { ...elbow, geometry: { extrusions: [], bounds: null, roundArc: { ends: [{ at: ends[0].position, out: ends[0].direction }, { at: ends[1].position, out: ends[1].direction }], sweepDeg: 90, bendRadiusMm: BEND, radiusMm: 100 }, unread: "a surfacecurvesweptareasolid shape" }, placement: { origin: pt(x, y, Z), xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds: null } };
}

/** The drain's ends (local mm): 4.8 m of plan at 1/4 in. per ft, the high end at a height no grid of a thousandth holds. */
const DRAIN_HIGH = [1200, -1700, 2900.000333] as const;
const DRAIN_PLAN_MM = 4800.07;
/** The flat drain's high end, 500 mm south of the other's: room for the size label between them. */
const FLAT_DRAIN_HIGH = [1200, -2200, 2900] as const;

function drainProduct(globalId: string, name: string, high: readonly [number, number, number], fall: number): ImportProduct {
  const drain = product(globalId, "IfcDuctSegment", name, tube(high, { x: DRAIN_PLAN_MM, y: 0, z: -DRAIN_PLAN_MM * fall }, 30.1625), []);
  return {
    ...drain, entity: "IfcPipeSegment", groupIds: [DRAIN_SYSTEM],
    properties: { MutinyBIM_Run: { diameter: 50.8, material: "pvc" } }, material: "PVC DWV, schedule 40", runSizing: { nominalMm: 50.8, material: "pvc" },
  };
}

/** The ducts and fittings as the IFC reader hands them to the importer. */
export function ifcFittingsSource(): ImportSource {
  const p = (g: string, n: number) => `${g}-p${n}`;
  const ducts = [
    // The trunk: 600 wide (y), 300 high (z), x 1000 to 7000; its west end joined to the cap, two takeoffs on it.
    product(G.trunk, "IfcDuctSegment", "Supply trunk 600x300", box([1000, -300, Z - 150], [7000, 300, Z + 150]), [port(p(G.trunk, 1), p(G.cap, 1)), port(p(G.trunk, 2), null), port(p(G.trunk, 3), p(G.sideTap, 1)), port(p(G.trunk, 4), p(G.topTap, 1))]),
    // A 25 mm plate as big as the duct on its west end.
    product(G.cap, "IfcDuctFitting", "Endcap", box([975, -300, Z - 150], [1000, 300, Z + 150]), [port(p(G.cap, 1), p(G.trunk, 1))]),
    // A 150 round branch north out of the side at x 3000, its centre 60 above the trunk's.
    product(G.sideTap, "IfcDuctFitting", "Takeoff", box([2875, 300, Z + 60 - 75], [3125, 350, Z + 60 + 75]), [port(p(G.sideTap, 1), p(G.trunk, 3)), port(p(G.sideTap, 2), p(G.sideBranch, 1))]),
    product(G.sideBranch, "IfcDuctSegment", "Branch 150", tube([3000, 350, Z + 60], { x: 0, y: 2650, z: 0 }, 75), [port(p(G.sideBranch, 1), p(G.sideTap, 2)), port(p(G.sideBranch, 2), null)]),
    // A 150 round branch up out of the top at x 5000, 150 south of the centre line.
    product(G.topTap, "IfcDuctFitting", "Takeoff", box([4925, -225, Z + 150], [5075, -75, Z + 200]), [port(p(G.topTap, 1), p(G.trunk, 4)), port(p(G.topTap, 2), p(G.topBranch, 1))]),
    product(G.topBranch, "IfcDuctSegment", "Branch 150 up", tube([5000, -150, Z + 200], { x: 0, y: 0, z: 1100 }, 75), [port(p(G.topBranch, 1), p(G.topTap, 2)), port(p(G.topBranch, 2), null)]),
    // A 250 round duct 3 m south, its east end capped with a 20 mm disc and drawn 0.05 mm higher than its west end.
    product(G.round, "IfcDuctSegment", "Supply 250", tube([1000, -3000, Z - 0.025], { x: 5000, y: 0, z: 0.05 }, 125), [port(p(G.round, 1), null), port(p(G.round, 2), p(G.roundCap, 1))]),
    product(G.roundCap, "IfcDuctFitting", "Endcap", tube([6000, -3000, Z + 0.025], { x: 20, y: 0, z: 0 }, 125), [port(p(G.roundCap, 1), p(G.round, 2))]),
    // Two upright ducts north of the trunk: one with its 600 side along x, one turned 30°.
    product(G.upright, "IfcDuctSegment", "Riser 600x300", upright(5400, 1900, 0), []),
    product(G.uprightTurned, "IfcDuctSegment", "Riser 600x300 turned 30", upright(6700, 1900, 30), []),
    // An elbow north-west of the trunk, between two 200 round ducts that stop at its openings.
    product(G.elbowIn, "IfcDuctSegment", "Supply 200", tube([800, CORNER[1], Z], { x: CORNER[0] - BEND - 800, y: 0, z: 0 }, 100), [port(p(G.elbowIn, 1), null), port(p(G.elbowIn, 2), p(G.elbow, 1))]),
    elbowProduct(),
    product(G.elbowOut, "IfcDuctSegment", "Supply 200 north", tube([CORNER[0], CORNER[1] + BEND, Z], { x: 0, y: 1500, z: 0 }, 100), [port(p(G.elbowOut, 1), p(G.elbow, 2)), port(p(G.elbowOut, 2), null)]),
  ];
  const system: ImportGroup = { sourceId: SYSTEM, entity: "IfcDistributionSystem", name: "Mechanical Supply Air 1", predefinedType: null, objectType: "Supply Air", memberIds: ducts.map((x) => x.sourceId), madeFrom: "the system name its pieces carry in their Revit property sets" };
  const sanitary: ImportGroup = { sourceId: DRAIN_SYSTEM, entity: "IfcDistributionSystem", name: "Sanitary 937", predefinedType: "WASTEWATER", objectType: null, memberIds: [G.drain, G.flatDrain], stated: { systemKind: "sanitary", classId: null } };
  return { id: SOURCE_KEY, label: "G-937 duct fittings (synthetic IFC)", disciplines: ["mechanical", "plumbing"], storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }], groups: [system, sanitary], products: [...ducts, drainProduct(G.drain, "Drain 2 at 1/4 per ft", DRAIN_HIGH, 1 / 48), drainProduct(G.flatDrain, "Flat drain 2 at 1/16 per ft", FLAT_DRAIN_HIGH, 1 / 192)], unreadable: [] };
}

/** The Showcase with the ducts and fittings landed as the importer lands them. */
export function showcaseIfcFittings(model: ModelState): ModelState {
  const plan = planIfcImport(ifcFittingsSource(), { model, referenceId: "showcase-ifc-fittings", sourceKey: SOURCE_KEY });
  for (const elementId of [...IFC_FITTINGS_IDS, IFC_FITTINGS_SYSTEM_ID, IFC_FITTINGS_DRAIN_SYSTEM_ID]) {
    if (!plan.records.some((r) => r.id === elementId)) throw new Error(`G-937: ${elementId} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`G-937: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  return landed.model;
}

/** Sheet G-937: the trunk in elevation under the note (its level heads to its right), the ducts in plan, and the drains in their own plan over their note, shown only here. */
export function showcaseIfcFittingsSheet(model: ModelState): Command[] {
  const landed = IFC_FITTINGS_IDS.filter((elementId) => model.elements[elementId]);
  const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
  return [
    { type: "create_group", groupId: GROUP, name: "G-937 Imported Duct Fittings", description: "Ducts, end caps, off-centre takeoffs, risers, an elbow and two drains from a synthetic IFC file; shown only on G-937.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: landed },
    {
      type: "create_view", viewId: PLAN, name: "Imported duct fittings: plan", viewType: "floor_plan",
      crop: { min: at(500, -3600), max: at(7500, 3400) },
      props: { level: "Level 1", scale: 50, discipline: "mechanical", groupDisplay: { [GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: ELEVATION, name: "Imported supply trunk: elevation", viewType: "elevation",
      crop: { min: { x: 800, y: 2700 }, max: { x: 7200, y: 4500 } },
      props: { scale: 50, discipline: "mechanical", groupDisplay: { [GROUP]: "show" }, section: { start: at(0, -1000), end: at(8000, -1000), depthMm: 2000, direction: 1 } },
    },
    {
      type: "create_view", viewId: DRAIN_PLAN, name: "Imported drains: plan", viewType: "floor_plan",
      crop: { min: at(800, -2450), max: at(6400, -1450) },
      props: { level: "Level 1", scale: 50, discipline: "plumbing", groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-937", name: "IMPORTED DUCT FITTINGS", discipline: "general", group: "Coordination", sortOrder: 937, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g937-ifc-fittings", ownerId: SHEET, at: { x: 19, y: 21 }, width: 290, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "DUCT FITTINGS FROM AN IFC FILE THAT LEAVES THEIR KIND UNSAID (mm)", bold: true }] },
        { runs: [{ text: "End caps: a 25 mm plate on the 600x300 trunk's west end and a 20 mm disc on the 250 round duct's east end come in as caps, with the original duct lengths preserved. The file draws the round duct 0.05 higher at its east end; it comes in level." }] },
        { runs: [{ text: "Takeoffs: the 150 branch out of the trunk's north side 60 above its centre line, and the one up out of its top 150 south of it, come in as taps set that far across the face. A takeoff that would stand past the face's edge, or a cap that isn't a thin plate the duct's own size, stays linked and says why." }] },
        { runs: [{ text: "Upright ducts: the two 600x300 risers north of the trunk, one with its 600 side east-west and one turned 30\u00b0, keep the turn the file draws." }] },
        { runs: [{ text: "Elbow: the 200 round elbow north-west of the trunk, one section swept along an arc, comes in because the arc runs from one of its openings to the other at the ducts' own size, and both ducts are drawn on to its corner." }] },
        { runs: [{ text: "Run ifc-fittings to list them with ifc.fittings(ctx, id), and a riser's turn with routes.section(ctx, id)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g937-ifc-fittings-plan", sheetId: SHEET, viewId: PLAN, center: { x: 250, y: 164 }, scale: 50, title: "none" },
    { type: "place_viewport", viewportId: "vp-g937-ifc-fittings-elev", sheetId: SHEET, viewId: ELEVATION, center: { x: 100, y: 95 }, scale: 50, title: "none" },
    {
      type: "create_text_note", itemId: "note-g937-ifc-fittings-drain", ownerId: SHEET, at: { x: 19, y: 184 }, width: 118, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "DRAINS AT AND UNDER THE LEAST SLOPE", bold: true }] },
        { runs: [{ text: "Upper: a PVC drain at 1:48, the minimum for its size. Lower: one the file draws at 1:192. It comes in as drawn, and no edit can make it flatter than that. Script: ifc-flat-drain." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g937-ifc-fittings-drain", sheetId: SHEET, viewId: DRAIN_PLAN, center: { x: 77, y: 168 }, scale: 50, title: "none" },
  ];
}
