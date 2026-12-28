/**
 * @jest-environment node
 *
 * checks.constructability (#2279): the constructability rule set on the
 * working model, counted by category and level. It reads the whole model or
 * refuses; empty and omitted inputs differ; a question can be raised on a
 * finding in the same script.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, checks, defineScript, documents, runScript, sliceModel, units, type ConstructabilityReview, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { ft } = units;
const inch = units.in;

function model() {
  const m = twoLevels("kit-constructability");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 10 * 304.8 });
  // Something a levels-only read leaves out, so that read is partial.
  m.ok({ type: "create_element", kind: "slab", levelId: "L1", elementId: "pad", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x: -90000, y: -90000 }, { x: -88000, y: -90000 }, { x: -88000, y: -88000 }, { x: -90000, y: -88000 }] } });
  return m;
}

async function run(body: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }) {
  const script = defineScript({ kind: "layout", reads: reads as never, parameters: {}, run: body });
  const slice = sliceModel(model().head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:constructability" });
}

const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
/** A partition 10 ft tall under an 8 in. slab at 10 ft: its top is short of the slab. */
function shortPartition(ctx: ScriptContext) {
  building.floor(ctx, { level: "L2", points: [at(-2, -6), at(22, -6), at(22, 6), at(-2, 6)], thickness: inch(8), mark: "S-2" });
  return building.wall(ctx, { level: "L1", from: at(0, 0), to: at(20, 0), thickness: inch(5), height: ft(9) });
}

it("counts the script's own short partition and raises a question on it", async () => {
  let review: ConstructabilityReview | undefined;
  const out = await run((ctx) => {
    shortPartition(ctx);
    review = checks.constructability(ctx, { levels: ["Level 1"] });
    const first = review.findings[0];
    if (first) documents.addQuestion(ctx, { text: first.message, askOf: "Architect", elementIds: [...first.elementIds] });
  });
  expect(out.kind).toBe("edits");
  expect(review!.byCategory["gap at structure"]).toBe(1);
  expect(review!.findings[0]).toMatchObject({ rule: "wall-top-structure-gap", category: "gap at structure", level: "Level 1" });
  expect(review!.outside).toBe(0);
  expect(review!.rules.map((r) => r.rule)).toEqual(expect.arrayContaining(["architecture.door_clearance", "open-run-end"]));
});

it("refuses a script that does not read the whole model", async () => {
  await expect(run((ctx) => { checks.constructability(ctx); }, { levels: true })).rejects.toThrow(/checks.constructability needs a complete working model/);
});

it("tells an empty list from an omitted one, and refuses unknown levels, categories and options", async () => {
  await expect(run((ctx) => { checks.constructability(ctx, { levels: [] }); })).rejects.toThrow(/checks.constructability: levels is empty/);
  await expect(run((ctx) => { checks.constructability(ctx, { categories: [] }); })).rejects.toThrow(/categories is empty/);
  await expect(run((ctx) => { checks.constructability(ctx, { levels: ["Level 7"] }); })).rejects.toThrow(/No level is named "Level 7". Levels: Level 1, Level 2/);
  await expect(run((ctx) => { checks.constructability(ctx, { categories: ["missing framing" as never] }); })).rejects.toThrow(/is not a category/);
  await expect(run((ctx) => { checks.constructability(ctx, { level: "L1" } as never); })).rejects.toThrow(/level/);
  await expect(run((ctx) => { checks.constructability(ctx, { maxFindings: 1001 }); })).rejects.toThrow(/0 to 1000/);
  // Omitted: every level and category.
  let all: ConstructabilityReview | undefined;
  await run((ctx) => { shortPartition(ctx); all = checks.constructability(ctx); });
  expect(all!.outside).toBeUndefined();
  expect(all!.total).toBe(1);
});
