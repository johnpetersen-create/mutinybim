/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A part with a hole, a slope or a bend is measured as its real shape, the
 * same in a script's preview and in the check of the saved model, whether or
 * not the solid engine is loaded. Before, the saved model was measured on
 * boxes round each feature: a pipe through its hole was a hard clash.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, planCommit, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { evaluateClashes, mergeProposalChecksAsync, parts, units, type PartBuilder } from "../src";

const I = units.in;
let mesh: MeshCache;
beforeAll(async () => {
  installFirstPartyAddOns();
  mesh = new MeshCache(await nodeManifoldEngine());
});
afterEach(() => setPartMeshProvider(null));

type Placed = readonly [id: string, type: PartTypeDefinition, xIn: number, yIn: number, zIn: number];

function modelOf(placed: readonly Placed[]): ModelState {
  let model: ModelState = { modelId: "cut-parts", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const types = [...new Set(placed.map(([, type]) => type))];
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...placed.map(([partId, type, x, y, z], i): Command => ({
      type: "place_part", partId, typeId: `type-${types.indexOf(type)}`, levelId: "L1", position: { x: x * 25.4, y: y * 25.4 }, offsetMm: z * 25.4, mark: partId,
      ...(placed.findIndex(([, t]) => t === type) === i ? { partType: type } : {}),
    })),
  ];
  for (const [i, command] of commands.entries()) {
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `cut-parts-${i}-key`, baseRevision: model.revision, actor: { id: "agent:test", name: "Agent", kind: "agent" }, command }));
    if (!done.ok) throw new Error(done.error.message);
    model = done.model;
  }
  return model;
}

/** The clashing pairs, asked of the preview and of the saved model, without and with the solid engine: all four must agree. */
async function clashingPairs(placed: readonly Placed[]): Promise<string[]> {
  const model = modelOf(placed);
  const ids = placed.map(([id]) => id);
  const answers: string[][] = [];
  for (const provider of [null, mesh]) {
    setPartMeshProvider(provider);
    const saved = (await mergeProposalChecksAsync(model, ids)).top.filter((f) => f.check === "clash" && f.severity === "error");
    const preview = evaluateClashes(model, { types: ["hard"], scope: "touched" }, ids);
    for (const f of [...saved, ...preview]) expect(f.message).not.toMatch(/Approximate|outline box/);
    answers.push(saved.map((f) => f.elementIds.join(" + ")).sort(), preview.map((f) => f.elementIds.join(" + ")).sort());
  }
  for (const answer of answers) expect(answer).toEqual(answers[0]);
  return answers[0]!;
}

const part = (name: string): PartBuilder => parts.part(name, { type: "Test", category: "generic" });
const block = (l: number, w: number, h: number) => part(`Block ${l} x ${w}`).box({ length: I(l), width: I(w), height: I(h) }).build();
const pipe = (d: number) => part(`Pipe ${d}`).extrude(parts.circle(I(d)), { from: I(0), to: I(40) }).build();
/** 240 in. along y, rising 1 in 12. */
const slope = (halfWidth: number, thick: number) => {
  const end = (y: number) => ({ on: "side" as const, at: I(y), profile: parts.polygon([[I(-halfWidth), I(y / 12)], [I(halfWidth), I(y / 12)], [I(halfWidth), I(y / 12 + thick)], [I(-halfWidth), I(y / 12 + thick)]]) });
  return part("Sloped panel").loft([end(0), end(240)]);
};

it("reports only the curb that meets a sloped panel, not one in its hole or a beam under the slope", async () => {
  const panel = slope(36, 0.25).cut(parts.rect(I(40), I(40), { center: [I(0), I(120)] }), { on: "plan", from: I(-10), to: I(40) }).build();
  const beam = block(72, 4, 4);
  expect(await clashingPairs([
    ["panel-ok", panel, 0, 0, 100], ["curb-ok", block(30, 30, 24), 0, 120, 98], ["beam-under", beam, 0, 220, 105],
    ["panel-hit", panel, 200, 0, 100], ["curb-hit", block(50, 30, 24), 200, 120, 98],
  ])).toEqual(["curb-hit + panel-hit"]);
});

it("reports what goes through a leg of an L, not what stands in its open corner", async () => {
  const tube = part("L tube").sweep(parts.circle(I(12)), { on: "plan", start: [I(0), I(0)], heading: "right", segments: [{ straight: I(228) }, { bend: { radius: I(12), angle: 90, turn: "left" } }, { straight: I(228) }] }).build();
  expect(await clashingPairs([
    ["tube", tube, 0, 0, 20], ["corner", pipe(6), 200, 40, 0], ["leg", pipe(6), 240, 150, 0],
  ])).toEqual(["leg + tube"]);
});

it("keeps the clash of a pipe that only clips the rim of its hole", async () => {
  const panel = slope(60, 2)
    .cut(parts.circle(I(8), { center: [I(-30), I(60)] }), { on: "plan", from: I(-10), to: I(40) })
    .cut(parts.circle(I(8), { center: [I(30), I(60)] }), { on: "plan", from: I(-10), to: I(40) }).build();
  // 3 in. of pipe in 4 in. of hole: 1 in. to spare all round, then 1/4 in. into the rim.
  expect(await clashingPairs([
    ["panel", panel, 0, 0, 100], ["centred", pipe(6), -30, 60, 90], ["rim", pipe(6), 31.25, 60, 90], ["above", pipe(6), 0, 30, 106],
  ])).toEqual(["panel + rim"]);
});

it("keeps a tilted ring clear of the pipe it holds, and hits one that is off its middle", async () => {
  const sec = (d: number, half: number) => [-half, half].map((y) => ({ profile: parts.circle(I(d), { center: [I(0), I(6 - y / 12)] }), on: "side" as const, at: I(y) })) as [Parameters<PartBuilder["loft"]>[0][0], Parameters<PartBuilder["loft"]>[0][0]];
  const ring = part("Ring").loft(sec(3.2, 0.6)).loft(sec(2.94, 1), { cut: true }).build();
  const run = part("Sloped pipe").loft(sec(2.875, 20)).build();
  expect(await clashingPairs([["ring", ring, 0, 0, 0], ["pipe", run, 0, 0, 0], ["ring-off", ring, 20, 0, 0], ["pipe-off", run, 20.1, 0, 0]])).toEqual(["pipe-off + ring-off"]);
});

it("keeps a block inside a bent plate clear, and one touching its web in", async () => {
  const angle = part("Angle").extrude(parts.rect(I(12), I(48)), { from: I(0), to: I(12) })
    .cut(parts.rect(I(12), I(12), { center: [I(0.5), I(6.5)] }), { on: "side", from: I(-30), to: I(30) }).build();
  const cube = block(4, 4, 4);
  expect(await clashingPairs([["angle", angle, 0, 0, 0], ["inside", cube, 2, -12, 4], ["web", cube, -4, 12, 4]])).toEqual(["angle + web"]);
});

/** A folded sheet 24 in. wide with a 2 in. rib, 0.1 in. thick, 240 in. along y, rising 1 in 12. */
const folded = () => {
  const top = [[0, 0.1], [8, 0.1], [9, 2.1], [11, 2.1], [12, 0.1], [24, 0.1]] as const;
  const under = [...top].reverse().map(([x, z]) => [x, z - 0.1] as const);
  const end = (y: number) => ({ on: "side" as const, at: I(y), profile: parts.polygon([...top, ...under].map(([x, z]): [ReturnType<typeof I>, ReturnType<typeof I>] => [I(x), I(z + y / 12)])) });
  return part("Folded panel").loft([end(0), end(240)]);
};

it("keeps a curb in the notch of a folded panel clear, and hits the same curb without the notch", async () => {
  const curb = block(30, 30, 20);
  const panel = folded().cut(parts.polygon([[I(10), I(100)], [I(30), I(100)], [I(30), I(140)], [I(10), I(140)]]), { on: "plan", from: I(-10), to: I(40) }).build();
  expect(await clashingPairs([
    ["panel-cut", panel, 0, 0, 100], ["curb-clear", curb, 30, 120, 100],
    ["panel-whole", folded().build(), 200, 0, 100], ["curb-hit", curb, 230, 120, 100],
  ])).toEqual(["curb-hit + panel-whole"]);
});

it("keeps folded panels that lap clear, and hits a support pressed into one", async () => {
  const panel = folded().build(), post = block(2, 2, 12);
  // The upper sheet sits 1/8 in. over the lower one, rib over rib. At y = 120 in. the panel is 10 in. up.
  expect(await clashingPairs([
    ["lower", panel, 0, 0, 100], ["upper", panel, 0, 0, 100.125], ["under", post, 4, 120, 97.75],
    ["other", panel, 100, 0, 100], ["pressed", post, 118, 120, 98.75],
  ])).toEqual(["other + pressed"]);
});

it("gives a shallow depth exactly, and says \"at least\" where it stopped at a proved one", () => {
  const panel = slope(60, 2).cut(parts.circle(I(8), { center: [I(-30), I(60)] }), { on: "plan", from: I(-10), to: I(40) }).build();
  const model = modelOf([["panel", panel, 0, 0, 100], ["rim", pipe(6), -28.5, 60, 90], ["buried", pipe(6), 20, 60, 90]]);
  const found = evaluateClashes(model, { types: ["hard"], scope: "touched" }, ["panel", "rim", "buried"]);
  const about = (id: string) => found.filter((f) => f.elementIds.includes(id)).map((f) => [f.message, f.fix?.hint]);
  expect(about("rim")).toEqual([[expect.stringMatching(/ 0'-0 1\/2"| 0\.5"/), expect.stringMatching(/by at least/)]]);
  expect(about("buried")).toEqual([[expect.stringMatching(/ at least 0'-\d/), expect.stringMatching(/by more than/)]]);
});

it("says a shape it can't split was measured on an outline box, and never as an error", async () => {
  // An intersection of two solids needs the solid engine.
  const both = part("Lens").box({ length: I(40), width: I(40), height: I(10) }).extrude(parts.circle(I(40)), { from: I(0), to: I(10) }).build();
  const features = both.model!.features.map((f, i) => i === 1 ? { ...f, operation: "intersect" } : f);
  const lens = { ...both, model: { ...both.model!, features } } as PartTypeDefinition;
  const model = modelOf([["lens", lens, 0, 0, 0], ["in-corner", block(2, 2, 4), 18.5, 18.5, 2], ["through", pipe(6), 0, 0, 0]]);
  const ids = ["lens", "in-corner", "through"];

  const outline = await mergeProposalChecksAsync(model, ids);
  const found = outline.top.filter((f) => f.check === "clash");
  expect(found.map((f) => [f.rule, f.severity])).toEqual([["clash-outline", "warning"], ["clash-outline", "warning"]]);
  for (const f of found) expect(f.message).toMatch(/^Measured on an outline box \(feature boxes\): /);
  expect(outline.counts.error).toBe(0);

  // With the engine the true clash is an error again.
  setPartMeshProvider(mesh);
  const solid = await mergeProposalChecksAsync(model, ids);
  expect(solid.top.filter((f) => f.severity === "error" && f.check === "clash").map((f) => f.elementIds.join(" + "))).toContain("lens + through");
  expect(solid.counts.error).toBeGreaterThan(0);
});
