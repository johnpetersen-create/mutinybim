// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { executeCommand, sheetProof, withUpgradePolicy, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units, type RouteComparison } from "@permitzip/bim-script";
import { copyOfShowcase } from "../src/seed/showcase-copy";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
import { ROUTE_COMPARE_ASK, ROUTE_COMPARE_NOTE, ROUTE_COMPARE_ROWS, ROUTE_COMPARE_RUN, ROUTE_COMPARE_SHEET, ROUTE_COMPARE_TABLE, ROUTE_COMPARE_WALL } from "../src/seed/showcase-route-compare";

describe("Showcase M-155 route options compared", () => {
  const model = copyOfShowcase();

  it("draws the choice the kit ranks first, and prints what it found", async () => {
    // The same question, before the busway was drawn.
    const ids = Object.keys(model.elements).filter((id) => id.startsWith(ROUTE_COMPARE_RUN));
    const cut = withUpgradePolicy(() => true, () => executeCommand(model, { type: "delete_elements", ids }));
    if (!cut.ok) throw new Error(cut.error.message);
    const before: ModelState = cut.model;
    const { system, size, elevationMm, clearanceMm, start, end, choices } = ROUTE_COMPARE_ASK;
    const at = (p: { x: number; y: number }) => ({ x: units.mm(p.x), y: units.mm(p.y) });
    let found: RouteComparison | undefined;
    const script = defineScript({
      kind: "route", reads: { all: true }, parameters: {},
      run(ctx) {
        found = routes.comparePreview(ctx, {
          level: "L1", system, size, elevation: units.mm(elevationMm), start: at(start), end: at(end), minimumClearance: units.mm(clearanceMm),
          obstacles: [ROUTE_COMPARE_WALL], choices: choices.map((c) => ({ id: c.id, via: c.via.map(at) })),
        });
        ctx.report("found", found.status);
      },
    });
    // A model server that stores profile paths, as the Showcase's own does.
    await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(before, script.manifest.reads, [], ["routing:profile_paths"], {}), values: {}, scriptHash: "m155" }));
    if (!found) throw new Error("no answer");
    const m = (v: RouteComparison["choices"][number]["length"]) => (v ? units.in_(v, "m").toFixed(2) : "-");
    expect(found.choices.map((c) => ({ choice: c.id, status: c.status, length: m(c.length), straight: m(c.straightLength), fittings: c.fittings === null ? "-" : String(c.fittings) })))
      .toEqual(ROUTE_COMPARE_ROWS.map(({ choice, length, straight, fittings }, i) => ({ choice, status: ["blocked", "too_close", "clear", "refused"][i], length, straight, fittings })));
    expect(found).toMatchObject({ best: "north", ranked: ["north"] });
    expect(units.in_(found.choices[1]?.near[0]?.gap ?? units.mm(NaN), "mm")).toBeCloseTo(100, 1);

    // The drawn busway is the best choice's route, piece for piece.
    const drawn = Object.values(model.elements).filter((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith(ROUTE_COMPARE_RUN));
    const corners = [start, ...choices[2].via, end];
    expect(drawn).toHaveLength(corners.length - 1);
    for (const item of [model.elements[ROUTE_COMPARE_WALL], ...drawn]) {
      expect(isShowcaseStudyGroup(item?.groupId)).toBe(true);
    }
    for (const seg of drawn) expect(seg.start.z).toBeCloseTo(elevationMm, 3);
    expect(JSON.stringify(model.elements[ROUTE_COMPARE_TABLE])).toContain("Clear, ranked 1, drawn here");
  }, 120_000);

  it("says what wasn't checked, and overlaps nothing", () => {
    const note = JSON.stringify(model.elements[ROUTE_COMPARE_NOTE]);
    expect(note).toContain("ONLY THE WALL NAMED WAS MEASURED");
    expect(note).toContain("CODE RULES ARE NOT CHECKED");
    expect(sheetProof(model, ROUTE_COMPARE_SHEET).findings).toEqual([]);
  });
});
