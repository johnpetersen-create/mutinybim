// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { egressRoutes, parseEgressRoutes } from "@permitzip/bim-pack-architecture";
import { LINKED_ROOMS_SHOWCASE_SOURCE } from "../src/seed/showcase-linked-rooms";
import { createShowcaseDemoModel, SHOWCASE_STUDIO_IFC, showcaseInUnits } from "../src/seed/showcase";
import { ROAD_GRADING_SHOWCASE } from "../src/seed/showcase-road-grading";
import { SLOPE_TIE_IN_IDS } from "../src/seed/showcase-slope-tie-in";
import { EGRESS_ROUTE_OPTIONS, EGRESS_ROUTE_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-egress-routes";

describe("Showcase A-1150 egress routes", () => {
  const model = createShowcaseDemoModel();

  function walk(current: typeof model, withLinks = false) {
    const routes = parseEgressRoutes(EGRESS_ROUTE_OPTIONS.routes);
    if ("refused" in routes) throw new Error(routes.refused);
    const read = egressRoutes(current, { ...EGRESS_ROUTE_OPTIONS, routes, ...(withLinks ? { linked: [SHOWCASE_STUDIO_IFC, LINKED_ROOMS_SHOWCASE_SOURCE] } : {}), setAside: EGRESS_ROUTE_OPTIONS.setAside.split(", ") });
    if ("refused" in read) throw new Error(read.refused);
    return read;
  }

  it("walks the main building's named routes, and finds the sofa in one", () => {
    const read = walk(model);
    expect(read.routes.map((r) => [r.name, r.status])).toEqual([["Conference", "obstructed"], ["Studio front", "unknown"], ["Studio side", "unknown"]]);
    expect(read.linkedUnread).toEqual(["showcase-architecture", "showcase-rooms"]);
    expect(read.routes.slice(1).every(r => r.lengthMm === null)).toBe(true);
    const complete = walk(model, true);
    expect(complete.linkedUnread).toEqual([]);
    expect(complete.routes.map(r => r.status)).toEqual(["obstructed", "continuous", "continuous"]);
    expect(read.routes[0]?.legs[0]?.blockedBy).toEqual(["sofa-mezzanine-l2"]);
    expect(read.shared).toEqual([]);
    expect(complete.shared).toMatchObject([{ routes: ["Studio front", "Studio side"], until: "D104" }]);
    expect(read.unreadIds).toEqual([]);
    const aside = EGRESS_ROUTE_OPTIONS.setAside.split(", ");
    expect(aside).not.toContain(SLOPE_TIE_IN_IDS.ground);
    expect(aside).not.toContain(ROAD_GRADING_SHOWCASE.ground);
  });

  it("rechecks the C-126 survey when the same surface moves into the building", () => {
    const ground = model.elements[SLOPE_TIE_IN_IDS.ground];
    if (ground?.kind !== "civil.grading_surface" || ground.linearUnit !== "m") throw new Error("Missing C-126 ground in metres");
    const points = ground.points.map(p => ({ ...p, easting: p.easting - 1000, northing: p.northing - 445 }));
    const moved = { ...model, elements: { ...model.elements, [ground.id]: { ...ground, points } } };
    const read = walk(moved, true);
    expect(read.unreadIds).toContain(ground.id);
    expect(read.routes.map(r => r.status)).toEqual(["obstructed", "unknown", "unknown"]);
  });

  it("reports the C-131 survey as an obstruction when it stands across the exit with no proposed pad covering it", () => {
    const ground = model.elements[ROAD_GRADING_SHOWCASE.ground];
    const pad = model.elements["gs-proposed-pad"];
    if (ground?.kind !== "civil.grading_surface" || ground.linearUnit !== "ft") throw new Error("Missing C-131 ground in feet");
    if (pad?.kind !== "civil.grading_surface") throw new Error("Missing the proposed building pad");
    const points = ground.points.map(p => ({ ...p, easting: p.easting - 3300, northing: p.northing - 1750, elevation: p.elevation - 7 }));
    const moved = { ...model, elements: { ...model.elements, [ground.id]: { ...ground, points }, [pad.id]: { ...pad, role: "unassigned" as const } } };
    const read = walk(moved, true);
    expect(read.routes.map(r => r.status)).toEqual(["obstructed", "obstructed", "obstructed"]);
    for (const studio of read.routes.slice(1)) expect(studio.legs.flatMap(leg => leg.blockedBy)).toContain(ground.id);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const svg = sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }));
    expect(svg).toContain("STRETCH BY STRETCH");
    expect(svg).toMatch(/showcase-architecture/i);
    expect(svg).toMatch(/showcase-rooms/i);
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
