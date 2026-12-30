// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, summarizeLinkedModels, withUpgradePolicy, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { defineScript, plumbing, routes, runScript, sliceModel, units, type RouteProposalReview } from "@permitzip/bim-script";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROUTE_PROPOSALS, ROUTE_PROPOSALS_ASK, ROUTE_PROPOSALS_ROWS } from "../src/seed/showcase-route-proposals";

const model = createShowcaseDemoModel();

it("keeps the isolated routing study out of the campus structure and quantity schedules", () => {
  for (const id of [ROUTE_PROPOSALS.columnId, ROUTE_PROPOSALS.footingId]) {
    expect(model.elements[id]).toMatchObject({ groupId: ROUTE_PROPOSALS.groupId });
  }
  for (const viewId of ["view-sched-footings", "view-sched-columns", "view-sched-column-pieces", "view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const ids = (rows.rowElementIds ?? rows.elementIds).flat();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => id.startsWith("p149-"))).toEqual([]);
  }
});

it("P-149 draws the way the review ranks first, and prints what it says of all three", async () => {
  const cut = withUpgradePolicy(() => true, () => executeCommand(model, { type: "delete_elements", ids: Object.keys(model.elements).filter((id) => id.startsWith(ROUTE_PROPOSALS.runId)) }));
  if (!cut.ok) throw new Error(cut.error.message);
  const linkedSources: LinkedSurfaceSource[] = summarizeLinkedModels([], cut.model.elements).map(({ id }) => ({ modelId: id, label: id, elements: [{ globalId: `${id}-w`, name: "Wall", ifcClass: "IFCWALL", kind: "wall", box: [0, 0, 0, 5000, 200, 3000] }] }));
  const { system, sizeMm, heightMm, clearanceMm, leastSlope, ways } = ROUTE_PROPOSALS_ASK;
  let review: RouteProposalReview | undefined;
  const script = defineScript({
    kind: "route", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      review = routes.reviewProposals(ctx, {
        clearance: units.mm(clearanceMm),
        proposals: ways.map((way) => ({ name: way.name, draw: () => {
          routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(units.mm(sizeMm), "pvc"), system, height: units.mm(heightMm), slope: { rise: units.in(way.slope), per: units.ft(1) }, points: way.points.map((p) => ({ x: units.mm(p.x), y: units.mm(p.y) })) });
        } })),
        checks: { fall: ({ pieces }) => {
          const falls = pieces.filter((id) => ctx.model.get(id)?.kind === "run_segment").map((segment) => plumbing.drainFall(ctx, { segment, upstream: "start", downstream: "end", design: { drop: units.in(leastSlope), per: units.ft(1), source: "Project" } }));
          // Points are kept to the nearest thousandth of a millimetre, so allow that much in the drop.
          return { outcome: falls.every((f) => f.modelledDropMm >= f.planMm * (leastSlope / 12) - 0.01) ? "meets" : "fails", detail: "Fall against the project's." };
        } },
      });
      ctx.report("done", true);
    },
  });
  await runScript(script, { slice: sliceModel(cut.model, script.manifest.reads, [], [], {}, { linkedSources }), values: {}, scriptHash: "p149" });
  expect(review?.proposals.map((p) => [p.name, p.status])).toEqual(ROUTE_PROPOSALS_ROWS.map((r) => [r.name, r.status]));
  expect(review?.proposals[1]?.findings.some((f) => f.with.includes(ROUTE_PROPOSALS.columnId))).toBe(true);
  expect(review?.proposals[2]?.reasons).toEqual(["Fall against the project's."]);
  expect(review?.proposals.map((p) => p.findings.some((f) => f.rule === "cleanout-required-missing"))).toEqual(ROUTE_PROPOSALS_ROWS.map((r) => r.open.startsWith("Cleanout")));
  for (const p of review?.proposals ?? []) expect(p.subjects.filter((s) => s.outcome === "not_checked").map((s) => s.subject)).toEqual(["vent", "support"]);
}, 90_000);

it("P-149 fits its sheet in both unit systems", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, ROUTE_PROPOSALS.sheetId, { projectName: "Showcase" }));
  if (process.env.WRITE_SHEET) require("node:fs").writeFileSync(process.env.WRITE_SHEET, svg);
  expect(svg).toMatch(/Runs into the column/i);
  // A nominal pipe size keeps its trade name in both.
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), ROUTE_PROPOSALS.sheetId).findings.filter((f) => f.kind !== "unit_leak" || f.source !== "nominal")).toEqual([]);
});
