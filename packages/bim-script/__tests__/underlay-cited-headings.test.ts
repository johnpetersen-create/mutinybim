// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  planCommit,
  takeoffWithContributors,
  withUpgradePolicy,
  type BimElement,
  type Changeset,
  type ModelState,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  documents,
  runScript,
  sliceModel,
  units,
  type ApplyCitedPdfHeadingsResult,
  type CitedPdfHeadingsProposal,
} from "../src";

function emptyModel(): ModelState {
  return {
    modelId: "cited-script-test",
    revision: asRevision(1),
    connections: [],
    settings: DEFAULT_SETTINGS,
    elements: {},
  };
}

function linkSamplePdf(ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) {
  const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
  return documents.linkCad(ctx, {
    id: "pdf-sample",
    name: "M-601.pdf",
    format: "pdf",
    page: 2,
    paperScale: "1:50",
    host: { kind: "level", level },
    vectors: {
      layers: [{ name: "TEXT" }, { name: "GRID" }],
      segments: [
        { x1: 35, y1: 448, x2: 520, y2: 448, layer: "GRID" },
        { x1: 110, y1: 448, x2: 110, y2: 486, layer: "GRID" },
        { x1: 260, y1: 448, x2: 260, y2: 486, layer: "GRID" },
      ],
      texts: [
        { x: 42, y: 468, text: "MARK", height: 9, layer: "TEXT" },
        { x: 118, y: 468, text: "DESCRIPTION", height: 9, layer: "TEXT" },
        { x: 268, y: 468, text: "CAPACITY", height: 9, layer: "TEXT" },
        { x: 42, y: 432, text: "U-1", height: 8, layer: "TEXT" },
        { x: 118, y: 432, text: "Main Unit", height: 8, layer: "TEXT" },
        { x: 268, y: 432, text: "500", height: 8, layer: "TEXT" },
        { x: 40, y: 260, text: "LEGEND", height: 11, layer: "TEXT" },
        { x: 40, y: 235, text: "SD — Supply Diffuser", height: 8, layer: "TEXT" },
        { x: 40, y: 215, text: "RG — Return Grille", height: 8, layer: "TEXT" },
      ],
    },
  });
}

async function execScript(
  script: ReturnType<typeof defineScript>,
  model: ModelState,
) {
  return runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features),
    values: {},
    scriptHash: "test-cited-pdf",
  });
}

function applyOutputBatches(model: ModelState, out: Awaited<ReturnType<typeof runScript>>): { state: ModelState; changesets: Changeset[] } {
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  const features = new Set(serverProtocol().features);
  let state = model;
  const changesets: Changeset[] = [];
  const actor = { id: "test", name: "Test", kind: "human" as const };
  for (const [i, batch] of out.batches.entries()) {
    const res = withUpgradePolicy(
      (f) => features.has(f),
      () => planCommit(state, [], { baseRevision: state.revision, idempotencyKey: `k-${state.revision}-${i}`, command: batch, actor }),
    );
    if (!res.ok) throw new Error(res.error.message);
    changesets.push(res.changeset);
    state = res.model;
  }
  return { state, changesets };
}

describe("documents.proposeCitedPdfHeadings and documents.applyCitedPdfHeadings", () => {
  it("stages cited schedule and legend onto a sheet as one atomic, undoable edit without touching native model quantities", async () => {
    // Step 1: seed model with the linked vector PDF and a sheet.
    const seedScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "sheet"] },
      parameters: {},
      run(ctx) {
        linkSamplePdf(ctx);
        documents.sheet(ctx, { id: "sh-1", number: "G-234", name: "CITED TABLES", discipline: "general" });
      },
    });
    const seedOut = await execScript(seedScript, emptyModel());
    const { state: baseModel } = applyOutputBatches(emptyModel(), seedOut);

    // Step 2: read-only proposal stages zero commands.
    let readProposal: CitedPdfHeadingsProposal | undefined;
    const readScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        readProposal = documents.proposeCitedPdfHeadings(ctx, {
          underlayId: "pdf-sample",
          scheduleRegion: { minX: 35, minY: 420, maxX: 520, maxY: 500 },
          legendRegion: { minX: 35, minY: 200, maxX: 340, maxY: 270 },
        });
        ctx.report("Proposal", readProposal);
      },
    });
    const readOut = await execScript(readScript, baseModel);
    expect(readOut.kind).toBe("edits");
    if (readOut.kind !== "edits") throw new Error("expected edits");
    expect(readOut.steps).toBe(0);
    expect(readOut.batches).toHaveLength(0);
    expect(readProposal?.status).toBe("proposed");

    // Step 3: stage both schedule & legend (plus sheet placement) as ONE atomic edit with human overrides.
    let staged: ApplyCitedPdfHeadingsResult | undefined;
    const applyScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "sheet", "view"] },
      parameters: {},
      run(ctx) {
        const prop = documents.proposeCitedPdfHeadings(ctx, {
          underlayId: "pdf-sample",
          scheduleRegion: { minX: 35, minY: 420, maxX: 520, maxY: 500 },
          legendRegion: { minX: 35, minY: 200, maxX: 340, maxY: 270 },
        });
        if (prop.status !== "proposed") throw new Error(prop.reason);
        // Human review: rename CAPACITY -> RATED CAPACITY and keep only SD in legend.
        const reviewedHeadings = prop.schedule.headings.map((h) =>
          h.key === "capacity" ? { key: h.key, label: "RATED CAPACITY", widthMm: 36 } : { key: h.key, label: h.label },
        );
        const reviewedLegend = prop.legend.entries.filter((e) => e.code === "SD");
        staged = documents.applyCitedPdfHeadings(ctx, {
          underlayId: "pdf-sample",
          scheduleRegion: { minX: 35, minY: 420, maxX: 520, maxY: 500 },
          legendRegion: { minX: 35, minY: 200, maxX: 340, maxY: 270 },
          schedule: {
            id: "v-sched-cited",
            name: "CITED SCHEDULE",
            headings: reviewedHeadings,
            footerNotes: ["Reviewed by engineer."],
          },
          legend: {
            id: "v-legend-cited",
            name: "CITED LEGEND",
            entries: reviewedLegend,
            includeCitationColumn: true,
          },
          sheet: "sh-1",
          scheduleAt: { x: units.mm(240), y: units.mm(140) },
          legendAt: { x: units.mm(240), y: units.mm(300) },
        });
      },
    });
    const applyOut = await execScript(applyScript, baseModel);
    expect(applyOut.kind).toBe("edits");
    if (applyOut.kind !== "edits") throw new Error("expected edits");
    // All 4 commands (2 create_view + 2 place_viewport) land in ONE atomic batch.
    expect(applyOut.batches).toHaveLength(1);
    const singleBatch = applyOut.batches[0];
    expect(singleBatch?.commands.map((c) => c.type)).toEqual([
      "create_view",
      "place_viewport",
      "create_view",
      "place_viewport",
    ]);
    expect(staged).toMatchObject({
      scheduleViewId: "v-sched-cited",
      scheduleHeadingCount: 3,
      legendViewId: "v-legend-cited",
      legendEntryCount: 1,
    });

    const { state: after, changesets } = applyOutputBatches(baseModel, applyOut);
    expect(changesets).toHaveLength(1);
    const singleChangeset = changesets[0]!;

    // Verify native static schedule views & citations.
    const schedView = after.elements["v-sched-cited"] as ViewElement | undefined;
    const legView = after.elements["v-legend-cited"] as ViewElement | undefined;
    expect(schedView?.kind).toBe("view");
    expect(legView?.kind).toBe("view");

    const schedDef = schedView?.props?.scheduleV2;
    expect(schedDef).toBeDefined();
    expect(schedDef?.columns.map((c) => c.heading)).toEqual(["MARK", "DESCRIPTION", "RATED CAPACITY"]);
    expect(schedDef?.footerNotes?.[0]).toContain("M-601.pdf");
    expect(schedDef?.footerNotes?.[0]).toContain("p. 2");
    expect(schedDef?.footerNotes?.[1]).toBe("Reviewed by engineer.");

    const legDef = legView?.props?.scheduleV2;
    expect(legDef).toBeDefined();
    expect(legDef?.columns.map((c) => c.heading)).toEqual(["CODE", "DESCRIPTION", "CITATION"]);
    expect(legDef?.source.kind).toBe("static");
    if (legDef?.source.kind === "static") {
      expect(legDef.source.rows).toHaveLength(1);
      expect(legDef.source.rows[0]).toMatchObject({
        code: "SD",
        description: "Supply Diffuser",
        citation: expect.stringContaining("p.2"),
      });
    }
    expect(legDef?.footerNotes?.[0]).toContain("M-601.pdf");

    // Never adds PDF entries to native model quantities.
    expect(takeoffWithContributors(after.elements)).toEqual([]);

    // Undoing the single changeset removes BOTH views and BOTH viewports atomically.
    const undone = planCommit(
      after,
      [],
      {
        baseRevision: after.revision,
        idempotencyKey: "undo-cited-batch",
        command: { type: "undo", revision: Number(after.revision) },
        actor: { id: "test", name: "Test", kind: "human" },
      },
      undefined,
      [singleChangeset],
    );
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error(undone.error.message);
    const reverted = undone.model;
    expect(reverted.elements["v-sched-cited"]).toBeUndefined();
    expect(reverted.elements["v-legend-cited"]).toBeUndefined();
    expect(Object.values(reverted.elements).filter((e: BimElement) => e.kind === "viewport")).toHaveLength(0);
  });

  it("rolls back the schedule and its sheet placement if a caught legend error follows", async () => {
    let caught = "";
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "sheet", "view"] },
      parameters: {},
      run(ctx) {
        const underlayId = linkSamplePdf(ctx);
        const sheet = documents.sheet(ctx, { id: "sh-before", number: "G-234", name: "RETAINED", discipline: "general" });
        try {
          documents.applyCitedPdfHeadings(ctx, {
            underlayId, sheet,
            scheduleRegion: { minX: 35, minY: 420, maxX: 520, maxY: 500 },
            legendRegion: { minX: 35, minY: 200, maxX: 340, maxY: 270 },
            schedule: { id: "v-partial", name: "SCHEDULE" },
            legend: { name: "L".repeat(1000) },
          });
        } catch (err) {
          caught = err instanceof Error ? err.message : String(err);
        }
      },
    });
    const out = await execScript(script, emptyModel());
    expect(caught).toMatch(/Static table name.*1000 characters/);
    const { state } = applyOutputBatches(emptyModel(), out);
    expect(state.elements["sh-before"]?.kind).toBe("sheet");
    expect(state.elements["pdf-sample"]?.kind).toBe("drawing_underlay");
    expect(state.elements["v-partial"]?.kind).toBeUndefined();
    expect(Object.values(state.elements).filter((e) => e.kind === "viewport")).toHaveLength(0);
  });

  it.each(["legend", "heading"])("refuses a %s proposal citing a different page", async (part) => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "view"] },
      parameters: {},
      run(ctx) {
        const underlayId = linkSamplePdf(ctx);
        const spec = {
          underlayId,
          scheduleRegion: { minX: 35, minY: 420, maxX: 520, maxY: 500 },
          legendRegion: { minX: 35, minY: 200, maxX: 340, maxY: 270 },
        };
        const p = documents.proposeCitedPdfHeadings(ctx, spec);
        if (p.status !== "proposed") throw new Error(p.reason);
        const entries = p.legend.entries.map((e) => ({ ...e, citation: { ...e.citation, page: 3 } }));
        const headings = p.schedule.headings.map((item) => ({ ...item, citation: { ...item.citation, page: 3 } }));
        documents.applyCitedPdfHeadings(ctx, {
          ...spec,
          schedule: part === "heading" ? { name: "REVIEWED HEADINGS", headings } : false,
          legend: part === "legend" ? { name: "REVIEWED LEGEND", entries, includeCitationColumn: true } : false,
        });
      },
    });
    await expect(execScript(script, emptyModel())).rejects.toThrow(/different PDF page/);
  });

  it("refuses typos in top-level and nested options before reading or staging edits", async () => {
    const runBad = (fn: Parameters<typeof defineScript>[0]["run"]) => {
      const s = defineScript({ kind: "layout", reads: { kinds: ["drawing_underlay"] }, parameters: {}, run: fn });
      return execScript(s, emptyModel());
    };

    await expect(
      runBad((ctx) => {
        documents.proposeCitedPdfHeadings(ctx, { underlayId: "u", scheduleRegoin: { minX: 0, minY: 0, maxX: 1, maxY: 1 } } as never);
      }),
    ).rejects.toThrow(/"scheduleRegoin".*"scheduleRegion"/);

    await expect(
      runBad((ctx) => {
        documents.proposeCitedPdfHeadings(ctx, { underlayId: "u", scheduleRegion: { minX: 0, minY: 0, maxX: 1, maxY: 1, extra: 2 } as never });
      }),
    ).rejects.toThrow(/Unknown documents\.proposeCitedPdfHeadings scheduleRegion option "extra"/);

    await expect(
      runBad((ctx) => {
        documents.applyCitedPdfHeadings(ctx, { underlayId: "u", schedule: { name: "S", headigns: [] } as never });
      }),
    ).rejects.toThrow(/"headigns".*"headings"/);

    await expect(
      runBad((ctx) => {
        documents.applyCitedPdfHeadings(ctx, { underlayId: "u", legend: { name: "L", entires: [] } as never });
      }),
    ).rejects.toThrow(/"entires".*"entries"/);
  });

  it("fails closed in applyCitedPdfHeadings when underlay is raster/missing or both sections are skipped", async () => {
    const badScript = defineScript({
      kind: "layout",
      reads: { kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        documents.applyCitedPdfHeadings(ctx, { underlayId: "does-not-exist" });
      },
    });
    await expect(execScript(badScript, emptyModel())).rejects.toThrow(/No linked drawing/);

    const skipBoth = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const pdf = linkSamplePdf(ctx);
        documents.applyCitedPdfHeadings(ctx, { underlayId: pdf, schedule: false, legend: false });
      },
    });
    await expect(execScript(skipBoth, emptyModel())).rejects.toThrow(/nothing to stage/);
  });
});
