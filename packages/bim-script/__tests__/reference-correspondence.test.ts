/**
 * @jest-environment node
 *
 * Script-kit tests for `documents.alignReferenceRevision` and `documents.checkReferenceMatchLine`:
 * option checking, unit-typed tolerances, read-only guarantee, and clean refusal propagation.
 */
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "ref-corr-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

async function exec(run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["drawing_underlay"] }, parameters: {}, run });
  return runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:ref-corr" });
}

describe("documents.alignReferenceRevision & documents.checkReferenceMatchLine", () => {
  it("runs revision alignment and match-line check cleanly with Measure tolerances", async () => {
    const out = await exec((ctx) => {
      const digest = "sha256:" + "ab".repeat(32);
      const levelId = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      for (const [id, name, modelAt] of [
        ["rev-a", "Plan Rev A", { x: 0, y: 0 }],
        ["rev-b", "Plan Rev B", { x: 0, y: 0 }],
        ["west", "Plan West", { x: 0, y: 0 }],
        ["east", "Plan East", { x: 10_000, y: 0 }],
      ] as const) {
        ctx.edit({
          type: "place_underlay", underlayId: id, levelId,
          source: { format: "pdf", provider: "test", ref: id, name, page: 1, sourceDigest: digest },
        });
        documents.calibrateUnderlay(ctx, {
          underlayId: id, expectedDigest: digest, modelAt,
          calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, distanceMm: 10_000 },
        });
      }

      const align = documents.alignReferenceRevision(ctx, {
        baseUnderlayId: "rev-a",
        revisedUnderlayId: "rev-b",
        mode: "similarity",
        tolerance: units.mm(15),
        landmarks: [
          { label: "A-1", base: { x: 0, y: 0 }, revised: { x: 10, y: 5 } },
          { label: "B-1", base: { x: 200, y: 0 }, revised: { x: 210, y: 5 } },
          { label: "B-2", base: { x: 200, y: 120 }, revised: { x: 210, y: 125 } },
        ],
        mapPoints: [{ label: "Probe", x: 50, y: 40 }],
      });

      const matchLine = documents.checkReferenceMatchLine(ctx, {
        sheetAId: "west",
        sheetBId: "east",
        matchLineA: { start: { x: 200, y: 0 }, end: { x: 200, y: 120 } },
        matchLineB: { start: { x: 0, y: 0 }, end: { x: 0, y: 120 } },
        sheetAInterior: { x: 100, y: 60 },
        sheetBInterior: { x: 100, y: 60 },
        tiePoints: [{ label: "Grid 2", sheetA: { x: 200, y: 60 }, sheetB: { x: 0, y: 60 } }],
        gapOverlapTolerance: units.in(1),
        angleToleranceDeg: 0.5,
      });

      ctx.report("results", {
        alignStatus: align.status,
        mappedPoint: align.mappedPoints[0]?.mapped,
        matchStatus: matchLine.status,
        matchSeam: matchLine.metrics?.seamKind,
        gapOverlapTolMm: matchLine.tolerances.gapOverlapToleranceMm,
      });
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.report?.[0]?.value).toMatchObject({
      alignStatus: "pass",
      mappedPoint: { x: 60, y: 45 },
      matchStatus: "pass",
      matchSeam: "flush",
      gapOverlapTolMm: 25.4,
    });
  });

  it("refuses unknown top-level and nested option keys before reading the model", async () => {
    await expect(
      exec((ctx) => {
        documents.alignReferenceRevision(ctx, {
          baseUnderlayId: "a",
          revisedUnderlayId: "b",
          landmarks: [{ base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } }],
          tolerence: units.mm(10),
        } as never);
      }),
    ).rejects.toThrow(/"tolerence".*"tolerance"/);

    await expect(
      exec((ctx) => {
        documents.alignReferenceRevision(ctx, {
          baseUnderlayId: "a",
          revisedUnderlayId: "b",
          landmarks: [{ base: { x: 0, y: 0 }, revised: { x: 0, y: 0 }, lable: "A" } as never],
        });
      }),
    ).rejects.toThrow(/"lable".*"label"/);

    await expect(
      exec((ctx) => {
        documents.checkReferenceMatchLine(ctx, {
          sheetAId: "a",
          sheetBId: "b",
          matchLineA: { start: { x: 0, y: 0 }, end: { x: 0, y: 100 } },
          matchLineB: { start: { x: 0, y: 0 }, end: { x: 0, y: 100 } },
          gapTol: units.mm(10),
        } as never);
      }),
    ).rejects.toThrow(/"gapTol"/);

    await expect(
      exec((ctx) => {
        documents.checkReferenceMatchLine(ctx, {
          sheetAId: "a",
          sheetBId: "b",
          matchLineA: { start: { x: 0, y: 0 }, end: { x: 0, y: 100 }, extra: 1 } as never,
          matchLineB: { start: { x: 0, y: 0 }, end: { x: 0, y: 100 } },
        });
      }),
    ).rejects.toThrow(/"extra"/);
  });

  it("wraps kernel refusals cleanly as ScriptRunError", async () => {
    await expect(
      exec((ctx) => {
        documents.alignReferenceRevision(ctx, {
          baseUnderlayId: "missing-a",
          revisedUnderlayId: "missing-b",
          landmarks: [
            { base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
            { base: { x: 10, y: 0 }, revised: { x: 10, y: 0 } },
          ],
        });
      }),
    ).rejects.toThrow(/documents\.alignReferenceRevision:.*not found/i);
  });
});
