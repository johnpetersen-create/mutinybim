/**
 * @jest-environment node
 *
 * #1317: duct sizing says when it could not hold the depth asked for, and
 * `mechanical.sizeDucts(apply: true)` says in the run's report what it left
 * unsized.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import {
  building,
  defineScript,
  equipment,
  mechanical,
  routes,
  runScript,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
  type SizeDuctsResult,
} from "@permitzip/bim-script";

installFirstPartyAddOns();

const ft = units.ft;
const inch = units.in;
const DIFFUSER = "builtin:supply-diffuser-24@1";

const EMPTY: ModelState = { modelId: "duct-hold", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(EMPTY, script.manifest.reads, [], SERVER_FEATURES);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:duct-hold" });
}

const valueOf = (out: ScriptOutput, label: string): unknown => out.report?.find((r) => r.label === label)?.value;
const lines = (out: ScriptOutput, label: string): string[] => (out.report ?? []).filter((r) => r.label === label).map((r) => String(r.value));
const reads = { levels: true, kinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type"] };

describe("mechanical.duct_size with a held depth", () => {
  it("says whether the suggested size is at the depth asked for", async () => {
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          for (const cfm of [3000, 6000]) ctx.report(`read ${cfm}`, ctx.read("mechanical.duct_size", { cfm, shape: "rect", height_mm: 304.8 }));
          ctx.report("read round", ctx.read("mechanical.duct_size", { cfm: 3000, shape: "round", height_mm: 304.8 }));
          ctx.report("read no hold", ctx.read("mechanical.duct_size", { cfm: 3000, shape: "rect" }));
        },
      }),
    );
    const held = valueOf(out, "read 3000") as Record<string, any>;
    expect(held.suggested.size).toEqual({ shape: "rect", width: 914.4, height: 304.8 });
    expect(held.holdHeightMm).toBe(304.8);
    expect(held.heightHeld).toBe(true);
    expect(held.note).toBeUndefined();

    const dropped = valueOf(out, "read 6000") as Record<string, any>;
    expect(dropped.suggested.size).toEqual({ shape: "rect", width: 711.2, height: 609.6 });
    expect(dropped.holdHeightMm).toBe(304.8);
    expect(dropped.heightHeld).toBe(false);
    expect(dropped.note).toMatch(/12" depth/);
    expect(dropped.note).toMatch(/28"x24"/);

    // Round duct and a read with no depth to hold carry neither field.
    for (const label of ["read round", "read no hold"]) {
      const a = valueOf(out, label) as Record<string, unknown>;
      expect(a).not.toHaveProperty("heightHeld");
      expect(a).not.toHaveProperty("holdHeightMm");
    }
  });
});

describe("mechanical.sizeDucts", () => {
  it("passes on in each proposal whether the depth was held, and reports a resize off that depth", async () => {
    let propose: SizeDuctsResult | undefined;
    let applied: SizeDuctsResult | undefined;
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          const a = routes.along(ctx, { id: "A", level: "L1", domain: "duct", size: routes.rect(inch(20), inch(12)), system: { id: "sa-a", kind: "supply_air", name: "Supply A" }, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }, { x: ft(30), y: ft(30) }] });
          const d1 = equipment.place(ctx, { level: "L1", type: DIFFUSER, at: { x: ft(15), y: ft(0) }, height: ft(7), mark: "SD-1" });
          const d2 = equipment.place(ctx, { level: "L1", type: DIFFUSER, at: { x: ft(30), y: ft(15) }, height: ft(7), mark: "SD-2" });
          mechanical.connectDiffusers(ctx, { id: "A-sd1", from: [{ part: d1, cfm: 3000 }], into: a.segment(1) });
          mechanical.connectDiffusers(ctx, { id: "A-sd2", from: [{ part: d2, cfm: 3000 }], into: a.segment(2) });
          const legs = [a.segment(1), a.segment(2)];
          propose = mechanical.sizeDucts(ctx, { segments: legs });
          applied = mechanical.sizeDucts(ctx, { segments: legs, holdHeight: inch(12), apply: true, idPrefix: "A-size" });
        },
      }),
    );
    for (const result of [propose, applied]) {
      const [s1, s2] = result!.segments;
      expect(s1).toMatchObject({ segmentId: "A-s1", holdHeight: 304.8, heightHeld: false });
      expect(s1!.note).toMatch(/12" depth/);
      expect(s2).toMatchObject({ segmentId: "A-s2", holdHeight: 304.8, heightHeld: true });
      expect(s2!.note).toBeUndefined();
    }
    expect(applied!.appliedCount).toBe(2);
    const report = lines(out, "mechanical.sizeDucts");
    expect(report).toHaveLength(1);
    expect(report[0]).toMatch(/^Resized without holding the depth: A-s1 \(.*12" depth/);
  });

  it("lists in the run's report what an apply left unsized", async () => {
    let applied: SizeDuctsResult | undefined;
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          const b = routes.along(ctx, { id: "B", level: "L1", domain: "duct", size: routes.rect(inch(12), inch(10)), system: { id: "sa-b", kind: "supply_air", name: "Supply B" }, height: ft(10), points: [{ x: ft(0), y: ft(60) }, { x: ft(30), y: ft(60) }, { x: ft(30), y: ft(63) }, { x: ft(60), y: ft(63) }] });
          const d3 = equipment.place(ctx, { level: "L1", type: DIFFUSER, at: { x: ft(45), y: ft(63) }, height: ft(7), mark: "SD-3" });
          const d4 = equipment.place(ctx, { level: "L1", type: DIFFUSER, at: { x: ft(55), y: ft(63) }, height: ft(7), mark: "SD-4" });
          mechanical.connectDiffusers(ctx, { id: "B-sd", from: [{ part: d3, cfm: 1000 }, { part: d4, cfm: 1000 }], into: b.segment(3) });
          applied = mechanical.sizeDucts(ctx, { segments: [b.segment(1), b.segment(2), b.segment(3)], apply: true, idPrefix: "B-size" });
        },
      }),
    );
    expect(applied!.appliedCount).toBe(2);
    expect(applied!.skipped.map((s) => s.segmentId)).toEqual(["B-s2"]);
    const report = lines(out, "mechanical.sizeDucts");
    expect(report).toHaveLength(1);
    expect(report[0]).toMatch(/^Resized 2 of 3 duct segments that needed a new size\. Left as they were: B-s2 \(.*3'-0" long.*\)\. Pass strict: true to stop the run at a refused resize instead\.$/);
  });

  it("reports nothing extra when every segment is resized at the depth held", async () => {
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          const c = routes.along(ctx, { id: "C", level: "L1", domain: "duct", size: routes.rect(inch(20), inch(12)), system: { id: "sa-c", kind: "supply_air", name: "Supply C" }, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }] });
          const d = equipment.place(ctx, { level: "L1", type: DIFFUSER, at: { x: ft(15), y: ft(0) }, height: ft(7), mark: "SD-1" });
          mechanical.connectDiffusers(ctx, { id: "C-sd", from: [{ part: d, cfm: 3000 }], into: c.segment(1) });
          const r = mechanical.sizeDucts(ctx, { segments: [c.segment(1)], apply: true, idPrefix: "C-size" });
          ctx.report("result", r);
        },
      }),
    );
    expect((valueOf(out, "result") as SizeDuctsResult).appliedCount).toBe(1);
    expect(lines(out, "mechanical.sizeDucts")).toEqual([]);
  });

  it("names ten ducts in a report line and counts the rest, so a large system can't fill the report", async () => {
    let applied: SizeDuctsResult | undefined;
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          const segments = Array.from({ length: 12 }, (_, i) =>
            routes.along(ctx, { id: `D${i}`, level: "L1", domain: "duct", size: routes.rect(inch(20), inch(12)), system: { id: "sa-d", kind: "supply_air", name: "Supply D" }, height: ft(10), points: [{ x: ft(0), y: ft(10 * i) }, { x: ft(30), y: ft(10 * i) }] }).segment(1),
          );
          applied = mechanical.sizeDucts(ctx, { segments, cfm: 6000, apply: true, idPrefix: "D-size" });
        },
      }),
    );
    expect(applied!.segments.filter((s) => s.heightHeld === false)).toHaveLength(12);
    const report = lines(out, "mechanical.sizeDucts");
    expect(report).toHaveLength(1);
    expect(report[0]).toContain("D9-s1 (");
    expect(report[0]).not.toContain("D10-s1");
    expect(report[0]).toMatch(/; and 2 more, listed in the result's segments$/);
  });

  it("says a duct with no air was left alone, without suggesting strict", async () => {
    const out = await run(
      defineScript({
        kind: "route",
        reads,
        parameters: {},
        run(ctx) {
          building.level(ctx, { name: "L1", elevation: ft(0) });
          const e = routes.along(ctx, { id: "E", level: "L1", domain: "duct", size: routes.rect(inch(20), inch(12)), system: { id: "sa-e", kind: "supply_air", name: "Supply E" }, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }] });
          mechanical.sizeDucts(ctx, { segments: [e.segment(1)], apply: true, idPrefix: "E-size" });
        },
      }),
    );
    const report = lines(out, "mechanical.sizeDucts");
    expect(report).toHaveLength(1);
    expect(report[0]).toMatch(/^Resized 0 of 0 duct segments that needed a new size\. Left as they were: E-s1 \(Segment carries 0 CFM/);
    expect(report[0]).not.toContain("strict");
  });
});
