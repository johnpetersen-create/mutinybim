/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, partClashCells, partClashGeometry, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";
import { building, checks, defineScript, parts, routes, runScript, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

it("refuses a malformed clearance evidence request before it reads anything", async () => {
  const empty: ModelState = { modelId: "clearance-evidence-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(() => checks.clearanceEvidence(ctx, { first: "", second: "b" })).toThrow(/needs first/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a" } as never)).toThrow(/needs second/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", gap: 1 } as never)).toThrow(/gap/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", softClearance: units.mm(-1) })).toThrow(/softClearance must/);
      // A measure is SI: a second unit label would be ignored and turn 1 in. into 1 m.
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", softClearance: { kind: "length", value: 1, unit: "in" } as never })).toThrow(/softClearance has an extra unit/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", structureClearance: { kind: "length", value: 2, unit: "in" } as never })).toThrow(/structureClearance has an extra unit/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", softClearance: 25.4 as never })).toThrow(/softClearance must be a length/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", softClearance: { kind: "area", value: 1 } as never })).toThrow(/softClearance must be a length/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b" })).toThrow(/no element a/);
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:clearance-evidence" });
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});

it("holds a pair to units.in(1) as 25.4 mm: a 100 mm gap is clear of it", async () => {
  const empty: ModelState = { modelId: "clearance-evidence-inch", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const side = 300, gap = 100;
      const run = (id: string, kind: string, y: number) => routes.along(ctx, {
        level, domain: "duct", size: routes.rect(units.mm(side), units.mm(side)), system: { id, kind, name: id }, height: units.mm(2_500),
        points: [{ x: units.mm(0), y: units.mm(y), height: units.mm(2_500) }, { x: units.mm(4_000), y: units.mm(y), height: units.mm(2_500) }],
      });
      const a = run("Inch supply", "supply_air", 0), b = run("Inch return", "return_air", side + gap);
      const e = checks.clearanceEvidence(ctx, { first: a.segment(1), second: b.segment(1), softClearance: units.in(1) });
      ctx.report("clearance", measureIn(e.clearance!, "mm"));
      ctx.report("least", measureIn(e.least!, "mm"));
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:clearance-evidence-inch" });
  const [clearance, least] = result.report!.map((r) => r.value as number);
  expect(clearance).toBeCloseTo(25.4, 6);
  expect(least).toBeCloseTo(100, 3);
  expect(least).toBeGreaterThan(clearance!);
});

it("reads a part measured on envelopes round its lofts as a bound, never as an exact gap", async () => {
  const m: ModelState = { modelId: "clearance-evidence-loft", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const levelId = building.level(ctx, { name: "Test level", elevation: units.mm(0) });
      // A square twisted a quarter turn along its length: its sides are not flat, so it can't be split into exact
      // cells, and without a solid engine the clash check measures an envelope round it.
      const section = (at: number, ring: readonly (readonly [number, number])[]) => ({
        at: units.mm(at), on: "front" as const, profile: parts.polygon(ring.map(([x, y]) => [units.mm(x), units.mm(y)])),
      });
      const d = 50 * Math.SQRT2;
      const probe = parts.part("Probe", { type: "Twist", category: "generic" })
        .loft([section(0, [[-50, -50], [50, -50], [50, 50], [-50, 50]]), section(600, [[0, -d], [d, 0], [0, d], [-d, 0]])]).build();
      expect(partClashGeometry(probe)?.kind).toBe("loft envelopes");
      expect(partClashCells(probe)).toBeNull();
      const size = units.mm(50);
      const cube = parts.part("Sensor", { type: "50", category: "electrical_equipment" }).box({ length: size, width: size, height: size }).build();
      ctx.edit({ type: "save_part_types", label: "Probe types", types: [{ typeId: "taper", definition: probe }, { typeId: "cube", definition: cube }] });
      ctx.edit({ type: "place_part", partId: "probe-1", typeId: "taper", levelId, position: { x: 0, y: 0 }, offsetMm: 500 });
      ctx.edit({ type: "place_part", partId: "sensor-1", typeId: "cube", levelId, position: { x: 0, y: 400 }, offsetMm: 500 });
      ctx.report("evidence", checks.clearanceEvidence(ctx, { first: "probe-1", second: "sensor-1" }));
      // The duct runs past the envelope's (d, d) corner. Its true surface is
      // 22 mm from that point, but a flat between two sampled corners is farther.
      const side = d + (50 + 22) / Math.SQRT2;
      const height = units.mm(500 + side);
      const duct = routes.along(ctx, { level: levelId, domain: "duct", size: routes.round(units.mm(100)),
        system: { id: "return", kind: "return_air", name: "Return" }, height,
        points: [-900, 900].map(x => ({ x: units.mm(x), y: units.mm(side), height })) });
      ctx.report("sampled", checks.clearanceEvidence(ctx, { first: "probe-1", second: duct.segment(1) }));
    },
  });
  const out = await runScript(script, { slice: sliceModel(m, { all: true }, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "sha256:clearance-evidence-loft" });
  const e = out.report![0]!.value as ReturnType<typeof checks.clearanceEvidence>;
  expect(e.first.read).toBe("envelope");
  expect(e.status).toBe("broad_phase_only");
  expect(e.least).toBeUndefined();
  expect(e.note).toMatch(/envelope/);
  const sampled = out.report![1]!.value as ReturnType<typeof checks.clearanceEvidence>;
  expect(sampled).toMatchObject({ status: "broad_phase_only", second: { read: "sampled" } });
  // The kit stores the two plan coordinates to 0.001 mm. Subtract the true
  // 50 mm radius, not the apothem to a sampled flat.
  expect(measureIn(sampled.gap!, "mm")).toBeCloseTo((121.622 - 70.711) * Math.SQRT2 - 50, 6);
});
