/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  asElementId,
  commandSchema,
  computeGanttSchedule,
  constructionStages,
  executeCommand,
  planCommit,
  underlayVectorsRecord,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type ModelState,
  type Revision,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  runScript,
  schedule,
  sliceModel,
  type ApplyPdfGanttStagesResult,
  type PdfGanttBandSuggestion,
  type PdfGanttReview,
} from "../src";

installFirstPartyAddOns();

const DIGEST = `sha256:${"7a1b".repeat(16)}`;
const UNDERLAY_ID = "underlay-programme-p1";
const ACTOR = { id: "user-1", name: "Planner", kind: "human" as const };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const rect = (x0: number, y0: number, x1: number, y1: number, layer = 1): [number, number, number, number, number][] => [
  [x0, y0, x1, y0, layer],
  [x1, y0, x1, y1, layer],
  [x1, y1, x0, y1, layer],
  [x0, y1, x0, y0, layer],
];

function emptyModel(modelId = "pdf-gantt-stages-test"): ModelState {
  return { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runCmd(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function commit(head: ModelState, command: unknown, history: readonly Changeset[], key: string) {
  const res = withUpgradePolicy(
    () => true,
    () => planCommit(head, [], { idempotencyKey: key, baseRevision: head.revision, actor: ACTOR, command: commandSchema.parse(command) }, () => "2026-02-01T00:00:00.000Z", history),
  );
  if (!res.ok) throw new Error(res.error.message);
  return res;
}

function programmeVectors(): UnderlayVectorData {
  return {
    layers: [
      { name: "G-GRID" },
      { name: "G-BAR" },
      { name: "G-ANNO" },
    ],
    segments: [
      ...rect(0, 0, 480, 160, 0),
      [0, 128, 480, 128, 0],
      ...rect(120, 89, 200, 101, 1),
      ...rect(200, 64, 360, 76, 1),
      ...rect(280, 39, 450, 51, 1),
    ],
    texts: [
      { x: 10, y: 92, text: "Survey", height: 7, layerIndex: 2 },
      { x: 10, y: 67, text: "Slab pour", height: 7, layerIndex: 2 },
      { x: 10, y: 42, text: "Equipment delivery", height: 7, layerIndex: 2 },
    ],
    bounds: { minX: 0, minY: 0, maxX: 480, maxY: 160 },
  };
}

function modelWithVectorPdf(useDigestRecord = false): ModelState {
  let m = runCmd(emptyModel(), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const vectors = programmeVectors();
  if (useDigestRecord) {
    const rec = underlayVectorsRecord(vectors);
    return {
      ...m,
      elements: {
        ...m.elements,
        [rec.id]: rec,
        [UNDERLAY_ID]: {
          id: asElementId(UNDERLAY_ID),
          kind: "drawing_underlay",
          version: 1,
          authoredRev: {},
          levelId: asElementId("L1"),
          source: { format: "pdf", provider: "local.cad", ref: "Programme.pdf", page: 1, name: "Programme.pdf", sourceDigest: DIGEST },
          vectorsDigest: rec.digest,
        },
      },
    };
  }
  return runCmd(m, {
    type: "place_underlay",
    underlayId: UNDERLAY_ID,
    levelId: "L1",
    source: { format: "pdf", provider: "local.cad", ref: "Programme.pdf", page: 1, name: "Programme.pdf", sourceDigest: DIGEST },
    vectors,
  });
}

function confirmRows(
  suggestion: Extract<PdfGanttBandSuggestion, { status: "ready" }>,
  datesById: Readonly<Record<string, { readonly start?: string; readonly endExclusive?: string }>>,
) {
  return suggestion.bands.map((b) => {
    const d = datesById[b.id];
    return {
      id: b.id,
      label: b.label ?? b.id,
      start: d?.start ? { state: "confirmed" as const, locator: b.start.locator, date: d.start } : b.start,
      endExclusive: d?.endExclusive ? { state: "confirmed" as const, locator: b.endExclusive.locator, date: d.endExclusive } : b.endExclusive,
    };
  });
}

function batchCommands(batches: readonly unknown[]): readonly { readonly type: string }[] {
  return batches.flatMap((b) => {
    const obj = b as { type: string; commands?: readonly { type: string }[] };
    return obj.type === "batch_edits" && Array.isArray(obj.commands) ? obj.commands : [obj];
  });
}

describe("documents.suggestPdfGanttBands + schedule.applyPdfGanttStages", () => {
  it("suggests pending vector bars, stages confirmed bands in one atomic single-undo batch, and emits only native stage commands", async () => {
    const model = modelWithVectorPdf(true);
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["drawing_underlay", "construction_stage"] },
      parameters: {},
      run(ctx) {
        const suggested = documents.suggestPdfGanttBands(ctx, UNDERLAY_ID);
        expect(suggested.status).toBe("ready");
        if (suggested.status !== "ready") return;
        const rows = confirmRows(suggested, {
          survey: { start: "2026-02-02", endExclusive: "2026-02-09" },
          "slab-pour": { start: "2026-02-09", endExclusive: "2026-02-23" },
          "equipment-delivery": { start: "2026-02-23", endExclusive: "2026-03-02" },
        });
        const review = documents.reviewPdfGantt(ctx, { source: { underlayId: UNDERLAY_ID }, rows });
        const result = schedule.applyPdfGanttStages(ctx, review, {
          stagePrefix: "prog-",
          linkSequential: true,
        });
        ctx.report("result", result);
      },
    });

    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stages-1" });
    if (out.kind !== "edits") throw new Error("expected edits output");

    // One atomic reviewable batch containing ONLY native add_construction_stage commands.
    expect(out.batches).toHaveLength(1);
    expect(batchCommands(out.batches).map((c) => c.type)).toEqual([
      "add_construction_stage",
      "add_construction_stage",
      "add_construction_stage",
    ]);

    const result = out.report?.find((r) => r.label === "result")?.value as ApplyPdfGanttStagesResult;
    expect(result.appliedCount).toBe(3);
    expect(result.createdCount).toBe(3);
    expect(result.updatedCount).toBe(0);
    expect(result.skippedCount).toBe(0);
    expect(result.endConvention).toBe("exclusive");
    expect(result.scope).toBe("person_confirmed_dates_only");
    expect(result.staged.map((s) => [s.stageId, s.name, s.plannedStart, s.plannedFinish, s.predecessorId])).toEqual([
      ["prog-survey", "Survey", "2026-02-02", "2026-02-09", undefined],
      ["prog-slab-pour", "Slab pour", "2026-02-09", "2026-02-23", "prog-survey"],
      ["prog-equipment-delivery", "Equipment delivery", "2026-02-23", "2026-03-02", "prog-slab-pour"],
    ]);
    expect(result.citations).toHaveLength(3);
    expect(result.staged[0]!.citation.note).toContain("Programme.pdf p.1 (underlay-programme-p1)");
    expect(result.staged[0]!.citation.startAt?.kind).toBe("pdf_page");
    expect(result.staged[0]!.citation.endExclusiveAt?.kind).toBe("pdf_page");

    // Applying the single batch creates all 3 stages with zero CPM dependency violations, and ONE undo reverts all 3.
    const history: Changeset[] = [];
    const applied = commit(model, out.batches[0], history, "apply-pdf-gantt-1");
    history.push(applied.changeset);
    const stages = constructionStages(applied.model.elements);
    expect(stages.map((s) => [s.id, s.stage.plannedStart, s.stage.plannedFinish])).toEqual([
      ["prog-survey", "2026-02-02", "2026-02-09"],
      ["prog-slab-pour", "2026-02-09", "2026-02-23"],
      ["prog-equipment-delivery", "2026-02-23", "2026-03-02"],
    ]);
    const cpm = computeGanttSchedule(stages, { dataDate: "2026-02-05" });
    expect(cpm.dependencyViolations).toEqual([]);
    expect(cpm.stages.map((s) => [s.id, s.durationDays])).toEqual([
      ["prog-survey", 7],
      ["prog-slab-pour", 14],
      ["prog-equipment-delivery", 7],
    ]);

    const undone = commit(applied.model, { type: "undo", revision: applied.changeset.revision }, history, "undo-pdf-gantt-1");
    expect(constructionStages(undone.model.elements)).toEqual([]);
  });

  it("refuses pending or invalid bands by default (onUnconfirmed: refuse) and skips them only when explicitly requested", async () => {
    const model = modelWithVectorPdf(false);

    const runWithMode = async (onUnconfirmed?: "refuse" | "skip") => {
      const script = defineScript({
        kind: "layout",
        reads: { kinds: ["drawing_underlay", "construction_stage"] },
        parameters: {},
        run(ctx) {
          const suggested = documents.suggestPdfGanttBands(ctx, UNDERLAY_ID);
          if (suggested.status !== "ready") throw new Error("expected ready");
          const rows = confirmRows(suggested, {
            survey: { start: "2026-02-02", endExclusive: "2026-02-09" },
            "slab-pour": { start: "2026-02-09", endExclusive: "2026-02-23" },
            // equipment-delivery end stays pending!
            "equipment-delivery": { start: "2026-02-16" },
          });
          const review = documents.reviewPdfGantt(ctx, { source: { underlayId: UNDERLAY_ID }, rows });
          const res = schedule.applyPdfGanttStages(ctx, review, onUnconfirmed ? { onUnconfirmed } : undefined);
          ctx.report("result", res);
        },
      });
      return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stages-unconf" });
    };

    // Default refuses without writing anything.
    await expect(runWithMode()).rejects.toThrow(/refused because 1 band is not confirmed.*equipment-delivery.*onUnconfirmed: "skip"/);

    // Explicit "skip" stages only the 2 confirmed bands and reports the skipped row.
    const out = await runWithMode("skip");
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(batchCommands(out.batches)).toHaveLength(2);
    const result = out.report?.find((r) => r.label === "result")?.value as ApplyPdfGanttStagesResult;
    expect([result.appliedCount, result.skippedCount]).toEqual([2, 1]);
    expect(result.staged.map((s) => s.stageId)).toEqual(["survey", "slab-pour"]);
    expect(result.skipped).toEqual([
      expect.objectContaining({ id: "equipment-delivery", status: "pending", pending: ["endExclusive"] }),
    ]);
  });

  it("refuses existing stage collisions atomically by default and updates in place via edit_construction_stage when updateExisting is true", async () => {
    let model = modelWithVectorPdf(false);
    model = runCmd(model, {
      type: "add_construction_stage",
      stageId: "slab-pour",
      name: "Old Slab Pour",
      order: 1,
      plannedStart: "2026-01-01",
      plannedFinish: "2026-01-10",
    });

    const runWithUpdate = async (updateExisting: boolean) => {
      const script = defineScript({
        kind: "layout",
        reads: { kinds: ["drawing_underlay", "construction_stage"] },
        parameters: {},
        run(ctx) {
          const suggested = documents.suggestPdfGanttBands(ctx, UNDERLAY_ID);
          if (suggested.status !== "ready") throw new Error("expected ready");
          const rows = confirmRows(suggested, {
            survey: { start: "2026-02-02", endExclusive: "2026-02-09" },
            "slab-pour": { start: "2026-02-09", endExclusive: "2026-02-23" },
            "equipment-delivery": { start: "2026-02-23", endExclusive: "2026-03-02" },
          });
          const review = documents.reviewPdfGantt(ctx, { source: { underlayId: UNDERLAY_ID }, rows });
          const res = schedule.applyPdfGanttStages(ctx, review, { updateExisting });
          ctx.report("result", res);
        },
      });
      return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stages-upd" });
    };

    await expect(runWithUpdate(false)).rejects.toThrow(/already exists.*slab-pour.*updateExisting: true/);

    const out = await runWithUpdate(true);
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(batchCommands(out.batches).map((c) => c.type)).toEqual([
      "add_construction_stage",
      "edit_construction_stage",
      "add_construction_stage",
    ]);
    const result = out.report?.find((r) => r.label === "result")?.value as ApplyPdfGanttStagesResult;
    expect([result.createdCount, result.updatedCount]).toEqual([2, 1]);
    expect(result.staged.map((s) => [s.stageId, s.action])).toEqual([
      ["survey", "created"],
      ["slab-pour", "updated"],
      ["equipment-delivery", "created"],
    ]);
  });

  it("refuses misspelled options on both documents.suggestPdfGanttBands and schedule.applyPdfGanttStages before reading the model", () => {
    const dummyCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as Parameters<typeof documents.suggestPdfGanttBands>[0];
    const fakeReview = {} as PdfGanttReview;

    expect(() =>
      documents.suggestPdfGanttBands(dummyCtx, UNDERLAY_ID, { maxBnds: 10 } as never),
    ).toThrow(/"maxBnds".*"maxBands"/);

    expect(() =>
      schedule.applyPdfGanttStages(dummyCtx, fakeReview, { onUnconfimed: "skip" } as never),
    ).toThrow(/"onUnconfimed".*"onUnconfirmed"/);

    expect(() =>
      schedule.applyPdfGanttStages(dummyCtx, fakeReview, { linkSequental: true } as never),
    ).toThrow(/"linkSequental".*"linkSequential"/);
  });

  it("fails closed on raster PDFs and refuses applyPdfGanttStages when construction_stage was not read", async () => {
    let model = runCmd(emptyModel("raster-pdf-test"), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    model = runCmd(model, {
      type: "place_underlay",
      underlayId: "raster-pdf",
      levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "scan.pdf", page: 1, name: "scan.pdf" },
    });

    const rasterScript = defineScript({
      kind: "layout",
      reads: { kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        ctx.report("suggestion", documents.suggestPdfGanttBands(ctx, "raster-pdf"));
      },
    });
    const out = await runScript(rasterScript, { slice: sliceModel(model, rasterScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:raster" });
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.steps).toBe(0);
    expect(out.report?.[0]?.value).toMatchObject({ status: "unavailable", bands: [] });

    // Missing construction_stage in reads.kinds is refused so existing stages cannot be silently missed.
    const vectorModel = modelWithVectorPdf(false);
    const missingReadScript = defineScript({
      kind: "layout",
      reads: { ids: [UNDERLAY_ID] },
      parameters: {},
      run(ctx) {
        const suggested = documents.suggestPdfGanttBands(ctx, UNDERLAY_ID);
        if (suggested.status !== "ready") throw new Error("expected ready");
        const review = documents.reviewPdfGantt(ctx, {
          source: { underlayId: UNDERLAY_ID },
          rows: confirmRows(suggested, {
            survey: { start: "2026-02-02", endExclusive: "2026-02-09" },
            "slab-pour": { start: "2026-02-09", endExclusive: "2026-02-23" },
            "equipment-delivery": { start: "2026-02-23", endExclusive: "2026-03-02" },
          }),
        });
        schedule.applyPdfGanttStages(ctx, review);
      },
    });
    await expect(
      runScript(missingReadScript, { slice: sliceModel(vectorModel, missingReadScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:no-stage-read" }),
    ).rejects.toThrow(/add "construction_stage" to reads\.kinds/);
  });
});
