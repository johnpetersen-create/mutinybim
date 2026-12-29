/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS, asRevision, executeCommand, generateAssetBasis, withUpgradePolicy,
  type AssetDesignBasis, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { asRoof, roofPlane } from "@permitzip/bim-pack-architecture";
import { building, defineScript, runScript, searchReference, sliceModel } from "../src";

const LEVEL = "envelope-level";
const LEVEL_Z = 250;
const PIN = `sha256:${"e".repeat(64)}`;
const specified = { state: "specified" as const, basis: PIN };
const corners = (...pairs: [string, string][]) => pairs.map(([x, y]) => ({ x, y }));
const notched = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y2"], ["x0", "y2"]);

function basis(envelopes: NonNullable<AssetDesignBasis["envelopes"]>, revision = "r1"): AssetDesignBasis {
  const at = (marks: number[], axis: string) => marks.map((m, i) => ({ id: `${axis}${i}`, label: `${axis.toUpperCase()}${i}`, at: m }));
  return { assetId: "cover-case", revision, name: "Covered hall", unit: "m", datum: { mode: "local" },
    grid: { x: at([0, 4, 8, 12], "x"), y: at([0, 5, 10, 14], "y") },
    zones: [{ id: "hall", label: "Hall", x0: "x0", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 4.4, reference: specified }],
    members: [], sections: [{ id: "cut", axis: "x", station: "x1" }], envelopes };
}
const floor = { id: "deck", label: "Notched hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified, outline: notched } as const;
const shed = { id: "south", label: "Shed roof", surface: "shed_cover", underside: 4, thickness: 0.2, reference: specified,
  grade: { axis: "x", toward: "positive", rise: 0.05 }, outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]) } as const;
const notchedRoof = { id: "notched-roof", label: "Notched roof", surface: "flat_cover", underside: 4, thickness: 0.2, reference: specified, outline: notched } as const;
const later = { ...floor, id: "mezzanine", label: "Mezzanine", top: 2.6, reference: { state: "provisional" as const, why: "Mezzanine not yet agreed" } };

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply({ modelId: "asset-envelope-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Raised level", elevationMm: LEVEL_Z });
}

function place(model: ModelState, input: AssetDesignBasis, previous?: AssetDesignBasis, locked?: readonly string[]) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["grid", "part", "part_type", "organization", "slab", "architecture.roof"] }, parameters: {},
    run(ctx) {
      try {
        const out = building.placeAssetBasis(ctx, input, { level: LEVEL, reviewedSha256: building.previewAssetBasis(input).sha256, ...(previous ? { previous } : {}), ...(locked ? { locked } : {}) });
        ctx.report("placed", { gridIds: out.gridIds, envelopes: out.envelopes, envelopeReferenceOnly: out.envelopeReferenceOnly });
      } catch (error) {
        ctx.report("refused", error instanceof Error ? error.message : String(error));
      }
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
}

describe("asset basis floors and covers", () => {
  it("places a notched slab and a shed roof at their model heights, and keeps the rest as reference", async () => {
    const initial = base();
    const out = await place(initial, basis([floor, shed, notchedRoof, later]));
    if (out.kind !== "edits") throw new Error("expected an edit preview");
    expect(out.report).toEqual([{ label: "placed", value: {
      gridIds: expect.any(Array),
      envelopes: ["cover-case-envelope-deck", "cover-case-envelope-south"],
      envelopeReferenceOnly: [
        { id: "cover-case-envelope-notched-roof", reason: "concave_cover", detail: expect.stringMatching(/convex pieces/) },
        { id: "cover-case-envelope-mezzanine", reason: "provisional", detail: "Mezzanine not yet agreed" },
      ],
    } }]);
    const final = out.batches.reduce(apply, initial);
    const slab = final.elements["cover-case-envelope-deck"];
    if (slab?.kind !== "slab") throw new Error("expected a native slab");
    expect(slab.outline).toEqual([{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 14000 }, { x: 8000, y: 14000 }, { x: 8000, y: 10000 }, { x: 0, y: 10000 }]);
    expect(slab.thickness).toBe(150);
    // Top at +0.10 m from model zero, stored as an offset from the raised level.
    expect(slab.placement).toMatchObject({ kind: "area", levelId: LEVEL, offsetMm: 100 - LEVEL_Z });
    const roof = asRoof(final.elements["cover-case-envelope-south"]!);
    if (!roof) throw new Error("expected a native roof");
    expect(roof).toMatchObject({ form: "shed", thicknessMm: 200, baseOffsetMm: 4000 - LEVEL_Z, slope: { rise: 0.05, directionDeg: 0 } });
    // The roof's own plane starts at the west edge, where the basis puts its low side.
    expect(roofPlane(roof)?.low.x).toBe(0);
    expect(final.elements["cover-case-envelope-notched-roof"]).toBeUndefined();
    expect(final.elements["cover-case-envelope-mezzanine"]).toBeUndefined();
  });

  it("refuses a second placement over an existing envelope and stages nothing", async () => {
    const first = await place(base(), basis([floor]));
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const out = await place(placed, { ...basis([floor]), assetId: "cover-case" });
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
    expect(out.report?.[0]?.value).toMatch(/already|grid line/);
  });

  it("does not regenerate a changed floor or cover in place", async () => {
    const before = basis([floor, shed]);
    const first = await place(base(), before);
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const after = basis([floor, { ...shed, grade: { ...shed.grade, rise: 0.04 } }], "r2");
    const out = await place(placed, after, before);
    expect(out).toMatchObject({ kind: "edits", steps: 0, report: [{ label: "refused", value: expect.stringMatching(/does not update floors or covers/) }] });
  });

  it("refuses a revised locked reference-only envelope without staging an edit", async () => {
    const before = basis([later]);
    const first = await place(base(), before);
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const out = await place(placed, basis([{ ...later, top: 3.5 }], "r2"), before, ["cover-case-envelope-mezzanine"]);
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [],
      report: [{ label: "refused", value: expect.stringMatching(/changes locked cover-case-envelope-mezzanine/) }] });
  });

  it("places a flat cover and a negative y grade using the Architecture roof adapter", async () => {
    const flat = { ...notchedRoof, outline: shed.outline };
    const negative = { ...shed, grade: { ...shed.grade, axis: "y" as const, toward: "negative" as const } };
    for (const input of [flat, negative]) {
      const out = await place(base(), basis([input]));
      if (out.kind !== "edits") throw new Error("expected an edit preview");
      const placed = out.batches.reduce(apply, base());
      const roof = asRoof(placed.elements[`cover-case-envelope-${input.id}`]!);
      expect(roof).toMatchObject({ baseOffsetMm: 4000 - LEVEL_Z, thicknessMm: 200 });
      if (input.surface === "flat_cover") expect(roof?.form).toBe("flat");
      else expect(roof?.slope).toEqual({ rise: 0.05, directionDeg: 270 });
    }
  });

  it("lists the envelope cut on the section the preview returns", () => {
    const cut = generateAssetBasis(basis([floor, shed])).sections[0]!.envelopeCuts!;
    expect(cut.map((row) => [row.envelopeId, row.from.height?.topMm, row.to.alongMm])).toEqual([
      ["cover-case-envelope-deck", 100, 10000], ["cover-case-envelope-south", 4400, 10000],
    ]);
  });

  it("finds the preview when looking for a floor or roof from a design basis", () => {
    expect(searchReference("shed roof from grid stations", 5).map((hit) => hit.name)).toContain("building.placeAssetBasis");
  });
});
