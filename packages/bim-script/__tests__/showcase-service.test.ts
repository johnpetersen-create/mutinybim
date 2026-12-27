/** @jest-environment node */
// Showcase sheet G-459 prints what the check says of two units behind one screen. Here a script asks for real.
import { SHOWCASE_SERVICE } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/room-to-open";
import { checks, defineScript, runScript, searchReference, sliceModel, units, type ModelSlice, type UseCheckSpec } from "../src";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";

const freshShowcase = withShowcaseFixture();
const known = { moveLinkInventoryComplete: true } as const;
const whole = (model: ModelState, options: object = known): ModelSlice => sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, options);
type Row = { state: string; says: string; needsMm: number; hasMm: number | null; inTheWay: string[]; notChecked: object[] };

async function ask(slice: ModelSlice, asks: readonly UseCheckSpec[]) {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) { ctx.report("answers", [...await checks.uses(ctx, asks)]); } });
  return (await runScript(script, { slice, values: {}, scriptHash: "sha256:uses" })).report?.[0]?.value as unknown as Record<string, unknown>[];
}

it("prints on G-459 what the check says", async () => {
  const { says, screen, units: placed } = SHOWCASE_SERVICE, model = freshShowcase(), asks = placed.flatMap((unit) => [{ part: unit.id, use: "panel" }, { part: unit.id, use: "filters" }]);
  const answers = await ask(whole(model), asks);
  const block = model.elements["note-g459-answers"];
  if (block?.kind !== "drawing_item" || !block.block) throw new Error("Missing G-459 results");
  const rows = block.block.template.split("\n");
  expect(rows[0]).toBe("Unit | Roof alone | Full Showcase | Roof measurement");
  expect(answers.slice(2).map((a) => a.says)).toEqual([says.panel[1], says.filters[1]]);
  for (const answer of answers.slice(2)) expect(answer).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: screen, sure: true }] });
  // Nothing in the Showcase is in the way of the other one. But the Showcase names models that aren't attached here, so that isn't a proof.
  for (const answer of answers.slice(0, 2)) expect(answer).toMatchObject({ state: "not-proven", inTheWay: [], notChecked: [{ id: "$linked-inventory" }] });
  // A door in a wall says plainly that this can't tell.
  const door = Object.values(model.elements).find((el) => el.kind === "opening" && el.openingType === "door");
  const [leaf] = await ask(whole(model), [{ part: door?.id ?? "" }]);
  expect(leaf).toMatchObject({ state: "not-proven", inTheWay: [], says: expect.stringMatching(/^Not checked: .* moves it, and only that add-on knows how\.$/) });
  // The roof as a model of its own names none.
  const own = Object.fromEntries(Object.entries(model.elements).filter(([id, el]) => id.startsWith("showcase-service-") || el.kind === "level"));
  const alone = await ask(whole({ ...model, elements: own }), asks);
  expect(alone.map((a) => a.says)).toEqual([says.panel[0], says.filters[0], says.panel[1], says.filters[1]]);
  expect(alone.map((a) => a.state)).toEqual(["clear", "clear", "blocked", "blocked"]);
  const label = (state: unknown) => state === "clear" ? "Opens" : state === "blocked" ? "Blocked" : "Not proven";
  expect(rows.slice(1)).toEqual(alone.map((answer, i) =>
    [placed[Math.floor(i / 2)]?.mark, label(answer.state), label(answers[i]?.state), answer.says].join(" | ")));
}, 120_000);

const empty: ModelState = { modelId: "roof", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = async (options: object) => (await runScript(example, { slice: whole(empty, options), scriptHash: "sha256:room", values: {} })).report ?? [];

it("the example finds one unit that opens and one that can't", async () => {
  const report = await run(known), rows = Object.fromEntries(report.map((r) => [r.label, r.value as unknown as Row]));
  expect(rows["RTU-1 panel"]).toMatchObject({ state: "clear", says: "The access panel needs 30 in. to open. There is room.", needsMm: 762, hasMm: null, inTheWay: [], notChecked: [] });
  expect(rows["RTU-1 filters"]).toMatchObject({ state: "clear", needsMm: 559 });
  expect(rows["RTU-2 panel"]).toMatchObject({ state: "blocked", says: "The access panel needs 30 in. to open. There is 14 in. to the screen.", needsMm: 762, hasMm: 356, inTheWay: [expect.any(String)] });
  expect(rows["RTU-2 filters"]).toMatchObject({ state: "blocked", hasMm: 356 });
  // Someone square in front can reach it, and has to step back as it comes round.
  expect(rows["Standing at RTU-1"]).toMatchObject({ reaches: true, standsIn: [], opensOntoThemAt: expect.closeTo(0.5, 0) });
});

it("says so when other models might be attached, and never calls that room", async () => {
  const report = await run({}), first = report[0]?.value as unknown as Row;
  expect(first).toMatchObject({ state: "not-proven", inTheWay: [], says: "Not checked: The access panel needs 30 in. to open. Nothing read here is in the way, but whether other models are attached isn't known here." });
});

it("stops a script that asks for something it can't mean", async () => {
  const slice = whole(empty);
  for (const [wrong, message] of [
    [{ part: "" }, /placed part/], [{ part: "x", us: "panel" }, /us/], [{ part: "x", use: "panel", clearance: "front" }, /not both/], [{ part: "x", person: { at: { x: units.mm(1) } } }, /finite length/],
  ] as const) await expect(ask(slice, [wrong as unknown as UseCheckSpec])).rejects.toThrow(message);
  await expect(ask(slice, "x" as unknown as UseCheckSpec[])).rejects.toThrow(/takes a list/);
});

it.each(["can the panel open", "service clearance to open a door", "room to pull the filter"])("a search for %s finds it", (query) => {
  expect(JSON.stringify(searchReference(query))).toContain("checks.uses");
});
