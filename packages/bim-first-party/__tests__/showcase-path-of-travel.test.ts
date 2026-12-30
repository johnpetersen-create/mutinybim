/** @jest-environment node */
import { measureRouteOfTravel, openingThroat, planObstaclesInBand, segmentOutlineDistance, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { MEASURED_ROUTE, MEASURED_ROUTE_NOTE, PATH_OF_TRAVEL_PLAN, PATH_OF_TRAVEL_SHEET, STUDIO_BASE_IDS, showcaseMeasuredRoute, showcasePathOfTravel, showcasePathsOfTravel } from "../src/seed/showcase-path-of-travel";

/**
 * A-1099: each Level 1 room of the main building routed to D101, D105 or the front door D107 for a 36 in.
 * body narrowing to 32 in. in a doorway, past everything the Showcase places there.
 */
describe("Showcase A-1099 path of travel", () => {
  const model = createShowcaseDemoModel();
  const study = showcasePathsOfTravel(model)!;

  it("routes the open rooms out, and finds the two that are shut in and the two doorways with something in them", () => {
    const by = Object.fromEntries(study.routes.map((r) => [r.origin.split(" ")[0], r]));
    expect(by["101"]).toMatchObject({ status: "reached", target: "D101" });
    expect(by["103"]).toMatchObject({ status: "reached", target: "D107", through: ["d-107"] });
    expect(by["104"]).toMatchObject({ status: "reached", target: "D107", through: ["d-104", "d-107"] });
    // The restroom's stalls and the studio's tables leave less than 36 in.
    expect(by["102"]?.status).toBe("not_found");
    expect(by["105"]?.status).toBe("not_found");
    // Two fused disconnects stand in front of D102; the column and core wall both reach into D105.
    expect(study.obstructed.find((d) => d.opening === "d-102")?.by).toEqual(["sd-1e", "sd-2d"]);
    expect(study.obstructed.find((d) => d.opening === "d-105")?.by).toEqual(["col-l1-2c", "w-l1-core"]);
  });

  it("keeps every piece of every route 18 in. clear, or 16 in. in a doorway, of everything in the band", () => {
    const read = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
    for (const r of study.routes) {
      if (r.status !== "reached") continue;
      expect(r.targetMovedMm).toBe(0);
      expect(r.minClearanceMm).toBeGreaterThanOrEqual(406.5 - 1e-6);
      for (let k = 0; k + 1 < r.route.length; k++) {
        let d = Infinity;
        for (const o of read.obstacles) d = Math.min(d, segmentOutlineDistance(r.route[k]!, r.route[k + 1]!, o.outline));
        expect(d).toBeGreaterThanOrEqual(406.5 - 1e-6);
      }
    }
  });

  it("walks the studio's floor inside its wall base: each base is its own strip, and every route is the one found without them", () => {
    const { obstacles } = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
    for (const id of STUDIO_BASE_IDS) {
      const strips = obstacles.filter((o) => o.id === id);
      expect(strips.length).toBeGreaterThan(1);
      expect(strips.filter((o) => o.grade !== "exact")).toEqual([]);
    }
    const elements = Object.fromEntries(Object.entries(model.elements).filter(([id]) => !STUDIO_BASE_IDS.some((base) => base === id)));
    expect(study.routes).toEqual(showcasePathsOfTravel({ ...model, elements })?.routes);
  });

  it("measures a marked route from the print room with the search's own check, and names the tables it squeezes between", () => {
    const m = showcaseMeasuredRoute(model)!;
    expect(m).toMatchObject({ status: "blocked", through: ["d-106", "d-104", "d-107"] });
    // Leg 4 runs between studio tables 3 and 4: 610 mm apart, under the 915 mm body.
    expect(m.blockedBy.filter((b) => b.leg === 3).map((b) => b.id).sort()).toEqual(["tbl-studio-3", "tbl-studio-4"]);
    expect(m.blockedBy.every((b) => b.grade === "exact" && b.distanceMm < 457.5)).toBe(true);
    // The tail is the studio's found route: no leg of it is in the way.
    expect(m.blockedBy.filter((b) => b.leg >= 5)).toEqual([]);
    const plan = showcasePathOfTravel(model).filter((c) => c.type === "add_drawing_item" && c.itemId.startsWith("a1099-measured-"));
    expect(plan).toHaveLength(MEASURED_ROUTE.length - 1);
    const note = JSON.stringify(showcasePathOfTravel(model).find((c) => c.type === "create_text_note" && c.itemId === MEASURED_ROUTE_NOTE));
    expect(note).toContain("MEASURED ROUTE: 105 ALONG A MARKED PATH");
    expect(note).toContain("Leg 4, from its centreline: tbl-studio-3 305 mm, tbl-studio-4 305 mm.");
  });

  it("gives each route the search found the same length when measured as given", () => {
    const read = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
    const throats = read.openings.map((o) => openingThroat(o, 457.5, 813));
    const reached = study.routes.flatMap((r) => (r.status === "reached" ? [r] : []));
    expect(reached.length).toBeGreaterThan(2);
    for (const r of reached) {
      const m = measureRouteOfTravel({ obstacles: read.obstacles, route: r.route, widthMm: 915, throats });
      expect(m).toMatchObject({ status: "clear", lengthMm: r.lengthMm, through: r.through, narrowest: r.narrowest });
    }
  });

  it("compares the same points on either side of a temporary opening without changing the real door", () => {
    const before = JSON.stringify(model.elements["d-101"]);
    const note = showcasePathOfTravel(model).find((c) => c.type === "create_text_note");
    expect(JSON.stringify(note)).toContain("Before the cut, no route found. With a temporary door, route found.");
    expect(JSON.stringify(model.elements["d-101"])).toEqual(before);
  });

  it("identifies unread geometry in the study and on the printed note", () => {
    expect(study.unread).toContain("gs-existing-grade");
    const note = showcasePathOfTravel(model).find((c) => c.type === "create_text_note");
    expect(JSON.stringify(note)).toContain("Incomplete check.");
    expect(JSON.stringify(note)).toContain("Reached door target shift: max 0 mm.");
    expect(JSON.stringify(note)).toContain("gs-existing-grade");
  });

  it.each(["imperial", "metric"] as const)("keeps A-1099 legible with %s project units", (units) => {
    const proof = sheetProof(showcaseInUnits(model, units), PATH_OF_TRAVEL_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(proof.findings).toEqual([]);
  });

  it("draws the routes on a Level 1 plan placed on A-1099", () => {
    const els = Object.values(model.elements);
    expect(model.elements[PATH_OF_TRAVEL_SHEET]).toMatchObject({ kind: "sheet", number: "A-1099" });
    expect(els.some((e) => e.kind === "viewport" && e.sheetId === PATH_OF_TRAVEL_SHEET && e.viewId === PATH_OF_TRAVEL_PLAN)).toBe(true);
    expect(els.filter((e) => e.kind === "drawing_item" && e.ownerId === PATH_OF_TRAVEL_PLAN).length).toBeGreaterThanOrEqual(6);
  });
});
