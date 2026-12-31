/** @jest-environment node */
// `games.serviceCall`: a job on equipment already in the model, what one person can carry to it, and a list of what stops them.
import { bindWalkGame, DEFAULT_SETTINGS, ELEMENT_KIND_POINT, executeCommand, simulateWalkGame, WalkGamePlay, withUpgradePolicy, type BimElement, type ElementKindItem, type ModelState, type WalkGame } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, equipment, games, parts, runScript, searchReference, sliceModel, units, type ScriptContext, type ScriptOutput, type ServiceCall, type ServiceCallSpec } from "../src";
import example from "../examples/service-call";

const empty: ModelState = { modelId: "yard", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const slice = (model: ModelState) => sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, { moveLinkInventoryComplete: true });
function applied(model: ModelState, out: ScriptOutput): ModelState {
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  return withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return { ...result.model, revision: (m.revision + 1) as ModelState["revision"] };
  }, model));
}
const built = async (gap = 14, model = empty) => {
  const out = await runScript(example, { slice: slice(model), values: { gap }, scriptHash: "sha256:call" });
  return { out, model: applied(model, out), says: Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) };
};
const gameOf = (model: ModelState, id: string): WalkGame => {
  const view = model.elements[id];
  if (view?.kind !== "view" || !view.props?.walkGame) throw new Error(`no game on ${id}`);
  return view.props.walkGame;
};
const call = async (model: ModelState, spec: Partial<ServiceCallSpec>, packs?: PackSet) => {
  let answer: ServiceCall | undefined;
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx: ScriptContext) {
    answer = await games.serviceCall(ctx, { name: "Again", from: { x: units.ft(-10), y: units.m(97), level: "Service yard" }, ways: [], ...spec });
  } });
  const out = await runScript(script, { slice: slice(model), values: {}, scriptHash: "sha256:again", ...(packs ? { packs } : {}) });
  return { answer, model: packs ? withPackSet(packs, () => applied(model, out)) : applied(model, out) };
};
const partOf = (model: ModelState, mark: string) => Object.values(model.elements).find((el) => el.kind === "part" && el.mark === mark)?.id ?? "";

it("lists what stops them, by how much and by whom, and says nothing of what has room", async () => {
  const { says, model } = await built();
  expect(says["RTU-1 stopped by"]).toEqual([]);
  expect(says["RTU-1 not checked"]).toEqual([]);
  // The ladder takes both hands, so what else goes up is another trip.
  expect(says["RTU-1 ways"]).toEqual([{ label: "On the roof", possible: true, trips: 2 }, { label: "At the control by the back door", possible: true, trips: 0 }]);
  expect(says["RTU-2 ways"]).toEqual([{ label: "On the roof", possible: false, trips: 2 }]);
  expect(says["RTU-2 stopped by"]).toEqual([{ says: "The access panel needs 30 in. to open. There is 14 in. to the screen.", needsMm: 762, hasMm: 356, elementIds: [partOf(model, "the screen")], steps: ["Open RTU-2"] }]);
  expect(gameOf(model, "game-service-rtu-2").stops).toMatchObject([{ id: "stop-1", interaction: "panel", needsMm: 762, objectives: ["way-1-1"] }]);
});

it("is found by playing it, and nothing after it can be done", async () => {
  const { model } = await built();
  const played = simulateWalkGame(gameOf(model, "game-service-rtu-2"), model.elements);
  expect(played).toMatchObject({ phase: "lost", ways: [{ state: "stopped" }], objectives: [{ state: "stopped" }, { state: "stopped" }], stops: [{ foundAtSeconds: expect.any(Number) }] });
  expect(simulateWalkGame(gameOf(model, "game-service-rtu-1"), model.elements)).toMatchObject({ phase: "complete" });
});

it("counts a trip each time they leave the vehicle with something from it", async () => {
  const { model } = await built();
  const game = gameOf(model, "game-service-rtu-1"), [ladder, bag] = (game.items ?? []).map(({ part }) => part);
  const places = Object.keys(game.bindings.places ?? {});
  expect(places).toContain("vehicle");
  const away = "way-1-1" in (game.bindings.places ?? {}) ? "way-1-1" : places.find((p) => p !== "vehicle") ?? "";
  const far = { ...game, objectives: game.objectives?.slice(0, 1) ?? [], ways: [], timeLimitSeconds: 600, bindings: { ...game.bindings, places: { ...game.bindings.places, far: { level: Object.keys(game.bindings.levels ?? {})[0] ?? "", x: 20_000, y: 90_000 } } } } as WalkGame;
  expect(away).toBeDefined();
  const { counters } = simulateWalkGame(far, model.elements, { maxSeconds: 300, people: { mechanic: [
    { kind: "pick", part: ladder ?? "" }, { kind: "drop", place: "far" }, { kind: "patrol", places: ["vehicle"] }, { kind: "pick", part: bag ?? "" }, { kind: "drop", place: "far" }, { kind: "patrol", places: ["vehicle"] }, { kind: "patrol", places: ["far"] },
  ] } });
  // Going back with nothing new to fetch is a walk, not a trip.
  expect(counters.find(({ id }) => id === "trips")?.value).toBe(2);
});

it("isn't finished on the roof without the tool bag there", async () => {
  const { model } = await built();
  const game = gameOf(model, "game-service-rtu-1"), [roof] = game.ways ?? [];
  const own = (game.objectives ?? []).filter(({ id }) => roof?.objectives.includes(id));
  expect(own.map(({ kind }) => kind)).toEqual(["bring", "use", "use"]);
  expect(own[0]).toMatchObject({ kind: "bring", part: game.items?.find(({ name }) => name === "Tool bag")?.part });
  // Nothing on the roof opens before it is there.
  expect(own[1]?.after).toEqual([own[0]?.id]);
});

it("requires explicit cleanup of prior generated props before a saved service game is updated", async () => {
  const { model } = await built();
  const moved = applied(model, { ...(await runScript(defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run(ctx) { ctx.edit({ type: "move_elements", ids: [partOf(model, "RTU-2")], delta: { x: 0, y: 700 } }); } }), { slice: slice(model), values: {}, scriptHash: "sha256:move" })) });
  const spec = { name: "Service RTU-2", ways: [{ label: "On the roof", steps: [{ label: "Open RTU-2", open: partOf(model, "RTU-2") }] }] } satisfies Partial<ServiceCallSpec>;
  const unchanged = JSON.stringify(moved);
  await expect(call(moved, spec)).rejects.toThrow(/ownership is not proven: game-service-rtu-2-thing-1/);
  expect(JSON.stringify(moved)).toBe(unchanged);
  // These three were actually generated in this test's original call. The
  // cleanup is a separate, explicit model edit, never inferred by serviceCall.
  const oldProps = ["game-service-rtu-2-thing-1", "game-service-rtu-2-thing-2", "game-service-rtu-2-thing-3"];
  oldProps.forEach(id => expect(moved.elements[id]).toBeDefined());
  const cleaned = await edited(moved, ctx => { ctx.edit({ type: "delete_elements", ids: oldProps, policy: "disconnect" }); });
  const { answer, model: after } = await call(cleaned, spec);
  expect(answer).toMatchObject({ view: "game-service-rtu-2", stops: [], ways: [{ possible: true }] });
  expect(gameOf(after, "game-service-rtu-2").stops).toEqual([]);
  const things = (id: string) => Object.keys(after.elements).filter((key) => key.startsWith(`${id}-thing-`)).length;
  expect([things("game-service-rtu-2"), things("game-service-rtu-1")]).toEqual([0, 3]);
});

const bag = { name: "Bag" }, roof = { label: "Roof", steps: [{ label: "Go", go: { x: units.ft(1), y: units.ft(1) } }] };
const edited = async (model: ModelState, change: (ctx: ScriptContext) => void) => applied(model, await runScript(defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: change }), { slice: slice(model), values: {}, scriptHash: "sha256:edit" }));
const put = (model: ModelState, id: string, more: { readonly name?: string } = {}) => edited(model, (ctx) => { equipment.place(ctx, { id, type: "games.tool-bag", level: "Service yard", at: { x: units.ft(-30), y: units.m(97) }, mark: more.name ?? "Mine" }); });

it("allows no-prop reruns and never infers ownership of saved parts", async () => {
  const others = ["job-thing-existing", "job-board-of-fame", "job-thing-7"];
  let model = (await built()).model;
  for (const id of others) model = await put(model, id);
  const first = await call(model, { id: "job", ways: [roof] });
  for (const id of others) expect(first.model.elements[id]).toEqual(model.elements[id]);
  // A saved view without generated props can be rerun and can create new props.
  // The explicitly referenced author's part is never claimed as generated.
  const mine = await call(first.model, { id: "job", ways: [roof], things: [bag, { name: "Theirs", part: "job-thing-existing" }] });
  expect(mine.model.elements["job-thing-1"]).toBeDefined();
  const stored = JSON.stringify(mine.model);
  await expect(call(mine.model, { id: "job", ways: [roof] })).rejects.toThrow(/ownership is not proven: job-thing-1/);
  expect(JSON.stringify(mine.model)).toBe(stored);
  const cleaned = await edited(mine.model, ctx => { ctx.edit({ type: "delete_elements", ids: ["job-thing-1"], policy: "disconnect" }); });
  const last = await call(cleaned, { id: "job", ways: [roof] });
  expect(last.model.elements["job-thing-1"]).toBeUndefined();
  for (const id of others) expect(last.model.elements[id]).toEqual(model.elements[id]);
});

it("won't put its own where someone else's part has that id", async () => {
  const model = await put((await built()).model, "job-thing-1");
  await expect(call(model, { id: "job", ways: [roof], things: [bag] })).rejects.toThrow(/"job-thing-1" is already in the model. This game will not overwrite an existing record/);
});

it.each(["job-thing-2", "job-board-way-1-1"])("leaves no partial preview if the script catches a collision with %s", async (id) => {
  const model = await put((await built()).model, id);
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
    const from = { x: units.ft(-10), y: units.m(97), level: "Service yard" };
    const step = { label: "Choose", at: from, decide: [{ says: "Repair", right: true }, { says: "Replace" }] };
    try {
      await games.serviceCall(ctx, { id: "job", name: "Job", from, ways: [{ label: "Yard", steps: [step] }], things: [bag, { name: "Tape" }] });
    } catch (error) {
      ctx.report("Refusal", error instanceof Error ? error.message : String(error));
    }
  } });
  const out = await runScript(script, { slice: slice(model), values: {}, scriptHash: "sha256:collision" });
  expect(out.report?.[0]?.value).toContain(`"${id}" is already in the model`);
  expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
});

it("refuses ambiguous board reuse and keeps the authored records and notes intact", async () => {
  const about = (el: object) => { const id: unknown = Reflect.get(el, "about"); return typeof id === "string" ? id : ""; };
  const remark: ElementKindItem = { kind: "note.remark", label: "Remark", nature: "record", describes: (el) => [about(el)] };
  const packs = PackSet.create([definePack({ id: "note", name: "Remarks (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [remark])])]);
  const decide = (says: string, level: string) => [{ label: "Roof", steps: [{ label: "Decide", at: { x: units.ft(-20), y: units.m(97), level }, decide: [{ says, right: true }, { says: "Leave it" }] }] }];
  const { model } = await call((await built()).model, { id: "job", ways: decide("Fix it", "Service yard"), things: [bag] });
  const board = "job-board-way-1-1", notes = [board, "job-thing-1"].map((id, i): object => ({ id: `note-${i}`, version: 0, authoredRev: {}, kind: "note.remark", about: id }));
  const noted: ModelState = { ...model, elements: { ...model.elements, ...Object.fromEntries(notes.map((note, i) => [`note-${i}`, note as BimElement])) } };
    // Other words on the board, on another floor, and no bag. Neither
    // retyping/moving the existing board nor deleting the bag is authorized
    // by the saved binding; the caller receives an explicit refusal.
    const stored = JSON.stringify(noted);
    await expect(call(noted, { id: "job", ways: decide("Replace it", "Service roof") }, packs)).rejects.toThrow(/ownership is not proven: job-board-way-1-1, job-thing-1/);
    expect(JSON.stringify(noted)).toBe(stored);
    expect(noted.elements["job-thing-1"]).toBeDefined();
    expect(noted.elements[board]).toBeDefined();
    expect([noted.elements["note-0"], noted.elements["note-1"]]).toEqual(notes);
});

it.each([["the blocked way first", false], ["the clear way first", true]])("knows one way of standing there from another, %s", async (_, turned) => {
  const { model } = await built();
  const ways = [
    { label: "By the screen", steps: [{ label: "Open it by the screen", open: partOf(model, "RTU-1"), stand: { x: units.in(80), y: units.mm(100_000 + 38 * 25.4) } }] },
    { label: "In the open", steps: [{ label: "Open it in the open", open: partOf(model, "RTU-1"), stand: { x: units.in(80), y: units.mm(100_000 + 60 * 25.4) } }] },
  ];
  const { answer, model: after } = await call(model, { ways: turned ? [...ways].reverse() : ways });
  expect(answer?.stops.map(({ says, steps }) => [says, steps])).toEqual([["There is no room to stand there and use it: the screen is in the way.", ["Open it by the screen"]]]);
  expect(Object.fromEntries((answer?.ways ?? []).map(({ label, possible }) => [label, possible]))).toEqual({ "By the screen": false, "In the open": true });
  const played = simulateWalkGame(gameOf(after, answer?.view ?? ""), after.elements);
  expect(played.phase).toBe("complete");
  expect(played.ways?.find(({ label }) => label === "In the open")?.state).toBe("done");
});

it("does not remove an authored obstruction because an unrelated game binds its view-prefixed id", async () => {
  const { model } = await built();
  const screen = partOf(model, "the screen"), unit = partOf(model, "RTU-2");
  const split = screen.lastIndexOf("-");
  expect(split).toBeGreaterThan(0);
  const viewId = screen.slice(0, split), alias = "made-" + screen.slice(split + 1);
  expect(model.elements[viewId]).toBeUndefined();
  const original = gameOf(model, "game-service-rtu-1");
  const unrelated: WalkGame = { ...original, title: "Unrelated game", bindings: {
    ...original.bindings, parts: { ...original.bindings.parts, "reference-screen": screen },
  } };
  const neutral = await edited(model, ctx => { ctx.edit({ type: "create_view", viewId, name: "Unrelated game", viewType: "three_d", props: { walkGame: unrelated } }); });
  const rebound = await edited(neutral, ctx => { ctx.edit({ type: "set_view_properties", viewId, props: { walkGame: {
    ...unrelated, bindings: { ...unrelated.bindings, parts: { ...unrelated.bindings.parts, [alias]: screen } },
  } } }); });
  expect(neutral.elements[screen]).toEqual(rebound.elements[screen]);
  const spec = { id: "native-binding-control", ways: [{ label: "Roof", steps: [{ label: "Open RTU-2", open: unit, use: "panel" }] }] };
  for (const candidate of [neutral, rebound]) {
    let direct: Awaited<ReturnType<typeof checks.uses>> | undefined;
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) { direct = await checks.uses(ctx, [{ part: unit, use: "panel" }]); ctx.report("Direct native use", direct); } });
    await runScript(script, { slice: slice(candidate), values: {}, scriptHash: "sha256:direct-screen" });
    expect(direct?.[0]?.state).toBe("blocked");
    expect(direct?.[0]?.inTheWay).toEqual(expect.arrayContaining([expect.objectContaining({ obstacleId: screen, sure: true })]));
    const result = await call(candidate, spec);
    expect(result.answer?.ways[0]?.possible).toBe(false);
    expect(result.answer?.stops).toEqual(expect.arrayContaining([expect.objectContaining({ elementIds: expect.arrayContaining([screen]) })]));
    expect(result.model.elements[screen]).toEqual(candidate.elements[screen]);
  }
  // Reusing the ambiguous view itself would previously nominate the actual
  // authored screen for deletion. Refusal arrives before a preview can exist.
  const stored = JSON.stringify(rebound);
  await expect(call(rebound, { id: viewId, ways: [roof] })).rejects.toThrow(/ownership is not proven/);
  expect(JSON.stringify(rebound)).toBe(stored);
  expect(rebound.elements[screen]).toEqual(neutral.elements[screen]);
});

it.each([false, true])("binds the measured panel even when the target changes between reads (blocked first: %s)", async (blockedFirst) => {
  const { model } = await built();
  const target = partOf(model, blockedFirst ? "RTU-2" : "RTU-1"), other = partOf(model, blockedFirst ? "RTU-1" : "RTU-2");
  let reads = 0, uses = 0;
  const step = { label: "Open panel", get open() { return ++reads === 1 ? target : other; }, get use() { uses++; return "panel"; } };
  const result = await call(model, { id: "snapshot", ways: [{ label: "On the roof", steps: [step] }] });
  expect(result.answer?.ways[0]?.possible).toBe(!blockedFirst);
  if (blockedFirst) {
    expect(result.answer?.stops).toMatchObject([{ part: target, elementIds: [partOf(model, "the screen")] }]);
    expect(result.answer?.stops[0]?.needsMm).toBeCloseTo(30 * 25.4, 0);
    expect(result.answer?.stops[0]?.hasMm).toBeCloseTo(14 * 25.4, 3);
  } else expect(result.answer?.stops).toEqual([]);
  const game = gameOf(result.model, "snapshot"), action = game.objectives?.[0];
  if (action?.kind !== "use") throw new Error("Missing service action");
  expect(bindWalkGame(game, result.model.elements).parts.get(action.part)).toBe(target);
  expect([reads, uses]).toEqual([1, 1]);
});

it("refuses a nested handle instead of double-resolving its id", async () => {
  const { model } = await built();
  const malformed = { id: { id: partOf(model, "RTU-1") } } as unknown as string;
  await expect(call(model, { ways: [{ label: "Roof", steps: [{ label: "Open", open: malformed }] }] })).rejects.toThrow(/placed part/);
});

it("keeps panel ids distinct when one matches another panel's binding name", async () => {
  const model = await edited((await built()).model, (ctx) => {
    equipment.place(ctx, { id: "rtu-2", mark: "Spare", type: "example.call-unit", level: "Service yard", at: { x: units.m(45), y: units.m(95) } });
  });
  const targets = [partOf(model, "RTU-2"), "rtu-2"];
  const ways = targets.map((open, i) => ({ label: `Way ${i}`, steps: [{ label: "Open", open, use: "panel" }] }));
  const result = await call(model, { id: "names", ways });
  expect(result.answer?.ways.map(w => w.possible)).toEqual([false, true]);
  const game = gameOf(result.model, "names"), bound = bindWalkGame(game, result.model.elements);
  expect(game.objectives?.map(o => o.kind === "use" && bound.parts.get(o.part))).toEqual(targets);
});

it("keeps saved game props in actual engineering evidence, and refreshes after their cleanup", async () => {
  const { model } = await built();
  const spot = { x: units.in(80), y: units.mm(100_000 + 60 * 25.4) }, there = { ...spot, level: "Service roof" };
  const open = [{ label: "In the open", steps: [{ label: "Open RTU-1", open: partOf(model, "RTU-1"), stand: spot }] }];
  // A ladder of its own and one of another game's lie where someone will stand.
  const things = [{ name: "Ladder", ladder: units.ft(6), at: there }];
  const first = await call(model, { id: "job", ways: [roof], things }), second = await call(first.model, { id: "other", name: "Other", ways: [roof], things });
  // Rerunning the original saved game refuses instead of guessing ownership.
  await expect(call(second.model, { id: "job", ways: open })).rejects.toThrow(/ownership is not proven: job-thing-1/);
  const once = await call(second.model, { id: "probe", name: "Probe", ways: open });
  const blockedBy = (answer: ServiceCall | undefined) => answer?.stops.flatMap(s => s.elementIds) ?? [];
  expect(once.answer?.ways[0]?.possible).toBe(false);
  expect(blockedBy(once.answer)).toEqual(expect.arrayContaining(["job-thing-1", "other-thing-1"]));
  expect(once.model.elements["job-thing-1"]).toBeDefined();
  expect(once.model.elements["other-thing-1"]).toBeDefined();
  // The test genuinely authored those ladders. Explicitly clean up one
  // through a separate native edit; the no-prop probe remains rerunnable.
  const cleaned = await edited(once.model, ctx => { ctx.edit({ type: "delete_elements", ids: ["job-thing-1"], policy: "disconnect" }); });
  const twice = await call(cleaned, { id: "probe", name: "Probe", ways: open });
  expect(twice.answer?.ways[0]?.possible).toBe(false);
  expect(blockedBy(twice.answer)).toContain("other-thing-1");
  expect(blockedBy(twice.answer)).not.toContain("job-thing-1");
  expect(twice.model.elements["other-thing-1"]).toEqual(once.model.elements["other-thing-1"]);
  const cleared = await edited(twice.model, ctx => { ctx.edit({ type: "delete_elements", ids: ["other-thing-1"], policy: "disconnect" }); });
  expect((await call(cleared, { id: "probe", name: "Probe", ways: open })).answer?.ways[0]?.possible).toBe(true);
  // Someone else's authored part is still in the way, and never removed.
  const crate = await edited(second.model, (ctx) => { equipment.place(ctx, { id: "job-thing-crate", type: "games.ladder-1829", mount: "on_side", height: units.mm(225), at: spot, level: "Service roof", mark: "the crate" }); });
  const firstCrate = await call(crate, { id: "crate-probe", name: "Crate probe", ways: open });
  const secondCrate = await call(firstCrate.model, { id: "crate-probe", name: "Crate probe", ways: open });
  for (const result of [firstCrate, secondCrate]) {
    expect(blockedBy(result.answer)).toContain("job-thing-crate");
    expect(result.model.elements["job-thing-crate"]).toEqual(crate.elements["job-thing-crate"]);
  }
});

it("says what is too heavy, too short, or has nobody's room to stand", async () => {
  const { model } = await built();
  const { answer, model: after } = await call(model, {
    things: [{ name: "Compressor", hands: 2, kg: 45 }, { name: "Step ladder", ladder: units.ft(8) }],
    ways: [{ label: "On the roof", steps: [
      { label: "Bring it up", bring: "Compressor", to: { x: units.in(80), y: units.m(103), level: "Service roof" } },
      { label: "Open RTU-1", open: partOf(model, "RTU-1"), stand: { x: units.in(80), y: units.mm(100_000 + 38 * 25.4) } },
    ] }],
  });
  expect(answer?.stops.map(({ says, steps }) => [says, steps])).toEqual([
    ["There is no room to stand there and use it: the screen is in the way.", ["Open RTU-1"]],
    [expect.stringMatching(/^Step ladder reaches 7'-\d.* up\. It has to reach 14'-11/), []],
    ["Compressor weighs 100 lb. You can carry 50 lb.", ["Bring it up"]],
  ]);
  expect(answer?.ways[0]?.possible).toBe(false);
  // Played by the computer, it ends there instead of waiting for someone stronger.
  expect(simulateWalkGame(gameOf(after, answer?.view ?? ""), after.elements)).toMatchObject({ phase: "lost" });
});

it("keeps apart what couldn't be checked", async () => {
  const unknown = sliceModel(empty, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
  const out = await runScript(example, { slice: unknown, values: { gap: 14 }, scriptHash: "sha256:unknown" });
  const says = Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value]));
  expect(says["RTU-1 stopped by"]).toEqual([]);
  expect(says["RTU-1 not checked"]).toEqual([expect.stringMatching(/^Not checked: The access panel needs 30 in/), expect.stringMatching(/^Not checked: /)]);
  expect(says["RTU-1 ways"]).toMatchObject([{ possible: null }, { possible: null }]);
  // What is in the way is in the way whatever else is attached.
  expect(says["RTU-2 ways"]).toMatchObject([{ possible: false }]);
});

describe("a cover with something between shut and open", () => {
  const COVER = "job-cover", there = { x: units.m(40), y: units.m(97) };
  const states = [{ name: "Shut", values: { swing: 0 } }, { name: "Ajar", values: { swing: 20 } }, { name: "Open", values: { swing: 90 } }];
  const withCover = async (more: object = {}, posts = 0) => edited(empty, (ctx) => {
    building.level(ctx, { name: "Service yard", elevation: units.ft(0) });
    const box = parts.part("Box", { type: "One cover", category: "generic" });
    box.instanceParam("swing", { label: "Cover", kind: "angle", min: 0, max: 120, default: 0 });
    box.box({ length: units.mm(1000), width: units.mm(500), height: units.mm(1000) }, { y: units.mm(300), id: "case" });
    box.box({ length: units.mm(1000), width: units.mm(20), height: units.mm(1000) }, { id: "cover" });
    box.mechanism({ bodies: [{ id: "cover", name: "Cover", features: ["cover"] }], joints: [{ kind: "revolute", id: "hinge", name: "Hinge", parent: "ground", child: "cover", axis: { at: { x: -500, y: 0, z: 0 }, along: "z" }, value: { formula: "-swing" } }], closures: [] });
    box.interaction({ id: "cover", name: "The cover", trigger: "use", body: "cover", states, ...more });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "box-type", definition: box.build() }] });
    equipment.place(ctx, { id: COVER, type: "box-type", level: "Service yard", at: there, mark: "the box" });
    const post = parts.part("Post", { type: "Thin", category: "generic" });
    post.box({ length: units.mm(20), width: units.mm(20), height: units.mm(1500) }, { id: "post" });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "post-type", definition: post.build() }] });
    for (let i = 0; i < posts; i++) equipment.place(ctx, { id: `post-${i}`, type: "post-type", level: "Service yard", at: { x: units.mm(39_520 + i * 45), y: units.mm(97_000 - 60 - i * 25) }, mark: `post ${i}` });
  });
  const job = (step: object = {}) => ({ id: "job", from: { x: units.m(40), y: units.m(95), level: "Service yard" }, ways: [{ label: "By hand", steps: [{ label: "Open it", open: COVER, ...step }] }] });
  /** What a person who gets the cover this far has done. */
  const after = (model: ModelState, state: string) => {
    const saved = gameOf(model, "job"), play = new WalkGamePlay(saved, bindWalkGame(saved, model.elements), { people: ["mechanic"] });
    play.step(0.1, new Map([["mechanic", { x: 40_000, y: 95_000, z: 0 }]]));
    play.heard({ element: COVER, use: "cover", value: states.findIndex((s) => s.name === state), state, cause: "used" }, "mechanic");
    return play.status().phase;
  };

  it("isn't done short of where it was measured to", async () => {
    const whole = await call(await withCover(), job()), ajar = await call(await withCover(), job({ state: "Ajar" }));
    expect([whole, ajar].map(({ answer }) => answer?.ways[0]?.possible)).toEqual([true, true]);
    expect([after(whole.model, "Ajar"), after(whole.model, "Open")]).toEqual(["playing", "complete"]);
    expect([after(ajar.model, "Open"), after(ajar.model, "Ajar")]).toEqual(["playing", "complete"]);
  });

  it("holds the player to the same state the check requested", async () => {
    let reads = 0;
    const step = { label: "Open it", open: COVER, get state() { return ++reads <= 2 ? "Ajar" : "Open"; } };
    const result = await call(await withCover(), { ...job(), ways: [{ label: "By hand", steps: [step] }] });
    expect(result.answer?.ways[0]?.possible).toBe(true);
    expect([after(result.model, "Open"), after(result.model, "Ajar")]).toEqual(["playing", "complete"]);
    expect(reads).toBe(1);
  });

  it("is saved as not checked when only an add-on can move it, named or not", async () => {
    const model = await withCover({ mover: "acme.leaf" });
    const saves = await Promise.all([job(), job({ use: "cover" })].map((spec) => call(model, spec)));
    for (const { answer, model: saved } of saves) {
      expect(answer).toMatchObject({ stops: [], notChecked: [{ use: "cover", says: expect.stringMatching(/acme\.leaf moves it/) }], ways: [{ possible: null }] });
      expect(gameOf(saved, "job")).toMatchObject({ objectives: [{ interaction: "cover", state: "Open" }], stops: [{ interaction: "cover", checked: false }] });
      expect([after(saved, "Ajar"), after(saved, "Open")]).toEqual(["playing", "complete"]);
    }
  });

  it("takes a dial turned at all, which has no state to name", async () => {
    const { model } = await call(await withCover({ states: undefined, level: { param: "swing", min: 0, max: 90, step: 5, start: 0 } }), job());
    expect(gameOf(model, "job").objectives?.[0]).toMatchObject({ kind: "use", interaction: "cover" });
    expect(gameOf(model, "job").objectives?.[0]).not.toHaveProperty("state");
  });

  it("answers with everything in the way, and saves the first 16 with a count of the others", async () => {
    const { answer, model } = await call(await withCover({}, 20), job());
    const all = answer?.stops[0]?.elementIds ?? [];
    expect(all.length).toBeGreaterThan(16);
    expect(gameOf(model, "job").stops).toMatchObject([{ elementIds: all.slice(0, 16), elementsMore: all.length - 16 }]);
  });
});

it("stops a script that asks for something it can't mean", async () => {
  const { model } = await built();
  const one = { label: "Roof", steps: [{ label: "Go", go: { x: units.ft(1), y: units.ft(1) } }] };
  for (const [wrong, message] of [
    [{}, /needs ways/], [{ ways: [{ label: "Roof", steps: [{ label: "Fly" }] }] }, /must say one of open, bring, take, go, decide/],
    [{ ways: [{ label: "Roof", steps: [{ label: "Bring", bring: "Rope", to: { x: units.ft(1), y: units.ft(1) } }] }] }, /no "Rope" among the things/],
    [{ ways: [{ label: "Roof", steps: [{ label: "Pick", at: { x: units.ft(1), y: units.ft(1) }, decide: [{ says: "A" }, { says: "B" }] }] }] }, /one of them right/],
    [{ ways: [one], things: [{ name: "A" }, { name: "A" }] }, /same name/], [{ ways: [one], things: [{ name: "A", ladder: units.ft(20), type: "x" }] }, /not two of them/],
  ] as const) await expect(call(model, wrong as unknown as Partial<ServiceCallSpec>)).rejects.toThrow(message);
});

it("paints each answer on the side of the board people decide from", async () => {
  const { model } = await built();
  const board = Object.values(model.elements).find((el) => el.kind === "part_type" && el.definition.familyName === "Decision board");
  if (board?.kind !== "part_type") throw new Error("no board");
  const painted = (board.definition.materials ?? []).filter((m) => m.textures?.paint);
  expect(painted.length).toBeGreaterThan(1);
  // The buttons stand out toward -y, which is the right side of a thing whose front is +x.
  for (const { textures } of painted) expect(textures?.faces).toEqual(["right"]);
});

describe("synthetic 600 mm sliding panel contact boundary and unknown service action semantics", () => {
  const PANEL = "sliding-panel-unit", there = { x: units.m(40), y: units.m(97) };
  const buildPanelScene = async (gapMm: number) => edited(empty, (ctx) => {
    building.level(ctx, { name: "Service yard", elevation: units.ft(0) });
    const unit = parts.part("Sliding unit", { type: "600 mm pull", category: "generic" });
    unit.instanceParam("pull", { label: "Panel pull", kind: "length", min: 0, max: 900, default: 0 });
    unit.box({ length: units.mm(1000), width: units.mm(580), height: units.mm(1500) }, { y: units.mm(10), id: "case" });
    unit.box({ length: units.mm(800), width: units.mm(530), height: units.mm(100) }, { y: units.mm(-15), base: units.mm(600), id: "tray" });
    unit.mechanism({
      bodies: [{ id: "tray", name: "Sliding panel", features: ["tray"] }],
      joints: [{ kind: "prismatic", id: "track", name: "Track", parent: "ground", child: "tray", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "-pull" } }],
      closures: [],
    });
    unit.interaction({
      id: "tray", name: "The sliding panel", trigger: "use", body: "tray",
      states: [{ name: "Shut", action: "Shut", values: { pull: 0 } }, { name: "Open", action: "Open", values: { pull: 600 } }],
    });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "sliding-unit-type", definition: unit.build() }] });
    equipment.place(ctx, { id: PANEL, type: "sliding-unit-type", level: "Service yard", at: there, mark: "SP-1" });

    // Tray front face sits at y = -280 mm relative to the unit; place screen so its +Y face sits exactly gapMm in front of it.
    const screen = parts.part("Screen", { type: "Thin", category: "generic" });
    screen.box({ length: units.mm(3000), width: units.mm(50), height: units.mm(2000) }, { id: "screen" });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "panel-screen-type", definition: screen.build() }] });
    equipment.place(ctx, {
      id: "panel-screen",
      type: "panel-screen-type",
      level: "Service yard",
      at: { x: there.x, y: units.mm(97_000 - 280 - gapMm - 25) },
      mark: "the screen",
    });
  });

  const runCheckAndCall = async (model: ModelState, completeInventory: boolean) => {
    let useAnswer: Awaited<ReturnType<typeof checks.uses>>[number] | undefined;
    let callAnswer: ServiceCall | undefined;
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx: ScriptContext) {
      [useAnswer] = await checks.uses(ctx, [{ part: PANEL, use: "tray" }]);
      callAnswer = await games.serviceCall(ctx, {
        id: "panel-600-game",
        name: "Panel 600 Check",
        from: { x: units.m(40), y: units.m(95), level: "Service yard" },
        ways: [{ label: "Open panel", steps: [{ label: "Slide panel out", open: PANEL, use: "tray" }] }],
      });
    } });
    const slice = sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, completeInventory ? { moveLinkInventoryComplete: true } : {});
    const out = await runScript(script, { slice, values: {}, scriptHash: `sha256:panel-600-${completeInventory}` });
    return { useAnswer, callAnswer, model: applied(model, out) };
  };

  it.each([599, 600, 601])("gap %i mm: exact needsMm/hasMm, flush non-blocking, and unknown checked:false exploratory play", async (gapMm) => {
    const model = await buildPanelScene(gapMm);

    // 1. Complete inventory: 599 mm blocked, 600 mm flush (clear), 601 mm clear.
    const complete = await runCheckAndCall(model, true);
    expect(complete.useAnswer?.needsMm).toBe(600);
    if (gapMm === 599) {
      expect(complete.useAnswer?.state).toBe("blocked");
      expect(complete.useAnswer?.hasMm).toBeCloseTo(599, 6);
      expect(complete.callAnswer?.ways).toEqual([{ label: "Open panel", possible: false, trips: [] }]);
      expect(complete.callAnswer?.notChecked).toEqual([]);
      expect(complete.callAnswer?.stops).toHaveLength(1);
      expect(complete.callAnswer?.stops[0]?.needsMm).toBe(600);
      expect(complete.callAnswer?.stops[0]?.hasMm).toBeCloseTo(599, 6);
      const game = gameOf(complete.model, "panel-600-game");
      expect(game.stops).toMatchObject([{ interaction: "tray", needsMm: 600 }]);
      expect(game.stops?.[0]?.checked).not.toBe(false);
      expect(game.stops?.[0]?.hasMm).toBeCloseTo(599, 6);
      // Checked stop blocks exploratory play.
      const play = new WalkGamePlay(game, bindWalkGame(game, complete.model.elements), { people: ["mechanic"] });
      expect(play.stopOf(PANEL, "tray", "mechanic")).not.toBeNull();
      expect(play.tried(PANEL, "tray", "mechanic")).toBe(true);
      expect(play.status().phase).toBe("lost");
    } else {
      expect(complete.useAnswer?.state).toBe("clear");
      expect(complete.useAnswer?.hasMm).toBeNull();
      expect(complete.callAnswer?.ways).toEqual([{ label: "Open panel", possible: true, trips: [] }]);
      expect(complete.callAnswer?.stops).toEqual([]);
      expect(complete.callAnswer?.notChecked).toEqual([]);
      expect(gameOf(complete.model, "panel-600-game").stops).toEqual([]);
    }

    // 2. Missing inventory: 599 mm stays blocked; 600 mm and 601 mm stay pending (possible === null, checked: false).
    const incomplete = await runCheckAndCall(model, false);
    expect(incomplete.useAnswer?.needsMm).toBe(600);
    const incompleteGame = gameOf(incomplete.model, "panel-600-game");
    if (gapMm === 599) {
      expect(incomplete.useAnswer?.state).toBe("blocked");
      expect(incomplete.useAnswer?.hasMm).toBeCloseTo(599, 6);
      expect(incomplete.callAnswer?.ways).toEqual([{ label: "Open panel", possible: false, trips: [] }]);
      expect(incomplete.callAnswer?.stops).toHaveLength(1);
      expect(incomplete.callAnswer?.stops[0]?.needsMm).toBe(600);
      expect(incomplete.callAnswer?.stops[0]?.hasMm).toBeCloseTo(599, 6);
      expect(incompleteGame.stops?.[0]?.checked).not.toBe(false);
      expect(simulateWalkGame(incompleteGame, incomplete.model.elements).phase).toBe("lost");
    } else {
      expect(incomplete.useAnswer?.state).toBe("not-proven");
      expect(incomplete.useAnswer?.hasMm).toBeNull();
      expect(incomplete.callAnswer?.ways).toEqual([{ label: "Open panel", possible: null, trips: [] }]);
      expect(incomplete.callAnswer?.stops).toEqual([]);
      expect(incomplete.callAnswer?.notChecked).toHaveLength(1);
      expect(incomplete.callAnswer?.notChecked[0]?.needsMm).toBe(600);
      expect(incomplete.callAnswer?.notChecked[0]?.hasMm).toBeUndefined();
      expect(incomplete.callAnswer?.notChecked[0]?.says).toMatch(/^Not checked:/);
      // Saved stop explicitly marks checked: false and preserves exact needsMm + unknown reason.
      expect(incompleteGame.stops).toMatchObject([{ interaction: "tray", checked: false, needsMm: 600, say: expect.stringMatching(/^Not checked:/) }]);
      // Exploratory game play intentionally does not block a checked: false entry.
      const play = new WalkGamePlay(incompleteGame, bindWalkGame(incompleteGame, incomplete.model.elements), { people: ["mechanic"] });
      play.step(0.1, new Map([["mechanic", { x: 40_000, y: 95_000, z: 0 }]]));
      expect(play.stopOf(PANEL, "tray", "mechanic")).toBeNull();
      expect(play.tried(PANEL, "tray", "mechanic")).toBe(false);
      play.heard({ element: PANEL, use: "tray", value: 1, state: "Open", cause: "used" }, "mechanic");
      expect(play.status().phase).toBe("complete");
    }
  });
});

it("is found by what someone would ask", () => {
  for (const ask of ["service call", "can this equipment be serviced", "games.serviceCall possible null checked false", "needsMm hasMm"]) {
    expect(searchReference(ask).map((e) => e.name)).toContain("games.serviceCall");
  }
});
