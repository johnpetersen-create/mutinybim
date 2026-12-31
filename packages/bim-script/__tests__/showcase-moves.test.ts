/** @jest-environment node */
// Showcase sheet G-451 shows four confirmed contacts. Here its own script asks for real, and each distance is worked by hand.
import { SHOWCASE_MOVES } from "@permitzip/bim-first-party/seed";
import { asElementId, elementsOfKind, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { checkTurnMove } from "@permitzip/bim-moves";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import inOrder from "../examples/check-moves-in-order";
import example from "../examples/check-showcase-moves";
import stand from "../examples/check-turn-supports";
import { checks, defineScript, type MoveSequenceSpec, runScript, searchReference, sliceModel, units } from "../src";

it.each(["slide a part", "does a part collide", "swing a door", "check paths", "will it fit", "move a part up a slope", "will a carrier clear the crossbar", "open a door then roll a cart through", "check moves in order"])(
  "finds the motion check for %s",
  (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("checks.move");
  },
);

const freshShowcase = withShowcaseFixture();
const { forklift, door, truck, trolley } = SHOWCASE_MOVES;

async function answers(model: ModelState, script = example) {
  const slice = sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
  const out = await runScript(script, { slice, scriptHash: "sha256:g451", values: {} });
  expect(out).toMatchObject({ kind: "edits", steps: 0 });
  return (out.report ?? []).map((r) => r.value) as unknown as Record<string, unknown>[];
}
const moved = (model: ModelState, id: string, by: { readonly x: number; readonly y: number }): ModelState => {
  const part = model.elements[asElementId(id)];
  if (part?.kind !== "part") throw new Error(`${id} should be a part`);
  return { ...model, elements: { ...model.elements, [id]: { ...part, position: { x: part.position.x + by.x, y: part.position.y + by.y } } } };
};

it("counts the pivot shoe on the floor until the slab is named as a support", () => {
  const model = freshShowcase();
  const move = { kind: "turn", partId: door.partId, localAxis: [0, 0, 1], fromDeg: 0, toDeg: door.travelDeg } as const;
  expect(checkTurnMove(model, move, []).contacts[0]).toMatchObject({ obstacleId: SHOWCASE_MOVES.floor, hiDeg: 0 });
  expect(checkTurnMove(model, { ...move, restsOn: [SHOWCASE_MOVES.floor] }, []).contacts[0]).toMatchObject({ obstacleId: door.meets });
}, 120_000);

it("turns on both supports until the upper shoe reaches the post", async () => {
  const [shortTurn, longTurn] = await answers(freshShowcase(), stand);
  // The upper shoe at 500 mm radius reaches (250, 433) at 60 degrees.
  for (const answer of [shortTurn, longTurn]) expect(answer?.supportsExcused).toEqual(["LOW-A", "HIGH-A"]);
  expect(shortTurn).toMatchObject({ state: "not-proven", meets: "Nothing found in the way." });
  expect(longTurn).toMatchObject({ state: "blocked", meets: "POST-A" });
  expect(longTurn?.touchingByDeg).toBeGreaterThan(40);
  expect(longTurn?.touchingByDeg).toBeLessThanOrEqual(60);
}, 120_000);

it("finds what each one meets, where the sheet and the arithmetic say", async () => {
  const [drive, swing, turn, route, parked] = await answers(freshShowcase());
  expect(route).toMatchObject({ id: "fl-swept-fire", grade: "reference", reason: "truck-path-is-a-drawn-study-line", unresolved: false });
  // Native saved-pose circle extrusions on G-441: the far assembly can
  // be excluded, but its outer bound can never witness contact.
  expect(parked).toMatchObject({ part: "PLAY-1", grade: "outer",
    reason: "saved-modeled-convex-extrusion-envelope", unresolved: false, contacts: 0 });
  // No link inventory was supplied. All three contacts are real, but an
  // unread obstacle could be in the way from the very start.
  expect(swing?.clearToDeg).toBe(0);
  expect(turn?.clearToMm).toBe(0);
  expect(drive).toMatchObject({ state: "blocked", meets: "RAIL-A", clearToMm: 0, firstContactMm: null });
  expect(swing?.firstContactDeg).toBeNull();
  expect(turn?.firstContact).toBeNull();
  for (const answer of [drive, swing, turn]) expect(answer?.unresolvedCount).toBeGreaterThan(0);
  // The carriage's face is 930 ahead of the truck's middle, and the rail's is 6,930.
  expect(drive?.afterMm).toBeCloseTo(6930 - 930, 3);
  expect(forklift.stopsMm).toBe(6000);

  // The leaf's face passes through its hinge, and the column's near corner is 500 along and 600 out from it.
  const corner = Math.atan2(600, 500) * 180 / Math.PI;
  expect(swing).toMatchObject({ state: "blocked", meets: "COLUMN-A" });
  expect(swing?.contactFromDeg).toBeLessThanOrEqual(corner);
  expect(swing?.touchingByDeg).toBeGreaterThanOrEqual(corner);
  expect(door.stopsDeg).toBeCloseTo(corner, 3);

  // After 1,500 straight, the tail corner (2,100 behind, 570 right) turns about a centre 1,800 to the left. The pallets are 1,000 to the right.
  const meets = 1500 + 1800 * (Math.atan(2100 / 2370) - Math.acos(2800 / Math.hypot(2100, 2370)));
  expect(turn).toMatchObject({ state: "blocked", meets: "PALLET-A1", with: "counterweight" });
  expect(turn?.contactFromMm).toBeLessThanOrEqual(meets);
  expect(turn?.touchingByMm).toBeGreaterThanOrEqual(meets);
  expect(truck.stopsMm).toBeCloseTo(meets, 3);
}, 120_000);

it("answers for where things are now, and never says clear in a model it can't read all of", async () => {
  const model = [[forklift.meets, { x: -1000, y: 0 }], [door.meets, { x: 5000, y: 0 }], [truck.meets, { x: 0, y: -100 }]] as const;
  const [drive, swing, turn] = await answers(model.reduce((m, [id, by]) => moved(m, id, by), freshShowcase()));
  expect(drive).toMatchObject({ state: "blocked", meets: "RAIL-A" });
  expect(drive?.afterMm).toBeCloseTo(5000, 3);
  expect(swing).toMatchObject({ state: "not-proven", meets: "Nothing found in the way." });
  // The tail swings on until it reaches 1,100 to the right.
  const later = 1500 + 1800 * (Math.atan(2100 / 2370) - Math.acos(2900 / Math.hypot(2100, 2370)));
  expect(turn).toMatchObject({ state: "blocked", meets: "PALLET-A1", with: "counterweight" });
  expect(turn?.contactFromMm).toBeLessThanOrEqual(later);
  expect(turn?.touchingByMm).toBeGreaterThanOrEqual(later);
}, 120_000);

it("rolls the trolley through the opened door, and meets the shut one", async () => {
  const run = async (model: ModelState) => {
    const slice = sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
    return ((await runScript(inOrder, { slice, scriptHash: "sha256:g451-order", values: {} })).report ?? []).map((r) => r.value);
  };
  const [good, wrong] = await run(freshShowcase());
  // Nothing is in the way, but the Showcase can't all be read, so this never says clear.
  const free = { state: "not-proven", meets: null };
  expect(good).toMatchObject({ state: "not-proven", blockedAt: null, firstNotClear: 0, steps: [free, free, free] });
  // Its front is at -800 and the leaf's face at -40.
  expect(wrong).toMatchObject({ state: "blocked", blockedAt: 0, steps: [{ meets: "DOOR-A", afterMm: trolley.stopsMm }, null] });
  expect(trolley.stopsMm).toBe(800 - 40);
  // Wider to the left by half its width: now the open leaf is in its way.
  expect((await run(moved(freshShowcase(), trolley.partId, { x: -110, y: 0 })))[0]).toMatchObject({ state: "blocked", blockedAt: 1, steps: [free, { state: "blocked", meets: "DOOR-A" }, null] });
}, 120_000);

it("refuses a sequence it could misread", async () => {
  const model = freshShowcase(), slice = sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
  const ask = (spec: unknown) => runScript(defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
    ctx.report("order", { state: (await checks.move(ctx, spec as MoveSequenceSpec)).state });
  } }), { slice, scriptHash: "sha256:order", values: {} });
  const deg = units.of("angle", 10, "deg"), step = { kind: "turn", partId: door.partId, localAxis: [0, 0, 1], by: deg };
  const refused: readonly (readonly [unknown, RegExp])[] = [
    [{ kind: "sequence", steps: [] }, /1 to 32 steps/], [{ kind: "sequence" }, /1 to 32 steps/],
    [{ kind: "sequence", steps: [{ ...step, by: units.mm(10) }] }, /`by` as an angle/],
    [{ kind: "sequence", steps: [{ ...step, by: undefined }] }, /plain data/],
    [{ kind: "sequence", steps: [{ ...step, from: deg }] }, /from/],
    [{ kind: "sequence", steps: [{ ...step, kind: "vehicle" }] }, /Unknown checks.move sequence step kind/],
    [{ kind: "sequence", steps: [step], order: 1 }, /order/],
  ];
  for (const [spec, words] of refused) await expect(ask(spec)).rejects.toThrow(words);
}, 120_000);

it("draws each one touching what stopped it, and the truck inside the boxes the script checks", () => {
  const { elements } = freshShowcase();
  const [stopped, start] = ["-stopped", ""].map((tag) => elements[asElementId(truck.partId + tag)] as PartInstance);
  const type = elementsOfKind(elements, "part_type").find((t) => t.id === start?.typeId);
  if (!stopped || !type) throw new Error("G-451 needs its truck");
  // The tail corner of the parked copy, in the second row, 20 m up the page.
  const a = stopped.rotationDeg * Math.PI / 180, pallet = elements[asElementId(`${truck.meets}-stopped`)] as PartInstance;
  expect(stopped.position.y + 570 * Math.sin(a) - 2100 * Math.cos(a)).toBeCloseTo(pallet.position.y + 500, 2);
  const boxes = [[-300, 300, 450, 1520, 10, 50], [-500, 500, 230, 450, 100, 2100], [-560, 560, -1900, 230, 10, 960], [-570, 570, -2100, -1450, 200, 1050], [-540, 540, -1520, 180, 960, 2150]] as const;
  for (const solid of type.definition.geometry) {
    if (solid.kind !== "box") throw new Error("the truck is drawn in boxes");
    const spans = [0, 1, 2].map((k) => [Number(solid.center[k]) - Number(solid.size[k]) / 2, Number(solid.center[k]) + Number(solid.size[k]) / 2] as const);
    expect(boxes.some((box) => spans.every(([lo, hi], k) => lo >= (box[2 * k] ?? 0) && hi <= (box[2 * k + 1] ?? 0)))).toBe(true);
  }
});
