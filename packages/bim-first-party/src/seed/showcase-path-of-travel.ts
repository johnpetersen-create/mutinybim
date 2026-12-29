// SPDX-License-Identifier: Apache-2.0
import {
  doorwayObstructions,
  findPathsOfTravel,
  measureRouteOfTravel,
  openingThroat,
  phaseStandingOf,
  planObstaclesInBand,
  spaceOutlines,
  standingPoint,
  unitSystemOf,
  type UnitSystem,
  type Command,
  type ModelState,
  type PathOfTravel,
  type RouteOfTravel,
  type Vec2,
} from "@permitzip/bim-kernel";
import { SWEEP_KIND, encodeSweepPoints } from "@permitzip/bim-pack-architecture";

/**
 * A-1099: path of travel on the main building's Level 1. From the most open spot
 * in each room (never in a column or under a table) to the nearest of its three
 * exterior doors, D101, D105 and the front door D107, for a 36 in. body that narrows to 32 in. in a
 * doorway: round the walls, columns, desks, tables, casework and equipment that
 * stand between 50 mm and 2 m above the floor. Each route is checked exactly, and
 * the plan draws it; the note gives its length, the doors it goes through and the
 * narrowest place outside a doorway with what bounds it. The same kernel check
 * runs from a script as `building.pathOfTravel`. A layout check, not a code
 * determination.
 *
 * A second study measures a route a reviewer marks by hand (`building.measurePathOfTravel`): from the print room,
 * where the search finds no route, out through D106, between the studio tables, through D104 and out the front
 * door. The plan draws it dashed; the note gives its length and every leg that comes too close to something.
 *
 * The studio's wall base (`showcaseStudioBase`) runs round the room from door to door.
 * It blocks the 12 mm strip it stands on, never the floor it goes round.
 */
export const PATH_OF_TRAVEL_SHEET = "sheet-a1099-path-of-travel";
export const PATH_OF_TRAVEL_PLAN = "view-a1099-path-of-travel";
export const MEASURED_ROUTE_NOTE = "note-a1099-measured-route";
const MEASURED_NOTE_AT = { x: 20, y: 34 };
const MEASURED_NOTE_WIDTH = 100;
const EXITS = ["d-101", "d-105", "d-107"] as const;
const WIDTH = 915;
const DOOR_WIDTH = 813;

export const STUDIO_BASE_IDS = ["base-studio-north", "base-studio-south"] as const;

/** A 100 mm wall base round the design studio from door to door, following its walls, storefront sills and columns, on the room's side (right of the path). */
export function showcaseStudioBase(model: ModelState): Command[] {
  if (!["w-l1-studio-div", "w-l1-n-east", "w-l1-print-w", "w-l1-print-s", "w-l1-s-east-solid", "w-l1-s-east-glass", "w-l1-e-glass", "w-l1-e-solid"].every((id) => model.elements[id]?.kind === "wall")) return [];
  const section = encodeSweepPoints([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: -12, y: 100 }, { x: -12, y: 0 }]);
  const paths: readonly (readonly [string, string, readonly Vec2[]])[] = [
    [STUDIO_BASE_IDS[0], "WB-1", [{ x: 10427, y: 4400 }, { x: 10427, y: 8407 }, { x: 14263, y: 8407 }, { x: 14263, y: 6185 }, { x: 15180, y: 6185 }]],
    [STUDIO_BASE_IDS[1], "WB-2", [
      { x: 16216, y: 6185 }, { x: 16942, y: 6185 }, { x: 16942, y: 4572 }, { x: 17006, y: 4572 }, { x: 17006, y: 4369 }, { x: 16967, y: 4369 }, { x: 16967, y: 4165 },
      { x: 17006, y: 4165 }, { x: 17006, y: 102 }, { x: 16967, y: 102 }, { x: 16967, y: 64 }, { x: 12192, y: 64 }, { x: 12192, y: 127 }, { x: 10427, y: 127 }, { x: 10427, y: 2606 },
    ]],
  ];
  return paths.map(([elementId, mark, points]) => ({
    type: "create_element", elementId, kind: SWEEP_KIND, levelId: "L1", placement: { kind: "polyline", points: [...points] },
    values: { "architecture.sweep_section": section, "architecture.base_offset_mm": 0, "material.id": "architecture.wood_oak", mark },
  }));
}

/** The routes, or null when the main building isn't in the model. */
export function showcasePathsOfTravel(model: ModelState, unitSystem: UnitSystem = unitSystemOf(model)): {
  readonly unread: readonly string[];
  readonly routes: readonly PathOfTravel[]; readonly area: { min: Vec2; max: Vec2 }; readonly exits: Record<string, string>;
  readonly obstructed: readonly { readonly opening: string; readonly by: readonly string[] }[];
} | null {
  if (!EXITS.every((id) => model.elements[id]) || model.elements["L1"]?.kind !== "level") return null;
  const read = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
  const rooms = Object.values(model.elements)
    .filter((e) => e.kind === "space" && e.levelId === "L1" && /^10\d$/.test(e.number ?? ""))
    .sort((a, b) => ((a as { number: string }).number < (b as { number: string }).number ? -1 : 1));
  const origins = rooms.flatMap((s) => {
    if (s.kind !== "space") return [];
    const spot = spaceOutlines(model.elements, s).map((o) => standingPoint(o, read.obstacles)).filter((p) => p !== null).sort((a, b) => b.clearanceMm - a.clearanceMm)[0];
    return spot ? [{ id: `${s.number} ${s.name}`, at: spot.at }] : [];
  });
  const outlines = rooms.flatMap((s) => (s.kind === "space" ? spaceOutlines(model.elements, s) : [])).flat();
  if (!origins.length || !outlines.length) return null;
  const area = {
    min: { x: Math.min(...outlines.map((p) => p.x)) - 3000, y: Math.min(...outlines.map((p) => p.y)) - 3000 },
    max: { x: Math.max(...outlines.map((p) => p.x)) + 3000, y: Math.max(...outlines.map((p) => p.y)) + 3000 },
  };
  const doors = read.openings.filter((o) => (EXITS as readonly string[]).includes(o.id));
  const res = findPathsOfTravel({
    unitSystem,
    obstacles: read.obstacles,
    origins,
    targets: doors.map((o) => ({ id: o.mark || o.id, at: o.center, snapMm: 0 })),
    widthMm: WIDTH,
    throats: read.openings.map((o) => openingThroat(o, WIDTH / 2, DOOR_WIDTH)),
    area,
  });
  const inArea = (p: Vec2) => p.x >= area.min.x && p.x <= area.max.x && p.y >= area.min.y && p.y <= area.max.y;
  const obstructed = doorwayObstructions(read, WIDTH / 2).filter((d) => {
    const doorway = read.openings.find((o) => o.id === d.opening);
    if (!doorway) throw new Error(`showcase: A-1099 has no opening ${d.opening}`);
    return inArea(doorway.center);
  });
  return { unread: read.unread, routes: res.routes, area, exits: Object.fromEntries(read.openings.map((o) => [o.id, o.mark || o.id])), obstructed };
}

/** The marked route: the print room's most open spot, out through D106, between studio tables 3 and 4, and on along the studio route to D107. */
export const MEASURED_ROUTE: readonly Vec2[] = [
  { x: 14976, y: 6898 }, { x: 15698, y: 6898 }, { x: 15698, y: 5900 }, { x: 13716, y: 5900 }, { x: 13716, y: 3648 },
  { x: 11739, y: 3648 }, { x: 10075, y: 3025 }, { x: 9675, y: 2625 }, { x: 8975, y: 1475 }, { x: 7925, y: 25 }, { x: 7924, y: 0 },
];

/** The marked route measured with the same exact check as the search, or null when the main building isn't in the model. */
export function showcaseMeasuredRoute(model: ModelState): RouteOfTravel | null {
  if (!["d-104", "d-106", "d-107"].every((id) => model.elements[id]) || model.elements["L1"]?.kind !== "level") return null;
  const read = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
  return measureRouteOfTravel({
    obstacles: read.obstacles, route: MEASURED_ROUTE, widthMm: WIDTH,
    throats: read.openings.map((o) => openingThroat(o, WIDTH / 2, DOOR_WIDTH)),
  });
}

const metres = (mm: number) => `${(mm / 1000).toFixed(2)} m`;

function nameOf(model: ModelState, id: string | null): string {
  if (!id) return "nothing within 20 m";
  const el = model.elements[id] as { mark?: unknown; label?: unknown; name?: unknown; typeName?: unknown; kind?: string } | undefined;
  for (const v of [el?.mark, el?.label, el?.name, el?.typeName]) if (typeof v === "string" && v.trim()) return v;
  return el?.kind === "wall" ? `wall ${id}` : id;
}

/** A separate what-if on A-1099. Keep the actual D101 geometry and change
 * only its phase assignments in a local copy. The two points never move. */
export function temporaryCrossing(model: ModelState): string {
  const door = model.elements["d-101"], level = model.elements.L1;
  const wall = door?.kind === "opening" && model.elements[door.hostId];
  if (door?.kind !== "opening" || !wall || wall.kind !== "wall" || level?.kind !== "level") return "D101 geometry unavailable";
  const isolated: ModelState = {
    ...model, connections: [],
    elements: {
      L1: level,
      [wall.id]: { ...wall, phaseCreated: "phase-existing" },
      [door.id]: { ...door, phaseCreated: "phase-new", phaseDemolished: "phase-new" },
    },
  };
  const { x, y } = door.position;
  const results = ["phase-existing", "phase-new"].map((phaseId) => {
    const standing = phaseStandingOf(isolated, { phaseId }, true);
    const read = planObstaclesInBand(isolated, level.id, { bottomMm: 50, topMm: 2000 }, standing);
    if (read.unread.length) return "unknown";
    const route = findPathsOfTravel({
      obstacles: read.obstacles, widthMm: WIDTH, snapMm: 0,
      origins: [{ id: "inside", at: { x, y: y + 1000 } }],
      targets: [{ id: "outside", at: { x, y: y - 1000 } }],
      throats: read.openings.map((o) => openingThroat(o, WIDTH / 2, DOOR_WIDTH)),
      area: { min: { x: x - 1000, y: y - 1500 }, max: { x: x + 1000, y: y + 1500 } },
      unitSystem: "metric",
    }).routes[0];
    return route?.status === "reached" ? "route found" : "no route found";
  });
  return `D101 wall alone, fixed points 1 m each side. Before the cut, ${results[0]}. With a temporary door, ${results[1]}.`;
}

export function showcasePathOfTravel(model: ModelState): Command[] {
  // The note is a fixed study snapshot. Label SI inputs and results together so it
  // stays accurate when the model is later switched to another display system.
  const study = showcasePathsOfTravel(model, "metric");
  if (!study) return [];
  const cmds: Command[] = [
    { type: "create_view", viewId: PATH_OF_TRAVEL_PLAN, name: "Level 1 path of travel", viewType: "floor_plan",
      crop: { min: { x: study.area.min.x + 1500, y: study.area.min.y + 1500 }, max: { x: study.area.max.x - 1500, y: study.area.max.y - 1500 } },
      props: {
        level: "Level 1", discipline: "architecture", scale: 96, showReferenceDisciplines: [],
        // Retain the actual obstacles, room labels and openings. Unrelated service
        // marks and section cuts compete with the route lines at this scale.
        hiddenCategories: ["grids", "run_labels", "part_marks"],
        showClearanceLabels: false,
      } },
  ];
  // Keep the door mark clear of the two disconnect symbols at this opening.
  const door = model.elements["d-102"];
  if (door?.kind === "opening") {
    cmds.push({
      type: "add_drawing_item", itemId: "tag-a1099-d102", ownerId: PATH_OF_TRAVEL_PLAN, shape: "tag",
      points: [{ x: door.position.x - 900, y: door.position.y }],
      tag: { elementId: door.id, template: "mark", textSizeMm: 2, leader: true },
    });
  }
  const lines: string[] = [];
  const reachedTargets = study.routes.flatMap((r) => r.status === "reached" ? [r.targetMovedMm] : []);
  const targetShift = reachedTargets.length ? ` Reached door target shift: max ${Math.round(Math.max(...reachedTargets))} mm.` : "";
  study.routes.forEach((r, i) => {
    if (r.status === "reached") {
      const [start, ...rest] = r.route;
      if (!start) throw new Error(`showcase: A-1099 route from ${r.origin} has no points`);
      let from = start;
      rest.forEach((to, k) => {
        cmds.push({ type: "add_drawing_item", itemId: `a1099-route-${i}-${k}`, ownerId: PATH_OF_TRAVEL_PLAN, shape: "line", points: [from, to], lineStyle: { weight: "wide" } });
        from = to;
      });
      cmds.push({ type: "add_drawing_item", itemId: `a1099-start-${i}`, ownerId: PATH_OF_TRAVEL_PLAN, shape: "circle", points: [start, { x: start.x + 250, y: start.y }], lineStyle: { weight: "wide" } });
      const pinch = r.narrowest ? `narrowest ${metres(r.narrowest.widthMm)} between ${nameOf(model, r.narrowest.between[0])} and ${nameOf(model, r.narrowest.between[1])}` : "no width reading outside doorways";
      const via = r.through.map((t) => study.exits[t] ?? t).filter((door) => door !== r.target).join(", ");
      lines.push(`${r.origin}: ${metres(r.lengthMm)} to ${r.target}${via ? ` through ${via}` : ""}; ${pinch}.`);
    } else {
      lines.push(`${r.origin}: ${r.status.replace("_", " ").toUpperCase()}. ${r.message}`);
    }
  });
  const measured = showcaseMeasuredRoute(model);
  const measuredLines: string[] = [];
  if (measured) {
    MEASURED_ROUTE.slice(1).forEach((to, k) => {
      const from = MEASURED_ROUTE[k];
      if (!from) throw new Error("showcase: A-1099 measured route has a gap");
      cmds.push({ type: "add_drawing_item", itemId: `a1099-measured-${k}`, ownerId: PATH_OF_TRAVEL_PLAN, shape: "line", points: [from, to], lineStyle: { weight: "medium", pattern: "dashed" } });
    });
    // Each leg once, by what comes nearest it.
    const legs = new Map<number, string[]>();
    for (const b of measured.blockedBy) legs.set(b.leg, [...(legs.get(b.leg) ?? []), `${nameOf(model, b.id)} ${b.distanceMm === 0 ? "in the way" : `${Math.round(b.distanceMm)} mm`}`]);
    const via = measured.through.map((t) => study.exits[t] ?? t).join(", ");
    measuredLines.push(`Dashed, through ${via}: ${metres(measured.lengthMm)}, ${measured.status.replace("_", " ").toUpperCase()}. The same exact check as the routes found, on points given, with no search. Closer than ${WIDTH / 2} mm (${DOOR_WIDTH / 2} mm in a doorway):`);
    for (const [leg, what] of legs) measuredLines.push(`Leg ${leg + 1}, from its centreline: ${what.slice(0, 3).join(", ")}${what.length > 3 ? ` and ${what.length - 3} more` : ""}.`);
  }
  cmds.push(
    { type: "create_sheet", sheetId: PATH_OF_TRAVEL_SHEET, number: "A-1099", name: "PATH OF TRAVEL", discipline: "architecture", group: "Architectural", sortOrder: 1099, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1099-plan", sheetId: PATH_OF_TRAVEL_SHEET, viewId: PATH_OF_TRAVEL_PLAN, center: { x: 125, y: 150 } },
    {
      type: "create_text_note", itemId: "note-a1099-path-of-travel", ownerId: PATH_OF_TRAVEL_SHEET, at: { x: 240, y: 34 }, width: 108, textSize: 2.05,
      paragraphs: [
        { runs: [{ text: "PATH OF TRAVEL: LEVEL 1 ROOMS TO D101, D105 AND D107", bold: true }] },
        { runs: [{ text: `Study inputs: ${WIDTH} mm route, ${DOOR_WIDTH} mm in doorways. Obstacles checked from 50 mm to 2 m above the floor. Widths sampled outside doorways.${targetShift}` }] },
        ...(study.unread.length ? [{ runs: [{ text: `Incomplete check. Review ${study.unread.slice(0, 3).join(", ")}${study.unread.length > 3 ? " and " + (study.unread.length - 3) + " more" : ""} before relying on these routes.`, bold: true }] }] : []),
        ...lines.map((text) => ({ runs: [{ text }] })),
        ...study.obstructed.map((d) => ({ runs: [{ text: `In doorway ${study.exits[d.opening] ?? d.opening}: ${d.by.map((id) => nameOf(model, id)).join(", ")}.`, bold: true }] })),
        ...(STUDIO_BASE_IDS.every((id) => model.elements[id]) ? [{ runs: [{ text: "Wall bases WB-1 and WB-2 run round the design studio. Each blocks the strip it stands on, not the floor inside it." }] }] : []),
        { runs: [{ text: "TEMPORARY CROSSING STUDY", bold: true }] },
        { runs: [{ text: temporaryCrossing(model) }] },
        { runs: [{ text: "Layout check only, not a code determination. Recheck after the layout changes.", italic: true }] },
      ],
    },
  );
  if (measuredLines.length) {
    cmds.push({
      type: "create_text_note", itemId: MEASURED_ROUTE_NOTE, ownerId: PATH_OF_TRAVEL_SHEET, at: MEASURED_NOTE_AT, width: MEASURED_NOTE_WIDTH, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "MEASURED ROUTE: 105 ALONG A MARKED PATH", bold: true }] },
        ...measuredLines.map((text) => ({ runs: [{ text }] })),
      ],
    });
  }
  return cmds;
}
