/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, partClashGeometry, partClashPrisms, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, parts, runScript, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each([[0, 1], [0.0004, 1], [0, 3]])("keeps a bar clear of the second sensor with a %s mm offset and %sx end scale", async (fraction, scale) => {
  const m: ModelState = { modelId: "loft", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const levelId = building.level(ctx, { name: "Test level", elevation: units.mm(0) });
      const oct = [[0, -10], [7 + fraction, -7], [10, 0], [7, 7], [0, 10], [-7, 7], [-10, 0], [-7, -7]] as const;
      const section = (at: number) => ({
        at: units.mm(at), on: "front" as const,
        profile: parts.polygon(oct.map(([u, v]) => [units.mm(u * (at ? scale : 1) + at), units.mm(v + at / 10)])),
      });
      const bar = parts.part("Bar", { type: "Sloping", category: "generic" }).loft([section(0), section(6000 + fraction)]).build();
      const size = units.mm(50);
      const cube = parts.part("Sensor", { type: "50", category: "electrical_equipment" }).box({ length: size, width: size, height: size })
        .clearance({ id: "access", name: "Service", purpose: "service_access", face: "front", depth: units.mm(120) }).build();
      ctx.edit({ type: "save_part_types", label: "Probe types", types: [{ typeId: "rod", definition: bar }, { typeId: "probe", definition: cube }] });
      for (const [partId, typeId, x, y, offsetMm] of [["bar", "rod", 0, 0, 0], ["hit", "probe", 3020, 2985, 275], ["clear", "probe", 3000, 1000, 275], ["access", "probe", 4000, 4100, 375]] as const) {
        ctx.edit({ type: "place_part", partId, typeId, levelId, position: { x, y }, offsetMm });
      }
      ctx.report("pairs", checks.clashReport(ctx, { scope: "touched", types: ["hard"] }).findings?.map(f => f.elementIds));
      ctx.report("service", checks.clashReport(ctx, { scope: "touched", types: ["clearance"] }).findings?.map(f => f.elementIds));
    },
  });
  const out = await runScript(script, { slice: sliceModel(m, { all: true }, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "sha256:loft" });
  expect(out.report).toEqual([{ label: "pairs", value: [["bar", "hit"]] }, { label: "service", value: [["access", "bar"]] }]);
});

it("keeps rounded corners, but declines a two-step spread even if each end is within one step of the first corner", () => {
  const loft = (left: number) => {
    const end = (at: number, l: number, r: number) => ({
      on: "front" as const, at: units.mm(at),
      profile: parts.polygon(([[0, -12], [r, 0], [0, 12], [l, 0]] as const).map(([u, v]) => [units.mm(u + at), units.mm(v)])),
    });
    return parts.part("Test", { type: "Bar", category: "generic" }).loft([end(0, -12, 12), end(1000, left, 12.001)]).build();
  };
  const pieces = partClashPrisms(loft(-12));
  expect(pieces).toHaveLength(1);
  expect(pieces![0]![1]).toContainEqual([1000, 1012.001, 0]);
  expect(partClashPrisms(loft(-12.001))).toBeNull();
});

it("encloses all joined tapers, including rounded mesh stations, without claiming exact material", () => {
  const section = (at: number, u: number, r: number) => ({
    at: units.mm(at), on: "front" as const,
    profile: parts.polygon([[-r, 0], [0, -r], [r, 0], [0, r]].map(([x, y]) => [units.mm(u + x!), units.mm(y!)])),
  });
  const start = section(0.1, 0, 50), mid = section(300.3, 700, 80), end = section(500.2, 900, 40);
  const builder = () => parts.part("Probe", { type: "Taper", category: "generic" });
  const def = builder().loft([start, mid]).loft([mid, end]).build();
  expect(partClashPrisms(def)).toBeNull();
  const geometry = partClashGeometry(def);
  expect(geometry?.kind).toBe("loft envelopes");
  expect(geometry?.pieces).toHaveLength(2);
  for (const [i, [a, b]] of geometry!.pieces.entries()) {
    const [x, y] = [[0.1, 300.3], [300.3, 500.2]][i]!;
    expect(a[0]![0]).toBeLessThanOrEqual(Math.min(x!, Math.fround(x!)));
    expect(b[0]![0]).toBeGreaterThanOrEqual(Math.max(y!, Math.fround(y!)));
  }
  // No partial enclosure if even one feature needs the general fallback.
  expect(partClashGeometry(builder().loft([start, mid]).loft([start, mid, end]).build())).toBeNull();
});
