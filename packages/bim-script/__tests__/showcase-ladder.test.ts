/** @jest-environment node */
// Showcase sheet G-462 says which ladder gets up on G-459's roof and how many trips it is. Here a script asks for real, and the game is played.
import { SHOWCASE_LADDER } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, simulateWalkGame, type ModelState } from "@permitzip/bim-kernel";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/ladder-and-trips";
import { defineScript, games, runScript, sliceModel, units } from "../src";

const freshShowcase = withShowcaseFixture();
const sliceOf = (model: ModelState) => sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
const { things, riseMm, view } = SHOWCASE_LADDER, [long, short, bag, motor, compressor] = things;

it("prints on G-462 what the kit says, and the game on it can be done", async () => {
  const model = freshShowcase();
  const script = defineScript({
    kind: "layout", parameters: {}, reads: { all: true },
    run(ctx) {
      ctx.report("lean", [long, short].map(({ id }) => { const { reaches, problems } = games.lean(ctx, { part: id, rise: units.mm(riseMm) }); return { reaches, says: problems.map((p) => p.says) }; }));
      const { trips, never } = games.trips(ctx, { things: [long, bag, motor, compressor].map(({ id, hands, kg }) => ({ part: id, hands, kg })) });
      ctx.report("trips", { trips: trips.map((t) => [...t]), never: never.map((n) => n.says) });
    },
  });
  const [lean, trips] = ((await runScript(script, { slice: sliceOf(model), values: {}, scriptHash: "sha256:g462" })).report ?? []).map((r) => r.value);
  expect(lean).toEqual([{ reaches: true, says: [] }, { reaches: false, says: [expect.stringMatching(/^Short ladder reaches 9'-8.* It has to reach 14'-11/)] }]);
  expect(trips).toEqual({ trips: [["Long ladder"], ["Tool bag", "Fan motor"]], never: ["Compressor weighs 100 lb. You can carry 50 lb."] });
  const table = JSON.stringify(model.elements["note-g462-answers"]) + JSON.stringify(model.elements["sheet-g462-ladder"]);
  for (const line of [...(lean as unknown as { says: string[] }[]).flatMap((l) => l.says), "Compressor weighs 100 lb. You can carry 50 lb."]) expect(table).toContain(JSON.stringify(line.replace(/\.$/, "")).slice(1, -1));

  const saved = Object.values(model.elements).find((el) => el.id === view);
  if (saved?.kind !== "view" || !saved.props?.walkGame) throw new Error(`no game on ${view}`);
  const played = simulateWalkGame(saved.props.walkGame, model.elements);
  expect(played).toMatchObject({ phase: "complete", missing: [] });
}, 120_000);

it("the example says which ladder reaches, and that a higher roof is too much for both", async () => {
  const empty: ModelState = { modelId: "yard", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const ask = async (roofFt: number) => Object.fromEntries(((await runScript(example, { slice: sliceOf(empty), values: { roofFt }, scriptHash: "sha256:trips" })).report ?? []).map((r) => [r.label, r.value]));
  const low = await ask(12);
  expect(low.Ladders).toMatchObject([{ reaches: true, problems: [] }, { reaches: false }]);
  expect(low.Trips).toEqual([["20 ft ladder"], ["Tool bag", "Fan motor"]]);
  expect(low["Not alone"]).toEqual(["Compressor weighs 100 lb. You can carry 50 lb."]);
  expect((await ask(18)).Ladders).toMatchObject([{ reaches: false }, { reaches: false }]);
});
