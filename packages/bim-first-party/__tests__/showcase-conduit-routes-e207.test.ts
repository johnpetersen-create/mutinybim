// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { executeCommand, straightPiece, sheetProof, summarizeLinkedModels, withUpgradePolicy, type LinkedSurfaceSource, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units, type ConduitRouteSuggestions } from "@permitzip/bim-script";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { CONDUIT_ROUTES_ASK, CONDUIT_ROUTES_COLUMN, CONDUIT_ROUTES_NOTE, CONDUIT_ROUTES_ROWS, CONDUIT_ROUTES_RUN, CONDUIT_ROUTES_SHEET } from "../src/seed/showcase-conduit-routes";

const linkedIds = (model: ModelState) => summarizeLinkedModels([], model.elements).map((l) => l.id);

describe("Showcase E-207 conduit routes", () => {
  const model = createShowcaseDemoModel();

  it("draws the first route the kit suggests, and prints what it found", async () => {
    // The same question, before the conduit was drawn.
    const drawn = Object.values(model.elements).filter((el): el is RunSegment | RunFitting => (el.kind === "run_segment" || el.kind === "run_fitting") && el.id.startsWith(CONDUIT_ROUTES_RUN));
    const ids = Object.keys(model.elements).filter((id) => id.startsWith(CONDUIT_ROUTES_RUN));
    const cut = withUpgradePolicy(() => true, () => executeCommand(model, { type: "delete_elements", ids }));
    if (!cut.ok) throw new Error(cut.error.message);
    const before: ModelState = cut.model;
    const { system, heightMm, tradeSizeMm, clearanceMm, start, end, region } = CONDUIT_ROUTES_ASK;
    const at = (p: { x: number; y: number }) => ({ x: units.mm(p.x), y: units.mm(p.y) });
    // The linked building, as a host sends it: one wall of it, on the campus far from this conduit.
    const linkedSources: LinkedSurfaceSource[] = linkedIds(before).map((modelId) => ({ modelId, label: modelId, elements: [{ globalId: `${modelId}-w`, name: "Wall", ifcClass: "IFCWALL", kind: "wall", box: [0, 0, 0, 5000, 200, 3000] }] }));
    let found: ConduitRouteSuggestions | undefined;
    const script = defineScript({
      kind: "route", reads: { all: true, linked: true }, parameters: {},
      run(ctx) {
        found = routes.suggestConduit(ctx, {
          level: "L1", size: { shape: "conduit", tradeSizeMm, conduitType: "emt" }, system, height: units.mm(heightMm),
          start: { at: at(start), facingDeg: 0 }, end: { at: at(end), facingDeg: 180 }, region: { min: at(region.min), max: at(region.max) }, clearance: units.mm(clearanceMm),
        });
        ctx.report("found", found.status);
      },
    });
    await runScript(script, { slice: sliceModel(before, script.manifest.reads, [], [], {}, { linkedSources }), values: {}, scriptHash: "e207" });
    if (!found) throw new Error("no answer");
    expect(found.unread).toEqual([]);
    const row = (c: ConduitRouteSuggestions["suggestions"][number]) => ({ length: units.in_(c.length, "ft").toFixed(1), bends: c.bends, bendDeg: c.bendDeg });
    expect([...found.suggestions, ...found.rejected].map(row)).toEqual(CONDUIT_ROUTES_ROWS.map(({ length, bends, bendDeg }) => ({ length, bends, bendDeg })));
    expect(found.rejected[0]).toMatchObject({ status: "blocked", near: [{ id: CONDUIT_ROUTES_COLUMN }] });

    const corners = (found.suggestions[0]?.points ?? []).map((p) => [units.in_(p.x, "mm"), units.in_(p.y, "mm")] as const);
    // Five straights, and a bend on each corner between the two ends.
    const places = drawn.flatMap((el) => (el.kind === "run_segment" ? [el.start, el.end] : [el.position]));
    expect(drawn).toHaveLength(2 * corners.length - 3);
    for (const el of drawn) {
      if (el.kind === "run_segment") expect(straightPiece(model.elements, el).lengthMm).toBeGreaterThanOrEqual(model.settings.minStraightMm - 1e-6);
    }
    for (const [x, y] of corners) expect(Math.min(...places.map((p) => Math.hypot(p.x - x, p.y - y)))).toBeLessThan(0.5);
  }, 60_000);

  it("says what wasn't checked, and overlaps nothing", () => {
    const note = JSON.stringify(model.elements[CONDUIT_ROUTES_NOTE]);
    expect(note).toContain("THE SEARCH IS LIMITED");
    expect(note).toContain("CODE RULES ARE NOT CHECKED");
    expect(sheetProof(model, CONDUIT_ROUTES_SHEET).findings).toEqual([]);
  });
});
