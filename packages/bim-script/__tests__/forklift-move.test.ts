/** @jest-environment node */
// The forklift example's own truck, driven down the aisle of its own warehouse by checks.move in a script.
import { checks, defineScript, equipment, KIT_ENTRIES, parts, runScript, searchReference, sliceModel, units } from "../src";
import type { MoveAnswer } from "@permitzip/bim-moves";
import type { ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import forklift from "../examples/drivable-forklift";
import { modelMadeBy, must } from "./support/record-part";

const { mm } = units;
let warehouse: ModelState | undefined;
beforeAll(async () => { warehouse = await modelMadeBy(forklift); }, 120_000);

/** Drive FL-1 20 m ahead (its forks lead, along the plan's x), with a rail across the aisle at `railX` if given. */
async function drive({ railX, attested = true, floor = true }: { railX?: number; attested?: boolean; floor?: boolean } = {}): Promise<{ answer: MoveAnswer; slabId: string; railId: string | null }> {
  const model = must(warehouse, "warehouse");
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
    const truck = must(ctx.model.ofKind("part").find(p => p.mark === "FL-1"), "FL-1"), slab = must(ctx.model.ofKind("slab")[0], "slab");
    let railId: string | null = null;
    if (railX !== undefined) {
      const rail = parts.part("Rail", { type: "Low", category: "generic" });
      rail.box({ length: mm(100), width: mm(3000), height: mm(150) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: "test.rail", definition: rail.build() }] });
      railId = equipment.place(ctx, { level: truck.levelId, type: "test.rail", mark: "RAIL", at: { x: mm(railX), y: mm(3000) } }).id;
    }
    const answer = await checks.move(ctx, { partId: truck.id, kind: "slide", localAxis: [0, 1, 0], from: mm(0), to: mm(20_000), ...(floor ? { restsOn: [slab.id] } : {}) });
    ctx.report("drive", { answer, slabId: slab.id, railId });
  } });
  const out = await runScript(script, { slice: sliceModel(model, { all: true }, [], SERVER_FEATURES, {}, attested ? { moveLinkInventoryComplete: true } : {}), scriptHash: "sha256:drive", values: {} });
  return out.report?.[0]?.value as unknown as Awaited<ReturnType<typeof drive>>;
}

it("drives the whole aisle on its own floor", async () => {
  const { answer, slabId } = await drive();
  expect(answer).toMatchObject({ state: "clear", contacts: [], unresolved: [], clearBeforeMm: 20_000, prefix: { includesLimit: true } });
  expect(answer.coverage.find(c => c.id === slabId)?.reason).toMatch(/; stood-on-and-excused$/);
  // The floor is only excused when it is named, and a host that can't list its linked models proves nothing clear.
  expect((await drive({ floor: false })).answer).toMatchObject({ state: "not-proven", clearBeforeMm: 0, unresolved: [slabId] });
  expect((await drive({ attested: false })).answer).toMatchObject({ state: "not-proven", unresolved: ["$linked-inventory"] });
});

it("stops at a rail across the aisle, named and measured", async () => {
  // The truck stands at x 3000 and its fork tips are 2000 ahead. The rail's near face is at 14 950.
  const { answer, railId } = await drive({ railX: 15_000 });
  expect(answer).toMatchObject({ state: "blocked", contacts: [{ obstacleId: railId }], prefix: { limits: [{ kind: "witness", obstacleId: railId }] } });
  expect(answer.firstContactMm).toBeCloseTo(9950, 6);
  expect(answer.clearBeforeMm).toBeCloseTo(9950, 6);
});

it("a search for a forklift's drive finds the check", () => {
  expect(JSON.stringify(searchReference("forklift drive aisle"))).toContain("checks.move");
});

it.each([
  ["wheels don't roll", /don't roll as the part moves/],
  ["a load doesn't travel with the truck", /a load on a forklift's forks counts as contact from the start/],
  ["an unnamed floor reads not-proven under wheels", /not-proven under round wheels/],
  ["a parked part is read only when every solid is a rectangle", /unless every solid in it is a straight extrusion of a rectangle/],
])("its reference says that %s", (_, said) => {
  expect(must(KIT_ENTRIES.find(e => e.name === "checks.move"), "checks.move").summary).toMatch(said);
});
