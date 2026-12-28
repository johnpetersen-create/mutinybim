/**
 * @jest-environment node
 *
 * Door clearance and what is built into the floor under a door: a footing, its reinforcing bars, a pile or a pedestal
 * that stops below the floor is not in anybody's way. What stands on the landing, or sticks up through it, still is.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { Finding } from "@permitzip/bim-lint";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, modelSliceSchema, runScript, sliceModel, units, type ScriptContext } from "../src";

const { ft, in: inch } = units;
const LANDING = "architecture.exterior_door_landing";
const at = (xFt: number, yIn: number) => ({ x: ft(xFt), y: inch(yIn) });
/** The middle of the exterior door's landing on the swing side, and on the other side. */
const FRONT = at(6, 24);
const BACK = at(6, -24);

function baseModel(): ModelState {
  const level = (id: string, name: string, elevationMm: number) => ({ id, version: 1, authoredRev: {}, kind: "level", name, elevationMm }) as unknown as BimElement;
  return { modelId: "door-buried-parts", revision: asRevision(1), elements: { L0: level("L0", "Basement", -3000), L1: level("L1", "Level 1", 0) }, connections: [], settings: DEFAULT_SETTINGS };
}

/** What the check says about what `draw` puts at an exterior 36 x 80 in. door on Level 1, by the element in the way. */
async function findingsOn(draw: (ctx: ScriptContext) => readonly string[]): Promise<{ readonly ids: readonly string[]; readonly found: readonly Finding[] }> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["wall", "opening", "element_type", "component"] },
    parameters: {},
    run(ctx) {
      const wall = building.wall(ctx, { level: "L1", from: at(0, 0), to: at(12, 0), thickness: inch(6), height: ft(9) });
      building.door(ctx, { wall, along: ft(6), width: inch(36), height: inch(80), mark: "E-1", swing: "inward", external: true });
      const ids = draw(ctx);
      ctx.report("out", { ids: [...ids], found: checks.doorClearance(ctx, { codeBasis: "IBC 1010.1.5", scope: "all" }) });
    },
  });
  const slice = modelSliceSchema.parse(sliceModel(baseModel(), script.manifest.reads, [], SERVER_FEATURES));
  const output = await runScript(script, { slice, values: {}, scriptHash: "door-buried-parts" });
  if (output.kind !== "edits") throw new Error(`script stopped: ${JSON.stringify(output)}`);
  return output.report?.find((r) => r.label === "out")?.value as { ids: string[]; found: Finding[] };
}

/** A component of any category, as an add-on or an import stores one. */
const component = (ctx: ScriptContext, category: string, offsetMm = 0, extra: { readonly label?: string; readonly mark?: string } = {}): string => {
  const elementId = ctx.id("part");
  ctx.edit({
    type: "create_element", elementId, levelId: "L1", kind: "component", category, placement: { kind: "point", position: { x: 1829, y: 610 } },
    baseOffsetMm: offsetMm, size: { widthMm: 600, depthMm: 600 }, ...(extra.label ? { label: extra.label } : {}), ...(extra.mark ? { values: { mark: extra.mark } } : {}),
  });
  return elementId;
};

const bars = (ctx: ScriptContext, bottom: number, mark: string) =>
  building.rebarMat(ctx, { level: "L1", at: FRONT, xLength: ft(3), yLength: ft(3), xCount: 2, yCount: 2, spacing: inch(12), diameter: inch(0.625), bottomCenter: inch(bottom), clearGap: inch(0), lower: "x", mark });

describe("door clearance: what is under the floor at a door", () => {
  beforeAll(() => { installFirstPartyAddOns(); });

  it("leaves a footing and the bars in it alone", async () => {
    const { ids, found } = await findingsOn((ctx) => [
      building.footing(ctx, { level: "L1", at: FRONT, width: ft(4), depth: ft(4), thickness: inch(12), baseOffset: inch(-12), mark: "F-1" }),
      ...bars(ctx, -20, "F-1"),
    ]);
    expect(ids).toHaveLength(5);
    expect(found).toEqual([]);
  });

  it("leaves a pedestal that stops below the floor alone, and reports one that stands above it", async () => {
    const pedestal = (rise: number, mark: string) => (ctx: ScriptContext) =>
      [building.pedestal(ctx, { level: "L1", at: FRONT, width: inch(16), height: inch(rise), baseOffset: inch(-24), mark })];
    expect((await findingsOn(pedestal(20, "P-1"))).found).toEqual([]);
    const { ids, found } = await findingsOn(pedestal(36, "P-2"));
    expect(found).toEqual([expect.objectContaining({ rule: LANDING, severity: "error", elementIds: expect.arrayContaining(ids) })]);
    expect(found[0]!.message).toContain('"Pedestal P-2" is in its leaf swing and landing');
  });

  it("reports bars that stand above the floor, each by its category and mark", async () => {
    const { ids, found } = await findingsOn((ctx) => bars(ctx, 6, "DOWEL-7"));
    expect(new Set(found.flatMap((f) => f.elementIds.filter((id) => ids.includes(id))))).toEqual(new Set(ids));
    expect(found.every((f) => f.rule === LANDING)).toBe(true);
    expect(found.map((f) => /"([^"]+)"/.exec(f.message)?.[1]).sort()).toEqual(["Rebar DOWEL-7-x-1", "Rebar DOWEL-7-x-2", "Rebar DOWEL-7-y-1", "Rebar DOWEL-7-y-2"]);
  });

  it.each(["ceiling", "floor_finish", "curtain_panel", "mullion", "footing", "pile", "pedestal", "anchorage", "base_plate", "vapor_barrier", "stone", "paving"])(
    "says nothing about a %s with no height of its own", async (category) => {
      const { ids, found } = await findingsOn((ctx) => [component(ctx, category)]);
      expect(ids).toHaveLength(1);
      expect(found).toEqual([]);
    });
});

describe("door clearance: what stands on the floor at a door", () => {
  beforeAll(() => { installFirstPartyAddOns(); });

  it.each([["furniture", "Furniture"], ["casework", "Casework"]] as const)("reports %s on the landing, and names it", async (category, noun) => {
    const { ids, found } = await findingsOn((ctx) => [component(ctx, category)]);
    expect(found).toEqual([expect.objectContaining({ rule: LANDING, severity: "error", elementIds: expect.arrayContaining(ids) })]);
    expect(found[0]!.message).toContain(`"${noun}" is in its`);
  });

  it("names a piece by its label and mark, and keeps the mark whole when the label is long", async () => {
    const named = async (label: string, mark: string) => (await findingsOn((ctx) => [component(ctx, "furniture", 0, { label, mark })])).found.map((f) => /"([^"]+)"/.exec(f.message)?.[1]);
    expect(await named("Reception desk", "D-4")).toEqual(["Reception desk D-4"]);
    expect(await named("Reception desk with a very long description of its finish", "D-4")).toEqual([expect.stringMatching(/^Reception desk with .*… D-4$/)]);
  });

  it("reads a stated height: a cabinet hung above the head is clear, one below it is not", async () => {
    const hung = (base: number) => findingsOn((ctx) => [building.furniture(ctx, { level: "L1", at: BACK, width: inch(24), height: inch(30), baseOffset: inch(base), category: "casework" })]);
    expect((await hung(84)).found).toEqual([]);
    expect((await hung(50)).found).toEqual([expect.objectContaining({ rule: LANDING, severity: "error" })]);
  });

  it("leaves what stands on the floor below alone", async () => {
    const { found } = await findingsOn((ctx) => [building.furniture(ctx, { level: "L0", at: FRONT, width: inch(24), height: inch(84) })]);
    expect(found).toEqual([]);
  });
});
