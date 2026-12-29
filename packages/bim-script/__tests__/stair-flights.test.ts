/**
 * @jest-environment node
 *
 * Verifies `building.stair` with explicit asymmetric two-flight riser splits (`flightRisers` and `flight1Risers`).
 */
import {
  DEFAULT_SETTINGS,
  ELEMENTS_CORE_FEATURE,
  ELEMENTS_CREATE_FEATURE,
  KINDS_ADDON_SHAPES_FEATURE,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asStair, stairGeometry, stairLayout } from "@permitzip/bim-pack-architecture";
import { building, defineScript, runScript, sliceModel, units } from "../src";

function emptyModel(): ModelState {
  return { modelId: "stair-script-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function applyAll(start: ModelState, commands: readonly Command[]): ModelState {
  let cur = start;
  withUpgradePolicy(
    () => true,
    () => {
      for (const cmd of commands) {
        const res = executeCommand(cur, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        cur = { ...res.model, revision: (cur.revision + 1) as Revision };
      }
    },
  );
  return cur;
}

describe("building.stair unequal two-flight splits in bim-script", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("routes flightRisers: [14, 9] through building.stair to produce 14 + 9 flights in architecture layout and photometrics", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: units.mm(0), id: "L1" });
        const l2 = building.level(ctx, { name: "Level 2", elevation: units.mm(3600), id: "L2" });
        building.stair(ctx, {
          id: "exit-stair-1",
          level: l1,
          topLevel: l2,
          form: "u_shape",
          turn: "right",
          flightRisers: [14, 9],
          from: { x: units.mm(0), y: units.mm(0) },
          to: { x: units.mm(4000), y: units.mm(0) },
          width: units.mm(1200),
          landingDepth: units.mm(1200),
        });
        ctx.label("Exit stair with 14 + 9 risers");
      },
    });
    const base = emptyModel();
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]),
      values: {},
      scriptHash: "sha256:stair-flights-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("Expected edits output");
    const model = applyAll(base, out.batches.flatMap((b) => b.commands));
    const stair = asStair(model.elements["exit-stair-1"]!)!;
    const layout = stairLayout(stair, stairGeometry(stair, model.elements)!, 0);
    expect(layout.flights.map((f) => f.risers)).toEqual([14, 9]);
  });

  it.each([
    { name: "mismatched total", risers: 20, extra: false, error: /does not match flightRisers sum/ },
    { name: "third flight", risers: undefined, extra: true, error: /flightRisers.*exactly two/i },
  ])("rejects a $name before drawing the stair", async ({ risers, extra, error }) => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: units.mm(0), id: "L1" });
        const l2 = building.level(ctx, { name: "Level 2", elevation: units.mm(3600), id: "L2" });
        const flightRisers: [number, number] = [14, 9];
        // A tuple can grow at runtime even in a typed script.
        if (extra) flightRisers.push(5);
        building.stair(ctx, {
          level: l1,
          topLevel: l2,
          form: "u_shape",
          ...(risers === undefined ? {} : { risers }),
          flightRisers,
          from: { x: units.mm(0), y: units.mm(0) },
          to: { x: units.mm(4000), y: units.mm(0) },
        });
        ctx.label("Mismatch");
      },
    });
    const base = emptyModel();
    await expect(
      runScript(script, {
        slice: sliceModel(base, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]),
        values: {},
        scriptHash: "sha256:stair-flights-mismatch",
      }),
    ).rejects.toThrow(error);
  });

  it.each(["extra", "short", "valid"])("uses a computed %s split only once", async (shape) => {
    const first: [number, number] = [14, 9];
    if (shape === "extra") first.push(5);
    if (shape === "short") first.pop();
    let reads = 0;
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0), id: "L1" });
        const topLevel = building.level(ctx, { name: "Level 2", elevation: units.mm(3600), id: "L2" });
        building.stair(ctx, {
          id: "computed-stair", level, topLevel, form: "u_shape",
          get flightRisers(): [number, number] { return ++reads === 1 ? first : [13, 10]; },
          from: { x: units.mm(0), y: units.mm(0) },
          to: { x: units.mm(4000), y: units.mm(0) },
        });
        ctx.label("Computed split");
      },
    });
    const base = emptyModel();
    const preview = runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]),
      values: {},
      scriptHash: "sha256:stair-computed",
    });
    if (shape === "valid") {
      const out = await preview;
      if (out.kind !== "edits") throw new Error("Expected edits output");
      const model = applyAll(base, out.batches.flatMap((b) => b.commands));
      const stair = asStair(model.elements["computed-stair"]!)!;
      const layout = stairLayout(stair, stairGeometry(stair, model.elements)!, 0);
      expect(layout.flights.map((f) => f.risers)).toEqual([14, 9]);
    } else {
      await expect(preview).rejects.toThrow(/flightRisers.*exactly two/i);
    }
    expect(reads).toBe(1);
  });

  function stairWidthPreview(option: "width" | "widht") {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0), id: "L1" });
        const topLevel = building.level(ctx, { name: "Level 2", elevation: units.mm(3600), id: "L2" });
        const spec = {
          id: "stair-width",
          level,
          topLevel,
          from: { x: units.mm(0), y: units.mm(0) },
          to: { x: units.mm(4000), y: units.mm(0) },
          [option]: units.mm(1200),
        };
        building.stair(ctx, spec);
      },
    });
    const base = emptyModel();
    return runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]),
      values: {},
      scriptHash: `sha256:stair-option-${option}`,
    });
  }

  it("accepts a correctly spelled stair width", async () => {
    await expect(stairWidthPreview("width")).resolves.toMatchObject({ kind: "edits" });
  });

  it("refuses a misspelled stair width at runtime and names the unknown option", async () => {
    await expect(stairWidthPreview("widht")).rejects.toThrow(/widht/i);
  });
});
