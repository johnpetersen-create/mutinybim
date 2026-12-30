/** @jest-environment node */
// `building.lookInside` on Showcase G-461's walls and in its own example, whose framing is the wood framing add-on's: what the sheet says is what a script reads.
import { SHOWCASE_INSIDE } from "@permitzip/bim-first-party/seed";
import { WALK_INSIDE_KEY, elementValues, insideWords, lookInside, playCopy } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { KIT_ENTRIES } from "../src/reference-entries";
import example from "../examples/see-inside";
import { building, defineScript, runScript, searchReference, sliceModel, units, type LookInsideResult, type LookInsideSpec } from "../src";

const freshShowcase = withShowcaseFixture();
const { ceiling, duct, origin, studX, walls, windowZ } = SHOWCASE_INSIDE;
const { mm } = units;

async function look(spec: LookInsideSpec, reads: { all: true } | { kinds: string[] } = { all: true }): Promise<LookInsideResult> {
  let got: LookInsideResult | undefined;
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) {
    got = building.lookInside(ctx, spec);
    ctx.report("done", { looked: true });
  } });
  await runScript(script, { slice: sliceModel(freshShowcase(), reads, [], Object.values(PROTOCOL_FEATURES), {}, {}), scriptHash: "sha256:look", values: {} });
  if (!got) throw new Error("it didn't look");
  return got;
}
const here = { along: mm(studX), height: mm(windowZ) };
const LAYERS = [{ name: expect.stringMatching(/gypsum/i), size: '5/8"' }, { name: expect.stringMatching(/batt/i), size: '5 1/2"' }, { name: expect.stringMatching(/gypsum/i), size: '5/8"' }];

it("names the actual walk control in both the lookup and its runnable example", () => {
  const entry = KIT_ENTRIES.find((e) => e.name === "building.lookInside");
  const instruction = `holding ${WALK_INSIDE_KEY.label} in a walk`;
  expect(entry?.summary).toContain(instruction);
  expect(entry?.example).toContain(instruction);
});

it.each(["what is inside this wall here", "is there a stud here", "see inside"])("is found for %s", (query) => {
  expect(searchReference(query, 4).map((hit) => hit.name)).toEqual(expect.arrayContaining([expect.stringMatching(/lookInside|see-inside/)]));
});

it("names the modeled stud under the middle, and counts the pipe and the conduit beside it", async () => {
  const { window, words, crossed } = await look({ wall: walls[0], ...here, face: "right" });
  expect(words).toMatchObject({ name: expect.stringMatching(/framing/i), size: '1 1/2" x 5 1/2"', within: expect.stringContaining("W-1"), behind: null, layers: LAYERS, notes: [] });
  expect(window?.radiusMm).toBe(600);
  expect(window?.members).toEqual([SHOWCASE_INSIDE.framing]);
  expect(window?.inside.slice().sort()).toEqual(["g461-conduit-s1", SHOWCASE_INSIDE.framing, "g461-pipe-s1"].sort());
  expect(crossed.map((one) => one.elementId)).toEqual([walls[0], SHOWCASE_INSIDE.framing]);
});

it("says no framing is modeled in the wall that has none, and that the last wall's layers aren't in the model", async () => {
  const bare = await look({ wall: walls[1], ...here });
  expect(bare.window).toMatchObject({ inside: [], members: [], under: null });
  expect(bare.words).toMatchObject({ layers: LAYERS, notes: ["No framing modeled here"] });
  const plain = await look({ wall: walls[2], ...here });
  expect(plain.words).toMatchObject({ layers: [], notes: ["This wall's layers aren't in the model", "No framing modeled here"] });
});

it("looks at a wall upstairs at its own floor, not at what is under it", async () => {
  const model = freshShowcase();
  const up = elementValues(model.elements).find((el) => el.kind === "wall" && el.partition?.level === "Level 2" && Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) > 2000);
  if (up?.kind !== "wall") throw new Error("the Showcase should have a wall on Level 2");
  const { window, crossed } = await look({ wall: up.id, along: mm(1000), height: mm(1500) });
  expect(window?.at.z).toBeGreaterThan(3000);
  expect(crossed.map((one) => one.elementId)).toContain(up.id);
});

it("opens the ceiling onto the duct over it", async () => {
  const from = { x: mm(origin.x + studX), y: mm(origin.y + duct.y), z: mm(1500) };
  const { window, words } = await look({ from, toward: { ...from, z: mm(duct.z) } });
  expect(window).toMatchObject({ opened: [{ elementId: ceiling }], through: true });
  expect(words).toMatchObject({ name: expect.stringMatching(/duct/i), within: null, behind: expect.stringMatching(/ceiling/i) });
  expect(words?.size).toMatch(/20.*10/);
});

it("asks for the whole model, since it says what isn't there", async () => {
  await expect(look({ wall: walls[1], ...here }, { kinds: ["wall"] })).rejects.toThrow(/reads: \{ all: true \}/);
});

it("gives a guest the same window without a name their copy doesn't hold", () => {
  const model = freshShowcase();
  const { model: copy } = playCopy(model, SHOWCASE_INSIDE.view);
  const line = { from: { x: origin.x + studX, y: origin.y + 2500, z: windowZ }, direction: { x: 0, y: 1, z: 0 } };
  const [whole, guest] = [model, copy].map((from) => lookInside(from, line));
  if (!whole || !guest) throw new Error("no window");
  expect([guest.steps.map((s) => [s.fromMm, s.toMm, s.hollow]), guest.inside, guest.members]).toEqual([whole.steps.map((s) => [s.fromMm, s.toMm, s.hollow]), whole.inside, whole.members]);
  expect(JSON.stringify(insideWords(guest, "imperial"))).not.toMatch(/g461|G-461|2x6 studs/);
});

it("runs its example: the same layers, one wall with a stud and one that says it has none modeled", async () => {
  const out = await runScript(example, { slice: sliceModel(freshShowcase(), { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {}), scriptHash: "sha256:see-inside", values: {} });
  const [framed, bare] = (out.report ?? []).map((row) => row.value) as unknown as Record<string, unknown>[];
  expect(framed).toMatchObject({ underTheMiddle: expect.stringMatching(/framing/i), framingModeled: true, inTheWindow: 2, notes: [] });
  expect(bare).toMatchObject({ framingModeled: false, inTheWindow: 0, notes: ["No framing modeled here"] });
  expect(bare?.layers).toEqual(framed?.layers);
  expect(out.report?.[2]?.value).toEqual(mm(1828.8));
});

it("measures a 3D span in mixed units and rejects non-lengths", () => {
  const start = { x: mm(-100), y: mm(50), z: mm(0) };
  const end = { x: mm(200), y: mm(450), z: units.m(1.2) };
  const expected = { length: mm(1300), horizontal: mm(500), height: mm(1200) };
  expect(building.measureDistance(start, end)).toEqual(expected);
  expect(building.measureDistance(end, start)).toEqual(expected);
  expect(() => building.measureDistance(start, { ...end, z: units.of("angle", 45, "deg") })).toThrow(/length/);
});
