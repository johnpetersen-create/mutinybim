/**
 * @jest-environment node
 *
 * Script-kit tests for linked drawing revision metadata (`drawingKey`,
 * `revision`, `revisionDate`, `supersedes`) and `documents.latestUnderlay`.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units, type LatestUnderlayResult, type ScriptContext, type UnderlaySummary } from "../src";

const EMPTY: ModelState = { modelId: "underlay-latest-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const SAMPLE_VECTORS = {
  unit: "ft" as const,
  layers: [{ name: "A-WALL" }],
  segments: [{ x1: 0, y1: 0, x2: 20, y2: 0, layer: "A-WALL" }],
};

async function runLayout<T>(run: (ctx: ScriptContext) => void, base: ModelState = EMPTY): Promise<T> {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["drawing_underlay"] }, parameters: {}, run });
  const out = await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:underlay-latest" });
  if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}.`);
  return out.report?.[0]?.value as T;
}

describe("documents.latestUnderlay and linked drawing revision fields", () => {
  it("stores and surfaces revision metadata via linkCad, editUnderlay, and underlays, and resolves Rev A -> Rev B -> Rev C", async () => {
    const reported = await runLayout<{
      readonly list: readonly UnderlaySummary[];
      readonly latestByKey: LatestUnderlayResult;
      readonly latestByOldId: LatestUnderlayResult;
    }>((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      const host = { kind: "level", level } as const;
      const revA = documents.linkCad(ctx, {
        id: "a101-a",
        name: "A-101_Rev_A.dwg",
        format: "dwg",
        drawingKey: "A-101",
        revision: "A",
        revisionDate: "2026-03-01",
        host,
        cadUnit: "ft",
        vectors: SAMPLE_VECTORS,
      });
      const revB = documents.linkCad(ctx, {
        id: "a101-b",
        name: "A-101_Rev_B.dwg",
        format: "dwg",
        revision: "B",
        revisionDate: "2026-03-10",
        supersedes: revA,
        host,
        cadUnit: "ft",
        vectors: SAMPLE_VECTORS,
      });
      const revC = documents.linkCad(ctx, {
        id: "a101-c",
        name: "A-101_Rev_C.dwg",
        format: "dwg",
        drawingKey: "A-101",
        revision: "C",
        supersedes: revB,
        host,
        cadUnit: "ft",
        vectors: SAMPLE_VECTORS,
      });
      documents.editUnderlay(ctx, revC, { revisionDate: "2026-03-20" });
      ctx.report("result", {
        list: documents.underlays(ctx),
        latestByKey: documents.latestUnderlay(ctx, "A-101", { format: "dwg", level: "Level 1" }),
        latestByOldId: documents.latestUnderlay(ctx, revA),
      });
    });

    const revBSummary = reported.list.find((u) => u.id === "a101-b");
    expect(revBSummary).toMatchObject({
      drawingKey: "A-101",
      revision: "B",
      revisionDate: "2026-03-10",
      supersedes: "a101-a",
    });
    const revCSummary = reported.list.find((u) => u.id === "a101-c");
    expect(revCSummary?.revisionDate).toBe("2026-03-20");

    expect(reported.latestByKey.status).toBe("found");
    expect(reported.latestByKey.orderedBy).toBe("supersedes");
    expect(reported.latestByKey.latest?.id).toBe("a101-c");
    expect(reported.latestByKey.history.map((r) => r.revision)).toEqual(["A", "B", "C"]);

    expect(reported.latestByOldId.status).toBe("found");
    expect(reported.latestByOldId.latest?.id).toBe("a101-c");
  });

  it("orders numeric, alphabetic, and ISO-dated revisions and filters separately by format", async () => {
    const reported = await runLayout<{
      readonly num: LatestUnderlayResult;
      readonly alpha: LatestUnderlayResult;
      readonly dated: LatestUnderlayResult;
      readonly dwg: LatestUnderlayResult;
      readonly pdf: LatestUnderlayResult;
      readonly mixedFormats: LatestUnderlayResult;
    }>((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      const host = { kind: "level", level } as const;
      for (const rev of ["10", "2", "1"]) {
        documents.linkCad(ctx, { id: `m-${rev}`, name: `M-101_${rev}.dwg`, format: "dwg", drawingKey: "M-101", revision: rev, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      }
      for (const rev of ["AA", "B", "A"]) {
        documents.linkCad(ctx, { id: `e-${rev}`, name: `E-101_${rev}.dwg`, format: "dwg", drawingKey: "E-101", revision: rev, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      }
      documents.linkCad(ctx, { id: "c-1", name: "C-101_1.dwg", format: "dwg", drawingKey: "C-101", revision: "Bulletin A", revisionDate: "2026-01-15", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      documents.linkCad(ctx, { id: "c-2", name: "C-101_2.dwg", format: "dwg", drawingKey: "C-101", revision: "Addendum 1", revisionDate: "2026-02-20", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });

      const pDwgA = documents.linkCad(ctx, { id: "p-dwg-a", name: "P-101_A.dwg", format: "dwg", drawingKey: "P-101", revision: "A", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      documents.linkCad(ctx, { id: "p-dwg-b", name: "P-101_B.dwg", format: "dwg", drawingKey: "P-101", revision: "B", supersedes: pDwgA, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      const pPdfA = documents.linkCad(ctx, { id: "p-pdf-a", name: "P-101_A.pdf", format: "pdf", page: 1, paperScale: '1/8" = 1\'-0"', drawingKey: "P-101", revision: "A", host, vectors: { layers: [{ name: "PDF" }], segments: [{ x1: 0, y1: 0, x2: 100, y2: 0 }] } });
      documents.linkCad(ctx, { id: "p-pdf-b", name: "P-101_B.pdf", format: "pdf", page: 1, paperScale: '1/8" = 1\'-0"', drawingKey: "P-101", revision: "B", supersedes: pPdfA, host, vectors: { layers: [{ name: "PDF" }], segments: [{ x1: 0, y1: 0, x2: 100, y2: 0 }] } });

      ctx.report("result", {
        num: documents.latestUnderlay(ctx, "M-101"),
        alpha: documents.latestUnderlay(ctx, "E-101"),
        dated: documents.latestUnderlay(ctx, "C-101"),
        dwg: documents.latestUnderlay(ctx, "P-101", { format: "dwg" }),
        pdf: documents.latestUnderlay(ctx, "P-101", { format: "pdf" }),
        mixedFormats: documents.latestUnderlay(ctx, "P-101"),
      });
    });

    expect(reported.num.latest?.id).toBe("m-10");
    expect(reported.alpha.latest?.id).toBe("e-AA");
    expect(reported.dated.latest?.id).toBe("c-2");
    expect(reported.dwg.latest?.id).toBe("p-dwg-b");
    expect(reported.pdf.latest?.id).toBe("p-pdf-b");
    expect(reported.mixedFormats.status).toBe("ambiguous");
    expect(reported.mixedFormats.candidates.map((c) => c.id)).toEqual(["p-dwg-b", "p-pdf-b"]);
  });

  it("reports forked heads and incomparable labels as ambiguous, unknown drawings as not_found, and rejects unknown options", async () => {
    const reported = await runLayout<{
      readonly forked: LatestUnderlayResult;
      readonly incomparable: LatestUnderlayResult;
      readonly missing: LatestUnderlayResult;
      readonly legacy: LatestUnderlayResult;
    }>((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      const host = { kind: "level", level } as const;
      const base = documents.linkCad(ctx, { id: "fork-a", name: "S-101_A.dwg", format: "dwg", drawingKey: "S-101", revision: "A", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      documents.linkCad(ctx, { id: "fork-b1", name: "S-101_B1.dwg", format: "dwg", drawingKey: "S-101", revision: "B", supersedes: base, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      documents.linkCad(ctx, { id: "fork-b2", name: "S-101_B2.dwg", format: "dwg", drawingKey: "S-101", revision: "C", supersedes: base, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });

      documents.linkCad(ctx, { id: "inc-1", name: "X-1.dwg", format: "dwg", drawingKey: "X-101", revision: "Bulletin A", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
      documents.linkCad(ctx, { id: "inc-2", name: "X-2.dwg", format: "dwg", drawingKey: "X-101", revision: "Addendum 1", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });

      const legacyId = documents.linkCad(ctx, { id: "legacy-1", name: "Old.dwg", format: "dwg", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });

      ctx.report("result", {
        forked: documents.latestUnderlay(ctx, "S-101"),
        incomparable: documents.latestUnderlay(ctx, "X-101"),
        missing: documents.latestUnderlay(ctx, "NO-SUCH-SHEET"),
        legacy: documents.latestUnderlay(ctx, legacyId),
      });
    });

    expect(reported.forked.status).toBe("ambiguous");
    expect(reported.forked.candidates.map((c) => c.id)).toEqual(["fork-b1", "fork-b2"]);
    expect(reported.incomparable.status).toBe("ambiguous");
    expect(reported.incomparable.candidates.map((c) => c.id)).toEqual(["inc-1", "inc-2"]);
    expect(reported.missing.status).toBe("not_found");
    expect(reported.legacy.status).toBe("found");
    expect(reported.legacy.latest?.id).toBe("legacy-1");

    await expect(
      runLayout((ctx) => {
        documents.latestUnderlay(ctx, "A-101", { badOption: true } as never);
      }),
    ).rejects.toThrow(/badOption/);
  });

  it("refuses self-superseding and cyclic supersedes through linkCad / editUnderlay", async () => {
    await expect(
      runLayout((ctx) => {
        const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
        documents.linkCad(ctx, {
          id: "self-loop",
          name: "Self.dwg",
          format: "dwg",
          supersedes: "self-loop",
          host: { kind: "level", level },
          cadUnit: "ft",
          vectors: SAMPLE_VECTORS,
        });
      }),
    ).rejects.toThrow(/cannot supersede itself/i);

    await expect(
      runLayout((ctx) => {
        const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
        const host = { kind: "level", level } as const;
        const a = documents.linkCad(ctx, { id: "cyc-a", name: "A.dwg", format: "dwg", drawingKey: "CYC", revision: "A", host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
        const b = documents.linkCad(ctx, { id: "cyc-b", name: "B.dwg", format: "dwg", drawingKey: "CYC", revision: "B", supersedes: a, host, cadUnit: "ft", vectors: SAMPLE_VECTORS });
        documents.editUnderlay(ctx, a, { supersedes: b });
      }),
    ).rejects.toThrow(/cycle/i);
  });

  it("resolves Showcase A-101 latest revisions separately for DWG and PDF", async () => {
    const showcase = createShowcaseDemoModel();
    const reported = await runLayout<{
      readonly dwg: LatestUnderlayResult;
      readonly pdf: LatestUnderlayResult;
      readonly both: LatestUnderlayResult;
    }>((ctx) => {
      ctx.report("showcase", {
        dwg: documents.latestUnderlay(ctx, "A-101", { format: "dwg" }),
        pdf: documents.latestUnderlay(ctx, "A-101", { format: "pdf" }),
        both: documents.latestUnderlay(ctx, "A-101"),
      });
    }, showcase);

    expect(reported.dwg.status).toBe("found");
    expect(reported.dwg.latest?.id).toBe("cad-arch-plan-l1-rev-b");
    expect(reported.dwg.history.map((r) => r.id)).toEqual(["cad-arch-plan-l1", "cad-arch-plan-l1-rev-b"]);

    expect(reported.pdf.status).toBe("found");
    expect(reported.pdf.latest?.id).toBe("cad-arch-plan-l1-rev-b-pdf");
    expect(reported.pdf.history.map((r) => r.id)).toEqual(["cad-arch-plan-l1-pdf", "cad-arch-plan-l1-rev-b-pdf"]);

    expect(reported.both.status).toBe("ambiguous");
    expect(reported.both.candidates.map((c) => c.id)).toEqual(["cad-arch-plan-l1-rev-b", "cad-arch-plan-l1-rev-b-pdf"]);
  });
});
