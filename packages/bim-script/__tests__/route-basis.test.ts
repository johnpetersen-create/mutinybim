// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { ScriptReadError, defineScript, routes, runScript, sliceModel, units, type RouteBasisInput, type RouteBasisReview } from "../src";

installFirstPartyAddOns();

function build(commands: readonly Command[]): ModelState {
  const empty: ModelState = { modelId: "route-basis-script", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () =>
    [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands].reduce((model, command) => {
      const r = executeCommand(model, command);
      if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      return r.model;
    }, empty),
  );
}

const model = build([
  {
    type: "route_run",
    idPrefix: "cw",
    levelId: "L1",
    domain: "pipe",
    size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
    system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
    elevationMm: 2800,
    insulation: { kind: "wrap", thicknessMm: 25.4 },
    points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }],
  },
  {
    type: "route_run",
    idPrefix: "tray",
    levelId: "L1",
    domain: "profile",
    size: { shape: "rect", width: 300, height: 100, openWallMm: 2 },
    system: { id: "sys-tray", kind: "electrical.data_tray", name: "Data Tray" },
    elevationMm: 2800,
    points: [{ x: 0, y: 4000 }, { x: 3000, y: 4000 }],
  },
  {
    type: "route_run",
    idPrefix: "sa",
    levelId: "L1",
    domain: "duct",
    size: { shape: "round", diameter: 304.8 },
    system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
    elevationMm: 3100,
    insulation: { kind: "wrap", thicknessMm: 50.8 },
    points: [{ x: 0, y: 5000 }, { x: 3000, y: 5000 }],
  },
]);

async function review(input: RouteBasisInput, reads: { all?: true; kinds?: string[]; ids?: string[] } = { all: true }): Promise<RouteBasisReview> {
  const before = JSON.stringify(model);
  let value: RouteBasisReview | undefined;
  const script = defineScript({
    kind: "route",
    reads,
    parameters: {},
    run(ctx) {
      value = routes.reviewBasis(ctx, input);
      ctx.report("basis", value.counts);
    },
  });
  const out = await withUpgradePolicy((f) => SERVER_FEATURES.includes(f), () =>
    runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}), values: {}, scriptHash: "basis" }),
  );
  expect(JSON.stringify(model)).toBe(before);
  expect(out.kind === "edits" ? out.batches.length : 0).toBe(0);
  if (!value) throw new Error("no review");
  return value;
}

describe("routes.reviewBasis", () => {
  it("resolves catalogued copper pipe by system id with OD, ID, wall, end types and insulation", async () => {
    const r = await review({ system: "sys-cw" }, { kinds: ["mep_system", "run_segment", "run_fitting"] });
    expect(r.system).toMatchObject({ id: "sys-cw", kind: "domestic_cold_water", domain: "pipe" });
    expect(r.counts).toEqual({ total: 3, catalogueRow: 3, envelopeOnly: 0, sizeNotInCatalogue: 0, noStockProduct: 0 });
    expect(r.members.find((m) => m.id === "cw-s1")).toMatchObject({
      basis: "catalogue_row",
      productName: "Copper tube, type L",
      standard: "ASTM B88",
      outsideDiameterMm: 53.975,
      insideDiameterMm: 50.419,
      wallThicknessMm: 1.778,
      outerEnvelope: { shape: "round", diameterMm: 104.775 },
    });
  });

  it("contrasts catalogued pipe against open tray and wrapped round duct in one selection", async () => {
    const r = await review({ members: ["cw-s1", "tray-s1", "sa-s1"] });
    expect(r.system).toBeNull();
    expect(r.counts).toEqual({ total: 3, catalogueRow: 1, envelopeOnly: 0, sizeNotInCatalogue: 0, noStockProduct: 2 });
    expect(r.members.find((m) => m.id === "tray-s1")).toMatchObject({
      basis: "no_stock_product",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      authoredSize: { shape: "rect", widthMm: 300, heightMm: 100, openWallMm: 2 },
    });
    expect(r.members.find((m) => m.id === "sa-s1")).toMatchObject({
      basis: "no_stock_product",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      outerEnvelope: { shape: "round", diameterMm: 406.4 },
    });
  });

  it("requires full route kinds when reviewing by system without explicit members", async () => {
    await expect(review({ system: "sys-cw" }, { kinds: ["mep_system"] })).rejects.toThrow(ScriptReadError);
  });

  it("works on newly staged runs inside the same script without mutating the saved model", async () => {
    let stagedBasis: RouteBasisReview | undefined;
    const script = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const pipe = routes.along(ctx, {
          id: "staged-pipe",
          level: "L1",
          domain: "pipe",
          size: routes.pipe(units.in(3), "pvc"),
          system: { id: "sys-staged", kind: "sanitary", name: "Staged Sanitary" },
          height: units.mm(2400),
          points: [{ x: units.mm(0), y: units.mm(8000) }, { x: units.mm(3000), y: units.mm(8000) }],
        });
        stagedBasis = routes.reviewBasis(ctx, { members: [pipe.segment(1)] });
        ctx.report("done", stagedBasis.counts);
      },
    });
    await withUpgradePolicy((f) => SERVER_FEATURES.includes(f), () =>
      runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}), values: {}, scriptHash: "staged" }),
    );
    expect(stagedBasis?.members[0]).toMatchObject({
      basis: "catalogue_row",
      materialId: "pvc",
      outsideDiameterMm: 88.9,
      insideDiameterMm: 77.927,
    });
  });
});
