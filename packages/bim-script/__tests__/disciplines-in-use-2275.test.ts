/**
 * @jest-environment node
 *
 * checks.disciplinesInUse (#2275): which disciplines the whole working model
 * draws, the read the editor's Focused layout uses for its trade tabs.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE, disciplinesInUse, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, checks, defineScript, runScript, sliceModel, units, type DisciplinesInUseReport, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units;

const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE];

async function run(start: ModelState, body: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }) {
  const script = defineScript({ kind: "layout", reads: reads as never, parameters: {}, run: body });
  const slice = sliceModel(start, script.manifest.reads, [], FEATURES);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:disciplines-in-use" });
}

const empty = (): ModelState => ({ modelId: "dis-2275", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });

it("an empty model draws no discipline and has nothing unclassified", async () => {
  let read: DisciplinesInUseReport | undefined;
  await run(empty(), (ctx) => { read = checks.disciplinesInUse(ctx); ctx.report("read", read); });
  expect(read).toEqual({ disciplines: [], unclassified: { elements: 0, kinds: [] }, elements: 0 });
});

it("counts the script's own edits, labels each discipline, and agrees with the kernel read", async () => {
  const start = twoLevels().head;
  let before: DisciplinesInUseReport | undefined;
  let after: DisciplinesInUseReport | undefined;
  await run(start, (ctx) => {
    before = checks.disciplinesInUse(ctx);
    building.wall(ctx, { level: "L1", from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, thickness: mm(150), height: mm(3000) });
    after = checks.disciplinesInUse(ctx);
  });
  const kernel = disciplinesInUse(start.elements);
  expect(before?.disciplines.map((d) => [d.discipline, d.elements])).toEqual(kernel.disciplines.map((d) => [d.discipline, d.elements]));
  expect(before?.elements).toBe(Object.keys(start.elements).length);
  // The wall has the architecture pack's class: Architecture joins the list with one element.
  const arch = after?.disciplines.find((d) => d.discipline === "architecture");
  expect(arch).toMatchObject({ label: expect.stringMatching(/architecture/i) });
  expect(arch!.elements - (before?.disciplines.find((d) => d.discipline === "architecture")?.elements ?? 0)).toBe(1);
  for (const d of after!.disciplines) expect(d.label.length).toBeGreaterThan(0);
});

it("refuses a partial read rather than reporting fewer trades", async () => {
  // A slab a levels-only read leaves out: the slice is partial.
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "slab", levelId: "L1", elementId: "pad", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }, { x: 0, y: 2000 }] } });
  await expect(run(m.head, (ctx) => { checks.disciplinesInUse(ctx); }, { levels: true })).rejects.toThrow(/checks.disciplinesInUse needs a complete working model. Set reads: \{ all: true \}/);
});

it("refuses a complete read of a host-scoped area", async () => {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { checks.disciplinesInUse(ctx); } });
  const slice = sliceModel(twoLevels().head, script.manifest.reads, [], FEATURES, {}, { areaOnly: true });
  expect(slice).toMatchObject({ complete: true, areaOnly: true });
  await expect(runScript(script, { slice, values: {}, scriptHash: "sha256:area-only" })).rejects.toThrow(/checks.disciplinesInUse .*without a level or zone/);
});

it("takes no options, so a misplaced spec is an error and not silently ignored", async () => {
  await expect(run(empty(), (ctx) => { (checks.disciplinesInUse as (ctx: ScriptContext, spec: unknown) => unknown)(ctx, {}); })).rejects.toThrow(/takes no options/);
  await expect(run(empty(), (ctx) => { (checks.disciplinesInUse as (ctx: ScriptContext, spec: unknown) => unknown)(ctx, undefined); })).rejects.toThrow(/takes no options/);
});
