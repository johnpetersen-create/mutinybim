/** @jest-environment node */
// Showcase sheet G-452 states where a forklift and a dumper stop. Here its own script asks for real, and each distance is worked by hand.
import { SHOWCASE_YARD } from "@permitzip/bim-first-party/seed";
import { asElementId, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/yard-race";
import { checks, defineScript, runScript, sliceModel, units } from "../src";

const freshShowcase = withShowcaseFixture();
const { beam, dumper, dumperMm, floor, forklift, liftLimitMm, ways } = SHOWCASE_YARD;
/** Both machines start 3,000 south of the yard's own zero. */
const START = 3000;

const sliceOf = (model: ModelState) => sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
/** The model with one machine changed: where it stands, in the yard, or how far it is raised. */
function changed(model: ModelState, id: string, change: { readonly at?: readonly [number, number]; readonly values?: PartInstance["values"] }): ModelState {
  const part = model.elements[asElementId(id)];
  if (part?.kind !== "part") throw new Error(`${id} should be a part`);
  const [x, y] = change.at ?? [part.position.x - SHOWCASE_YARD.origin.x, part.position.y - SHOWCASE_YARD.origin.y];
  return { ...model, elements: { ...model.elements, [id]: { ...part, position: { x: SHOWCASE_YARD.origin.x + x, y: SHOWCASE_YARD.origin.y + y }, values: { ...part.values, ...change.values } } } };
}
/** What Moves says of one machine driving straight ahead. */
async function ahead(model: ModelState, partId: string, travelMm: number) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      const { state, contacts } = await checks.move(ctx, { kind: "slide", partId, localAxis: [0, 1, 0], from: units.mm(0), to: units.mm(travelMm), restsOn: [floor] });
      ctx.report("ahead", { state, hits: contacts.map((c) => c.obstacleId), firstMm: contacts[0]?.enterMm ?? null });
    },
  });
  const out = await runScript(script, { slice: sliceOf(model), scriptHash: "sha256:g452", values: {} });
  return out.report?.[0]?.value as unknown as { readonly state: string; readonly hits: readonly string[]; readonly firstMm: number | null };
}

it("finds what each one meets, where the sheet and the arithmetic say, and plays the race", async () => {
  const out = await runScript(example, { slice: sliceOf(freshShowcase()), scriptHash: "sha256:g452", values: {} });
  expect(out).toMatchObject({ kind: "edits", steps: 0 });
  const [lift, skip, race] = (out.report ?? []).map((r) => r.value) as unknown as Record<string, unknown>[];

  // Raised 1,000, the inner rails top out at 2,110 + 500 = 2,610, over the beam's 2,300. Their face is 845 ahead.
  expect(2110 + forklift.liftMm / 2).toBeGreaterThan(beam.under);
  expect(lift).toMatchObject({ state: "blocked", meets: "LOWBEAM-1" });
  expect(lift?.afterMm).toBeCloseTo(14_000 + START - 845, 3);
  expect(forklift.stopsMm).toBe(16_155);

  // The skip's face is 1,650 ahead and the barriers' is at 8,000.
  expect(skip).toMatchObject({ state: "blocked", meets: "BARRIER-2" });
  expect(skip?.afterMm).toBeCloseTo(8000 + START - 1650, 3);
  expect(dumper.stopsMm).toBe(9350);

  // An obstacle we can prove is not necessarily the first possible obstacle.
  for (const answer of [lift, skip]) {
    expect(answer?.unresolvedCount).toBeGreaterThan(0);
    expect(answer?.firstContactMm).toBeNull();
    expect(answer?.clearToMm).toBe(0);
  }

  // On foot at 1.4 m/s: 64,800 mm to the start of a lap's last side and along it, then two whole laps, less half the last gate.
  const runMm = 7000 + 2000 + 20_000 + 22_800 + 20_000 + 15_800 + 2 * ways.short.lapMm - 500;
  expect(race).toMatchObject({ phase: "complete", laps: 3 });
  expect(Math.abs(Number(race?.seconds) - runMm / 1400)).toBeLessThan(1);
}, 180_000);

it("lets the forklift under with its forks down, and says not-proven rather than clear", async () => {
  // The rails rise half as far as the forks: 2,110 + 380 / 2 = 2,300, the underside itself.
  expect(liftLimitMm).toBe(380);
  const at = (lift: number) => ahead(changed(freshShowcase(), forklift.partId, { values: { lift } }), forklift.partId, forklift.travelMm);
  for (const lift of [0, 370]) expect(await at(lift)).toMatchObject({ state: "not-proven", hits: [] });
  expect(await at(390)).toMatchObject({ state: "blocked", hits: [forklift.meets] });
}, 180_000);

it("never lets a dumper under: its roll bar is higher than the beam", async () => {
  expect(dumperMm.top).toBeGreaterThan(beam.under);
  const found = await ahead(changed(freshShowcase(), dumper.partId, { at: [beam.x, -START] }), dumper.partId, 20_000);
  expect(found).toMatchObject({ state: "blocked", hits: [SHOWCASE_YARD.forklift.meets] });
  // The roll bar's front is 700 behind the dumper's middle.
  expect(found.firstMm).toBeCloseTo(beam.y + START + 700, 3);
}, 180_000);
