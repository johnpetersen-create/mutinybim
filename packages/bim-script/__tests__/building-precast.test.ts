/**
 * @jest-environment node
 *
 * `building.beam` / `building.column` with a precast concrete `section`
 * (#1209): the member takes the precast class, its catalogue designation and
 * precast concrete, the takeoff reports its concrete volume from the true
 * section, and an unknown section is refused in words instead of becoming a
 * default steel beam.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, executeCommand, takeoffTotals, WALLS_TOP_CONSTRAINT_FEATURE, withUpgradePolicy, type Beam, type Column, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { precastSectionById } from "@permitzip/bim-pack-structural";
import { to } from "@permitzip/bim-units";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

const FT = 304.8;
const empty = (): ModelState => ({ modelId: "script-precast", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(body: (ctx: ScriptContext) => void, start = empty()): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]), values: {}, scriptHash: "sha256:precast-test" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  let model = start;
  withUpgradePolicy(
    () => true,
    () => {
      for (const cmd of out.batches) {
        const res = executeCommand(model, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        model = { ...res.model, revision: (model.revision + 1) as Revision };
      }
    },
  );
  return model;
}

const levels = (ctx: ScriptContext) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
  building.level(ctx, { id: "L2", name: "Level 2", elevation: units.ft(11) });
};

describe("building.beam and building.column with a precast section", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("makes precast members with their designation, material and true-section volume", async () => {
    const model = await run((ctx) => {
      levels(ctx);
      building.column(ctx, { id: "c1", level: "L1", at: { x: units.ft(0), y: units.ft(0) }, topLevel: "L2", section: "pc24x24", mark: "C1" });
      building.beam(ctx, { id: "it1", level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(36), y: units.ft(0) }, section: "IT32/20", mark: "IT-1" });
      building.beam(ctx, { id: "dt1", level: "L2", from: { x: units.ft(6), y: units.ft(0) }, to: { x: units.ft(6), y: units.ft(60) }, section: "12dt30", mark: "DT-1" });
    });
    const dt = model.elements["dt1"] as Beam;
    expect(dt.classId).toBe("struct.beam_precast");
    expect(dt.values).toMatchObject({ "struct.section": "12DT30", "material.id": "struct.precast_concrete", mark: "DT-1" });
    expect(dt.widthMm).toBeCloseTo(144 * 25.4, 6);
    expect(dt.depthMm).toBeCloseTo(30 * 25.4, 6);
    const col = model.elements["c1"] as Column;
    expect(col.classId).toBe("struct.column_precast");
    expect(col.material).toBe("concrete");
    expect(col.size).toEqual({ x: 609.6, y: 609.6 });
    const vol = (cls: string) => takeoffTotals(model.elements).filter((t) => t.classId === cls && t.measure.key === "qto.volume").reduce((s, t) => s + t.value, 0);
    const area = (id: string) => to(precastSectionById(id)!.area, "m2");
    expect(vol("struct.beam_precast")).toBeCloseTo(area("12DT30") * 60 * FT * 1e-3 + area("IT32/20") * 36 * FT * 1e-3, 9);
    expect(vol("struct.column_precast")).toBeCloseTo(0.6096 * 0.6096 * 11 * FT * 1e-3, 9);
  });

  it("reports slope length and plan-run volume for a catalogue ramp tee with plumb ends", async () => {
    const model = await run((ctx) => {
      levels(ctx);
      building.beam(ctx, { id: "ramp", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(0) },
        section: "12DT30", startOffset: units.ft(1), endOffset: units.ft(4) });
    });
    const measures = takeoffTotals(model.elements).filter((row) => row.classId === "struct.beam_precast");
    const value = (key: string) => measures.find((row) => row.measure.key === key)?.value;
    expect(value("qto.length")).toBeCloseTo(Math.hypot(60, 3) * FT * 1e-3, 6);
    expect(value("qto.volume")).toBeCloseTo(to(precastSectionById("12DT30")!.area, "m2") * 60 * FT * 1e-3, 6);
  });

  it("checks flange width through the same input that sets the beam dimensions", async () => {
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(0) }, section: "12DT34+3", width: units.ft(12), values: { "struct.flange_width": 2895.6 } });
    })).rejects.toThrow(/flange width with width and section/);
  });

  it("refuses a size or class that would disagree with a precast section", async () => {
    await expect(run((ctx) => {
      levels(ctx);
      building.column(ctx, { level: "L1", at: { x: units.ft(0), y: units.ft(0) }, topLevel: "L2", section: "PC24X24", width: units.in(12) });
    })).rejects.toThrow(/PC24X24.*width/);
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, section: "12DT30", classId: "struct.beam_steel" });
    })).rejects.toThrow(/12DT30.*struct.beam_precast/);
  });

  it("still makes a steel beam from a wide-flange section", async () => {
    const model = await run((ctx) => {
      levels(ctx);
      building.beam(ctx, { id: "b1", level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, section: "W16x26" });
    });
    expect(model.elements["b1"]).toMatchObject({ classId: "struct.beam_steel", values: { "struct.section": "W16X26" } });
  });

  it("refuses an unknown section in words listing the families, and a column section on a beam", async () => {
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(0) }, section: "12DT31" });
    })).rejects.toThrow(/building\.beam: "12DT31" isn't a section in the Structural catalogue\. A beam takes a wide-flange steel section \(W8X31.*precast double tees \(10DT24, 10DT24\+2, 10DT24\+3, 10DT26, .*15DT34\+3\); inverted tees/);
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, section: "PC24X24" });
    })).rejects.toThrow(/"PC24X24" is a precast column section, not a beam section/);
  });

  it("gives a field-topped double tee its own flange width, and refuses one that misses its stems", async () => {
    const model = await run((ctx) => {
      levels(ctx);
      building.beam(ctx, { id: "dt-full", level: "L2", from: { x: units.ft(6), y: units.ft(0) }, to: { x: units.ft(6), y: units.ft(60) }, section: "12DT34+3", baseOffset: units.in(-3), mark: "DT-1" });
      building.beam(ctx, { id: "dt-cut", level: "L2", from: { x: units.ft(16.75), y: units.ft(0) }, to: { x: units.ft(16.75), y: units.ft(60) }, section: "12DT34+3", width: units.in(114), baseOffset: units.in(-3), mark: "DT-2" });
      building.beam(ctx, { id: "dt-own", level: "L2", from: { x: units.ft(30), y: units.ft(0) }, to: { x: units.ft(30), y: units.ft(60) }, section: "12DT34+3", width: units.ft(12), mark: "DT-3" });
    });
    const cut = model.elements["dt-cut"] as Beam;
    expect(cut.values).toMatchObject({ "struct.section": "12DT34+3", mark: "DT-2" });
    expect(cut.values?.["struct.flange_width"]).toBeCloseTo(114 * 25.4, 6);
    expect(cut.widthMm).toBeCloseTo(114 * 25.4, 6);
    expect(cut.depthMm).toBeCloseTo(34 * 25.4, 6);
    // Its nominal width stores no flange width.
    expect((model.elements["dt-full"] as Beam).values?.["struct.flange_width"]).toBeUndefined();
    expect((model.elements["dt-own"] as Beam).values?.["struct.flange_width"]).toBeUndefined();
    const vol = (id: string) => takeoffTotals({ [id]: model.elements[id]!, ...Object.fromEntries(Object.entries(model.elements).filter(([, e]) => e.kind === "level")) }).filter((t) => t.measure.key === "qto.volume").reduce((s, t) => s + t.value, 0);
    expect(vol("dt-cut") / (60 * FT * 1e-3)).toBeCloseTo(698.4 * 25.4 * 25.4 * 1e-6, 9);
    expect(vol("dt-full") / (60 * FT * 1e-3)).toBeCloseTo(to(precastSectionById("12DT34+3")!.area, "m2"), 9);

    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(0), y: units.ft(60) }, section: "12DT34+3", width: units.ft(6) });
    })).rejects.toThrow(`building.beam: 12DT34+3's flange can't be narrower than its stems' outer faces. Use at least 6'-9".`);
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(0), y: units.ft(60) }, section: "12DT34+3", width: units.mm(2000) });
    }, { ...empty(), settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } })).rejects.toThrow("Use at least 2 057 mm.");
    // Width is still the catalogue's on any other precast section.
    await expect(run((ctx) => {
      levels(ctx);
      building.beam(ctx, { level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(36), y: units.ft(0) }, section: "IT32/20", width: units.in(30) });
    })).rejects.toThrow(/IT32\/20 sets its own width/);
  });
});
