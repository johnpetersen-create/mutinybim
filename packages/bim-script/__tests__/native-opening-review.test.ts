/** @jest-environment node */
import {
  DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, GRAPH_DETERMINATIONS_FEATURE, UNDERLAYS_CAD_3D_FEATURE,
  asRevision, planCommit, withUpgradePolicy, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, equipment, parts, routes, runScript, searchReference, sliceModel, units, type OpeningReviewSchedule, type ScriptContext } from "../src";

const FEATURES = SERVER_FEATURES;
const READS = { levels: true, kinds: ["opening", "wall", "determination", "drawing_underlay", "part", "part_type", "run_segment", "mep_system", "sheet"] };
const EMPTY: ModelState = { modelId: "opening-review-synthetic", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const fixedTime = () => "2026-12-05T12:00:00.000Z";

async function preview(model: ModelState, run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:native-opening-review" });
}

function commit(model: ModelState, command: Command): ModelState {
  const outcome = withUpgradePolicy((feature) => FEATURES.includes(feature), () =>
    planCommit(model, [], {
      baseRevision: model.revision, idempotencyKey: `test-reviewed-opening-${model.revision}`,
      actor: { id: "sample-reviewer", kind: "human", name: "Sample reviewer" }, command,
    }, fixedTime));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}

function apply(model: ModelState, result: Awaited<ReturnType<typeof preview>>): ModelState {
  if (result.kind !== "edits") throw new Error("expected editable preview");
  return result.batches.reduce((state, batch) => commit(state, batch), model);
}

async function fixture() {
  let openingId = "", hostId = "", equipmentId = "", runId = "", run2Id = "", sheetId = "";
  const model = apply(EMPTY, await preview(EMPTY, (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
    const wall = building.walls(ctx, { level, points: [{ x: units.mm(0), y: units.mm(0) }, { x: units.mm(4000), y: units.mm(0) }], thickness: units.mm(150), height: units.mm(2600) });
    hostId = wall.element(1);
    openingId = building.door(ctx, { wall: hostId, along: units.mm(1700), width: units.mm(900), height: units.mm(2000), mark: "D-101" });
    for (const id of ["dxf-1", "dxf-2"]) {
      documents.linkCad(ctx, { id, name: `${id}.dxf`, format: "dxf", host: { kind: "level", level },
        vectors: { unit: "mm", layers: [{ name: "A-OPENING" }], segments: [{ x1: 0, y1: 0, x2: 900, y2: 0 }] } });
    }
    const unitType = parts.part("Supply unit", { type: "Opening review fixture", category: "mechanical_equipment" })
      .box({ length: units.mm(800), width: units.mm(500), height: units.mm(1000) })
      .build();
    equipmentId = equipment.place(ctx, {
      id: "ahu-1", level, type: "test.opening-review.ahu", definition: unitType,
      at: { x: units.mm(1700), y: units.mm(-800) }, mark: "AHU-1",
    }).id;
    const duct = routes.along(ctx, {
      level, domain: "duct", system: { id: "sys-supply", kind: "supply_air", name: "Supply" },
      size: routes.rect(units.mm(600), units.mm(400)), height: units.mm(1200),
      points: [{ x: units.mm(1700), y: units.mm(-400) }, { x: units.mm(1700), y: units.mm(400) }],
    });
    runId = duct.segment(1);
    const duct2 = routes.along(ctx, {
      level, domain: "duct", system: { id: "sys-return", kind: "return_air", name: "Return" },
      size: routes.round(units.mm(300)), height: units.mm(1500),
      points: [{ x: units.mm(2100), y: units.mm(-400) }, { x: units.mm(2100), y: units.mm(400) }],
    });
    run2Id = duct2.segment(1);
    sheetId = documents.sheet(ctx, { number: "A-901", name: "Opening test sheet" });
  }));
  const review = { openingId, owner: "Architecture", decidedBy: "Sample reviewer", reason: "Confirm the currently shown opening." };
  return { model, review, hostId, equipmentId, runId, run2Id, sheetId };
}

function report(result: Awaited<ReturnType<typeof preview>>): OpeningReviewSchedule | undefined {
  return result.report?.find((row) => row.label === "Opening schedule")?.value as OpeningReviewSchedule | undefined;
}
async function read(model: ModelState, active?: readonly string[]): Promise<OpeningReviewSchedule | undefined> {
  return report(await preview(model, (ctx) => { ctx.report("Opening schedule", documents.reviewedOpenings(ctx, active)); }));
}

it("withholds unapproved and unapplied reviews, then restores one explicit approved row while retaining the prior history", async () => {
  const { model, review, hostId } = await fixture();
  const drafted = apply(model, await preview(model, (ctx) => {
    documents.recordOpeningReview(ctx, { ...review, id: "proposal", disposition: "proposed", drawingId: "dxf-1" });
  }));
  expect(await read(drafted, ["dxf-1"])).toMatchObject({ accepted: [], withheld: [{ reviewId: "proposal", reason: "pending" }] });
  const accept = await preview(drafted, (ctx) => {
    documents.recordOpeningReview(ctx, { ...review, id: "accepted", disposition: "accepted", replaces: "proposal", drawingId: "dxf-1" });
    ctx.report("Opening schedule", documents.reviewedOpenings(ctx, ["dxf-1"]));
  });
  expect(report(accept)).toMatchObject({ accepted: [] });
  const saved = apply(drafted, accept);
  expect(await read(saved, ["dxf-1"])).toMatchObject({
    accepted: [{
      openingId: review.openingId, hostId, widthMm: 900, heightMm: 2000, owner: "Architecture",
      sleeveOwner: null, firestopOwner: null, interfaceRequest: null,
      mark: "D-101", levelId: "L1",
    }],
    withheld: [{ reviewId: "proposal", reason: "superseded" }],
  });
  expect(await read(saved)).toMatchObject({ accepted: [], withheld: expect.arrayContaining([{ openingId: review.openingId, reviewId: "accepted", reason: "unchecked" }]) });
  expect(await read(saved, ["dxf-2"])).toMatchObject({ accepted: [], withheld: expect.arrayContaining([{ openingId: review.openingId, reviewId: "accepted", reason: "stale" }]) });
  const moved = apply(saved, await preview(saved, (ctx) => building.moveOpening(ctx, review.openingId, { x: units.mm(100), y: units.mm(0) })));
  expect(await read(moved, ["dxf-1"])).toMatchObject({ accepted: [], withheld: expect.arrayContaining([{ openingId: review.openingId, reviewId: "accepted", reason: "stale" }]) });
  const refreshed = apply(moved, await preview(moved, (ctx) => {
    documents.recordOpeningReview(ctx, { ...review, id: "refreshed", disposition: "accepted", replaces: "accepted", drawingId: "dxf-2" });
  }));
  expect(await read(refreshed, ["dxf-2"])).toMatchObject({
    accepted: [{ reviewId: "refreshed", centerMm: { x: 1800, y: 0 }, inputIds: expect.arrayContaining(["dxf-2"]) }],
    withheld: [{ reviewId: "accepted", reason: "superseded" }, { reviewId: "proposal", reason: "superseded" }],
  });
});

it("withholds competing recorded reviews and refuses to claim an accepted schedule from a partial determination slice", async () => {
  const { model, review } = await fixture();
  const conflict = apply(model, await preview(model, (ctx) => {
    for (const id of ["review-a", "review-b"]) documents.recordOpeningReview(ctx, { ...review, id, disposition: "accepted" });
  }));
  expect(await read(conflict)).toMatchObject({
    accepted: [], withheld: [{ reviewId: "review-a", reason: "conflicting" }, { reviewId: "review-b", reason: "conflicting" }],
  });
  const partial = defineScript({ kind: "layout", reads: { kinds: ["opening"] }, parameters: {}, run(ctx) { documents.reviewedOpenings(ctx); } });
  await expect(runScript(partial, { slice: sliceModel(conflict, partial.manifest.reads, [], [ELEMENTS_CREATE_FEATURE, GRAPH_DETERMINATIONS_FEATURE, UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:partial-reviews" }))
    .rejects.toThrow("Read the \"determination\" kind");
});

it("records interfaceRequest, sleeveOwner and firestopOwner, surfaces them in reviewedOpenings, and supports superseding owners", async () => {
  const { model, review, equipmentId, runId, run2Id } = await fixture();
  const saved = apply(model, await preview(model, (ctx) => {
    documents.recordOpeningReview(ctx, {
      ...review,
      id: "rev-iface-1",
      disposition: "accepted",
      drawingId: "dxf-1",
      interfaceRequest: {
        equipmentId,
        runId,
        passingElementIds: [runId, run2Id],
        center: { x: units.mm(1700), y: units.mm(0), z: units.mm(1200) },
        width: units.mm(700),
        height: units.mm(500),
        tolerance: units.mm(25),
      },
      sleeveOwner: "  Mechanical contractor  ",
      firestopOwner: "  Firestop subcontractor  ",
    });
  }));

  const first = await read(saved, ["dxf-1"]);
  expect(first).toMatchObject({
    accepted: [{
      reviewId: "rev-iface-1",
      openingId: review.openingId,
      owner: "Architecture",
      sleeveOwner: "Mechanical contractor",
      firestopOwner: "Firestop subcontractor",
      interfaceRequest: {
        equipmentId,
        runId,
        passingElementIds: [equipmentId, runId, run2Id],
        centerMm: { x: 1700, y: 0, z: 1200 },
        widthMm: 700,
        heightMm: 500,
        diameterMm: null,
        toleranceMm: 25,
      },
      inputIds: expect.arrayContaining([equipmentId, runId, run2Id, "test.opening-review.ahu", "dxf-1"]),
    }],
    withheld: [],
  });

  // Supersede to reassign sleeveOwner and firestopOwner and switch to a round opening interface request.
  const updated = apply(saved, await preview(saved, (ctx) => {
    documents.recordOpeningReview(ctx, {
      ...review,
      id: "rev-iface-2",
      disposition: "accepted",
      replaces: "rev-iface-1",
      drawingId: "dxf-1",
      interfaceRequest: {
        passingElementIds: [run2Id],
        diameter: units.mm(350),
        tolerance: units.mm(15),
      },
      sleeveOwner: "Sheet metal",
      firestopOwner: "General contractor",
    });
  }));

  const second = await read(updated, ["dxf-1"]);
  expect(second).toMatchObject({
    accepted: [{
      reviewId: "rev-iface-2",
      sleeveOwner: "Sheet metal",
      firestopOwner: "General contractor",
      interfaceRequest: {
        equipmentId: null,
        runId: null,
        passingElementIds: [run2Id],
        centerMm: null,
        widthMm: null,
        heightMm: null,
        diameterMm: 350,
        toleranceMm: 15,
      },
    }],
    withheld: [{ reviewId: "rev-iface-1", reason: "superseded" }],
  });
});

it("records sleeveOwner and firestopOwner independently without interfaceRequest", async () => {
  const { model, review } = await fixture();
  const saved = apply(model, await preview(model, (ctx) => {
    documents.recordOpeningReview(ctx, {
      ...review,
      id: "rev-owners-only",
      disposition: "accepted",
      sleeveOwner: "Plumbing contractor",
      firestopOwner: "Firestop subcontractor",
    });
  }));
  expect(await read(saved)).toMatchObject({
    accepted: [{
      reviewId: "rev-owners-only",
      sleeveOwner: "Plumbing contractor",
      firestopOwner: "Firestop subcontractor",
      interfaceRequest: null,
    }],
  });
});

it("flags the opening review as stale when a passing run, passing equipment, or its part type changes", async () => {
  const { model, review, equipmentId, runId } = await fixture();
  const saved = apply(model, await preview(model, (ctx) => {
    documents.recordOpeningReview(ctx, {
      ...review,
      id: "rev-stale-watch",
      disposition: "accepted",
      interfaceRequest: {
        equipmentId,
        runId,
        width: units.mm(700),
        height: units.mm(500),
        tolerance: units.mm(25),
      },
      sleeveOwner: "Mechanical contractor",
      firestopOwner: "Firestop subcontractor",
    });
  }));
  expect((await read(saved))?.accepted).toHaveLength(1);

  // Moving the passing run marks the review stale.
  const movedRun = apply(saved, await preview(saved, (ctx) => {
    ctx.edit({ type: "move_elements", ids: [runId], delta: { x: 100, y: 0, z: 0 } });
  }));
  expect(await read(movedRun)).toMatchObject({
    accepted: [],
    withheld: [{ reviewId: "rev-stale-watch", openingId: review.openingId, reason: "stale" }],
  });

  // Moving the passing equipment marks the review stale.
  const movedEq = apply(saved, await preview(saved, (ctx) => {
    ctx.edit({ type: "move_elements", ids: [equipmentId], delta: { x: 0, y: -150, z: 0 } });
  }));
  expect(await read(movedEq)).toMatchObject({
    accepted: [],
    withheld: [{ reviewId: "rev-stale-watch", openingId: review.openingId, reason: "stale" }],
  });

  // Updating the passing equipment's part type marks the review stale.
  const partType = saved.elements["test.opening-review.ahu"];
  if (partType?.kind !== "part_type") throw new Error("expected part_type");
  const updatedType = apply(saved, await preview(saved, (ctx) => {
    ctx.edit({
      type: "save_part_types",
      types: [{ typeId: partType.id, definition: { ...partType.definition, description: "Revised fan casing" } }],
    });
  }));
  expect(await read(updatedType)).toMatchObject({
    accepted: [],
    withheld: [{ reviewId: "rev-stale-watch", openingId: review.openingId, reason: "stale" }],
  });
});

it("refuses invalid interfaceRequest, sleeveOwner, firestopOwner, and unknown option keys", async () => {
  const { model, review, hostId, runId, sheetId } = await fixture();
  const attempt = (extra: Record<string, unknown>) =>
    preview(model, (ctx) => {
      documents.recordOpeningReview(ctx, { ...review, disposition: "proposed", ...extra } as never);
    });

  await expect(attempt({ sleeveOwnre: "Mechanical" })).rejects.toThrow(/sleeveOwnre.*sleeveOwner/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500), tolerence: units.mm(25) } })).rejects.toThrow(/tolerence.*tolerance/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500), tolerance: units.mm(25), center: { x: units.mm(0), y: units.mm(0), elevation: units.mm(100) } } })).rejects.toThrow(/elevation/);
  await expect(attempt({ sleeveOwner: "   " })).rejects.toThrow(/sleeveOwner/);
  await expect(attempt({ firestopOwner: "" })).rejects.toThrow(/firestopOwner/);
  await expect(attempt({ interfaceRequest: { width: units.mm(500), height: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/at least one passing element/);
  await expect(attempt({ interfaceRequest: { runId: "missing-run", width: units.mm(500), height: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/not available/);
  await expect(attempt({ interfaceRequest: { runId: review.openingId, width: units.mm(500), height: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/cannot be the opening or its host wall/);
  await expect(attempt({ interfaceRequest: { runId: hostId, width: units.mm(500), height: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/cannot be the opening or its host wall/);
  await expect(attempt({ interfaceRequest: { runId: sheetId, width: units.mm(500), height: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/cannot be a passing element/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500) } })).rejects.toThrow(/explicit tolerance/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500), tolerance: units.mm(0) } })).rejects.toThrow(/positive tolerance/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/width and height, or diameter/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500), diameter: units.mm(500), tolerance: units.mm(25) } })).rejects.toThrow(/not both/);
  await expect(attempt({ interfaceRequest: { runId, diameter: units.mm(-10), tolerance: units.mm(25) } })).rejects.toThrow(/positive diameter/);
  await expect(attempt({ interfaceRequest: { runId, width: units.mm(500), height: units.mm(500), tolerance: { ...units.mm(25), unit: "in" } } })).rejects.toThrow(/extra unit field/);
});

it("is discoverable via searchReference for sleeve owner, firestop owner, and opening interface request", () => {
  expect(searchReference("sleeve owner", 5).map((h) => h.name)).toContain("documents.recordOpeningReview");
  expect(searchReference("firestop owner", 5).map((h) => h.name)).toContain("documents.recordOpeningReview");
  expect(searchReference("opening interface request", 5).map((h) => h.name)).toContain("documents.recordOpeningReview");
  expect(searchReference("reviewed openings sleeve firestop", 5).map((h) => h.name)).toContain("documents.reviewedOpenings");
});
