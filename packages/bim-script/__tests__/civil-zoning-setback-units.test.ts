// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { civil, defineScript, runScript, sliceModel, units } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";

installFirstPartyAddOns();
const fresh = withShowcaseFixture();

it("reads ten feet as 3048 mm and refuses a second unit label on a setback", async () => {
  const model = fresh("zoning-setback-units");
  const read = async (value: ReturnType<typeof units.ft>) => {
    const script = defineScript({
      kind: "layout", reads: { kinds: ["zone"] }, parameters: {},
      run(ctx) {
        const control = { value, source: "Test" };
        const result = civil.zoningEnvelope(ctx, "civil-parcel-1", {
          display: "metric", edges: ["front", "side", "rear", "side"],
          setbacks: { front: control, side: control, rear: control },
        });
        const first = result.edges[0]?.setback;
        ctx.report("setback", { mm: first ? units.in_(first, "mm") : null });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:zoning-setback" });
    return out.report?.[0]?.value;
  };
  const malformed = { kind: "length", value: 10, unit: "ft" } as const;
  await expect(read(malformed)).rejects.toThrow(/extra unit field/);
  for (const value of [units.ft(10), units.mm(3048)]) {
    await expect(read(value)).resolves.toEqual({ mm: expect.closeTo(3048, 6) });
  }
});

it("accepts metric and imperial Measure controls in civil.checkZoning and stores mm+ft in setZoningRequirements", async () => {
  const model = fresh("zoning-check-units");
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["zone", "slab", "wall", "architecture.roof"] },
    parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Store metric setback and height cap controls on Parcel B-1" });
      civil.setZoningRequirements(ctx, "civil-parcel-1", {
        frontSetback: units.m(4.5),
        heightCap: units.m(12),
        heightCapBasis: "grade",
        maxLotCoveragePct: 50,
      });
      const metric = civil.checkZoning(ctx, "civil-parcel-1", {
        display: "metric",
        edges: ["front", "side", "rear", "side"],
        setbacks: {
          front: { value: units.m(4.5), source: "Metric code", verified: true },
          side: { value: units.m(3), source: "Metric code", verified: true },
          rear: { value: units.m(2), source: "Metric code", verified: true },
        },
        heightCap: { value: units.m(12), basis: "grade", source: "Metric code", verified: true },
        maxLotCoverage: { value: 50, source: "Metric code", verified: true },
        maxFar: { value: 0.65, source: "Metric code", verified: true },
      });
      const imperialFail = civil.checkZoning(ctx, "civil-parcel-1", {
        display: "imperial",
        edges: ["front", "side", "rear", "side"],
        setbacks: {
          front: { value: units.ft(15), source: "Imperial code", verified: true },
          side: { value: units.ft(10), source: "Imperial code", verified: true },
          rear: { fromParcel: true },
        },
        heightCap: { value: units.ft(18), basis: "grade", source: "Tighter imperial cap", verified: true },
      });
      ctx.report("results", {
        metricOverall: metric.overall,
        metricTopM: metric.envelope.envelope3d ? Math.round(units.in_(metric.envelope.envelope3d.topElevation, "m") * 10) / 10 : null,
        imperialFailOverall: imperialFail.overall,
        imperialHeightResult: imperialFail.controls.find((c) => c.control === "height")?.result,
        imperialSetbacksResult: imperialFail.controls.find((c) => c.control === "setbacks")?.result,
        imperialFarResult: imperialFail.controls.find((c) => c.control === "far")?.result,
      });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:zoning-check-units" });
  expect(out.report?.[0]?.value).toEqual({
    metricOverall: "pass",
    metricTopM: 12,
    imperialFailOverall: "fail",
    imperialHeightResult: "fail",
    imperialSetbacksResult: "not_checked",
    imperialFarResult: "not_set",
  });
  const commands = out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : [];
  const setCmd = commands.find((c) => c.type === "set_element_values");
  expect(setCmd && setCmd.type === "set_element_values" ? setCmd.values : {}).toMatchObject({
    "civil.front_setback_mm": 4500,
    "civil.height_cap_mm": 12000,
    "civil.height_cap_basis": "grade",
    "civil.max_lot_coverage_pct": 50,
  });
});
