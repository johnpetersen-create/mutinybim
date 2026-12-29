/**
 * @jest-environment node
 *
 * `games.save` / `games.simulate` / `games.list`: a script saves a game people
 * play on a walk, plays it through on the real parts, fills it in again for
 * another project, and is told in words what is wrong with one that couldn't be played.
 */
import { DEFAULT_SETTINGS, builtinPartType, VIEW_WALK_GAME_FEATURE, asRevision, executeCommand, exampleFoldingLeaves, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, games, parts, runScript, ScriptRunError, searchReference, sliceModel, units, type GameInfo, type GameSpec, type ScriptContext, type ScriptOutput, type WalkGame, type WalkGameSimulation } from "../src";
import example from "../examples/walk-game";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const oven = {
  ...exampleFoldingLeaves(),
  interactions: [{ id: "door", name: "Oven door", trigger: "use" as const, states: [{ name: "Shut", values: { fold_q: 0 } }, { name: "Open", values: { fold_q: 1 } }] }],
};

function apply(model: ModelState, commands: readonly Parameters<typeof executeCommand>[1][]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return { ...result.model, revision: (m.revision + 1) as Revision };
  }, model));
}
const applied = (model: ModelState, out: ScriptOutput) => {
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  return apply(model, out.batches.flatMap((batch) => batch.commands));
};

const kitchen = () => apply({ modelId: "games", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
  { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Upstairs", elevationMm: 4000 },
  { type: "place_part", partId: "oven", typeId: "oven-type", partType: oven, levelId: "L2", position: { x: 5000, y: 0 }, mark: "Oven" },
  { type: "place_part", partId: "pan", typeId: "pan-type", partType: { ...exampleFoldingLeaves(), typeName: "Pan" }, levelId: "L2", position: { x: 0, y: 3000 }, mark: "Pan" },
]);

const spec: GameSpec = {
  id: "dinner", name: "Dinner", level: "Upstairs", timeLimitSeconds: 60,
  roles: [{ id: "chef", name: "Chef", start: at(0, 0), speedPerSecond: units.m(2) }],
  items: [{ part: "pan" }],
  objectives: [
    { id: "open", label: "Open the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", points: 5 },
    { id: "pan", label: "Put the pan down", role: "chef", kind: "bring", part: "pan", at: { ...at(5, 3), radius: units.m(1) }, height: units.mm(900), after: ["open"] },
    { id: "wait", label: "Wait downstairs", role: "chef", kind: "stay", at: { ...at(5, 3), level: "Upstairs" }, seconds: 10 },
  ],
  penalties: [{ id: "wet", label: "Wet floor", when: { kind: "enter", place: at(2, 2) }, points: 1 }],
};

async function run(model: ModelState, body: (ctx: ScriptContext) => void, features: readonly string[] = [VIEW_WALK_GAME_FEATURE]) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:games" });
}

it("saves a game on a new 3D view that a walk starts from, and saves over it in place", async () => {
  const base = kitchen();
  const first = applied(base, await run(base, (ctx) => { games.save(ctx, spec); }));
  const view = first.elements.dinner;
  if (view?.kind !== "view") throw new Error("no view");
  expect(view).toMatchObject({ name: "Dinner", viewType: "three_d", props: { camera3d: { eye: { x: 0, y: 0, z: 5650 }, target: { x: 5000, y: 0, z: 5650 } } } });
  expect(view.props?.walkGame).toEqual({
    version: 1, title: "Dinner", timeLimitSeconds: 60,
    // What it says about the model is all in one table; the rest goes by name.
    bindings: {
      levels: { upstairs: "L2" }, parts: { pan: "pan", oven: "oven" },
      places: {
        "chef-start": { level: "upstairs", x: 0, y: 0 }, pan: { level: "upstairs", x: 5000, y: 3000, radiusMm: 1000 },
        wait: { level: "upstairs", x: 5000, y: 3000 }, enter: { level: "upstairs", x: 2000, y: 2000 },
      },
    },
    roles: [{ id: "chef", name: "Chef", start: "chef-start", speedMmPerSec: 2000 }],
    items: [{ part: "pan", name: "Pan" }],
    objectives: [
      { id: "open", label: "Open the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", points: 5 },
      { id: "pan", label: "Put the pan down", role: "chef", kind: "bring", part: "pan", at: "pan", heightMm: 900, after: ["open"] },
      { id: "wait", label: "Wait downstairs", role: "chef", kind: "stay", at: "wait", seconds: 10 },
    ],
    penalties: [{ id: "wet", label: "Wet floor", when: [{ kind: "enter", place: "enter" }], points: 1 }],
  });

  const moved = apply(first, [{ type: "set_3d_view_camera", viewId: "dinner", camera: { eye: { x: 1, y: 2, z: 3 }, target: { x: 4, y: 5, z: 6 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 3000 }, projection: "perspective" }]);
  const second = applied(moved, await run(moved, (ctx) => { games.save(ctx, { ...spec, name: "Supper", title: "Supper rush" }); }));
  expect(second.elements.dinner).toMatchObject({ name: "Supper", props: { walkGame: { title: "Supper rush" }, camera3d: { eye: { x: 1, y: 2, z: 3 } } } });
});

it("holds people to what they can carry, with what a type says of itself", async () => {
  const base = kitchen();
  const chest = { ...exampleFoldingLeaves(), typeName: "Chest", behaviors: [{ kind: "load", massKg: 30 }] };
  const model = apply(base, [{ type: "place_part", partId: "chest", typeId: "chest-type", partType: chest, levelId: "L2", position: { x: 0, y: 5000 }, mark: "Chest" }]);
  const out = await run(model, (ctx) => {
    games.save(ctx, { ...spec, carries: { kg: 25 }, items: [{ part: "pan", hands: 1, kg: 4 }, { part: "chest" }] });
    ctx.report("trips", games.trips(ctx, { things: [{ part: "pan", kg: 4 }, { part: "chest" }, { name: "Ladder", hands: 2, kg: 16 }, { name: "Bag", kg: 9 }] }));
  });
  const view = applied(model, out).elements.dinner;
  expect(view?.kind === "view" && view.props?.walkGame).toMatchObject({ carries: { kg: 25 }, items: [{ part: "pan", hands: 1, kg: 4 }, { part: "chest", name: "Chest", kg: 30 }] });
  expect(out.report?.find((r) => r.label === "trips")?.value).toEqual({ trips: [["Ladder"], ["Pan", "Bag"]], never: [{ name: "Chest", says: "Chest weighs 67 lb. You can carry 50 lb." }], weightUnknown: [] });
  await expect(run(model, (ctx) => { games.trips(ctx, { things: [{ kg: 3 }] }); })).rejects.toThrow(/things\[0\] needs a name or a part/);
  await expect(run(model, (ctx) => { games.trips(ctx, { things: [{ name: "Bag", kg: -3 }] }); })).rejects.toThrow(/kg/);
  await expect(run(model, (ctx) => { games.save(ctx, { ...spec, carries: { hands: 0 } }); })).rejects.toThrow(/hands/);
});

it("says whether a long part gets someone up to an edge", async () => {
  const ladder = parts.part("Ladder", { type: "20 ft", category: "generic" });
  ladder.box({ length: units.in(18), width: units.in(3), height: units.ft(20) });
  ladder.leans({ length: units.ft(20) });
  const model = apply(kitchen(), [{ type: "place_part", partId: "long", typeId: "long-type", partType: ladder.build(), levelId: "L2", position: { x: 0, y: 5000 }, mark: "Ladder" }]);
  const out = await run(model, (ctx) => {
    ctx.report("low", games.lean(ctx, { part: "long", rise: units.ft(14) }));
    ctx.report("high", games.lean(ctx, { part: "long", rise: units.ft(18), room: units.ft(2) }));
  });
  const value = (label: string) => out.report?.find((r) => r.label === label)?.value;
  expect(value("low")).toMatchObject({ reaches: true, problems: [] });
  expect(value("high")).toMatchObject({ reaches: false, problems: [{ why: "short", says: expect.stringMatching(/^Ladder reaches 19'-4.*up\. It has to reach 20'-11/) }, { why: "room", hasMm: 609.6, says: expect.stringContaining(`There is 2'-0"`) }] });
  await expect(run(model, (ctx) => { games.lean(ctx, { part: "pan", rise: units.ft(14) }); })).rejects.toThrow(/PartBuilder.leans/);
  await expect(run(model, (ctx) => { games.lean(ctx, { part: "nothing", rise: units.ft(14) }); })).rejects.toThrow(/no placed part/);
});

it("plays a game it just saved, and lists it with the parts it lost", async () => {
  const base = kitchen();
  const out = await run(base, (ctx) => {
    games.save(ctx, spec);
    ctx.report("run", games.simulate(ctx, "Dinner"));
    ctx.report("cut", games.simulate(ctx, "dinner", { maxSeconds: 3 }).phase);
  });
  const value = (o: ScriptOutput, label: string) => o.report?.find((r) => r.label === label)?.value;
  const played = value(out, "run") as WalkGameSimulation;
  expect(played).toMatchObject({ phase: "complete", score: 5, roles: [{ id: "chef", npc: true, workingSeconds: 10, done: 3 }] });
  expect(value(out, "cut")).toBe("playing");
  const saved = applied(base, out);
  const gone = apply(saved, [{ type: "delete_elements", ids: ["pan"], policy: "cascade" }]);
  const listed = value(await run(gone, (ctx) => { ctx.report("games", games.list(ctx)); }), "games") as readonly GameInfo[];
  expect(listed).toMatchObject([{ id: "dinner", title: "Dinner", timeLimitSeconds: 60, roles: [{ id: "chef", name: "Chef" }], missing: ['part "pan"'] }]);
  expect(listed[0]?.objectives.map((o) => o.kind)).toEqual(["use", "bring", "stay"]);
});

it("plays with the building's own doors and thermostats", async () => {
  const { positions: _parked, interactions: _none, ...plain } = exampleFoldingLeaves();
  const base = apply(kitchen(), [
    { type: "create_element_type", typeId: "leaf", name: "Leaf", classId: "arch.door", forKinds: ["opening"] },
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L2", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 9000 }, end: { x: 5000, y: 9000 } } },
    { type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "wall", s: 1000, side: 1, typeId: "leaf", size: { widthMm: 900, heightMm: 2100 } },
    { type: "place_part", partId: "t1", typeId: "t-type", partType: { ...plain, familyName: "Wall thermostat" }, levelId: "L2", position: { x: 2500, y: 8000 } },
  ]);
  const heat: GameSpec = {
    name: "Heat", level: "Upstairs", roles: [{ id: "me", name: "Me", start: at(0, 8) }],
    rules: [
      { when: { kind: "state", part: "d1", interaction: "door", state: "Open" }, do: { kind: "set", part: "t1", interaction: "thermostat", to: 80 } },
      { when: { kind: "reading", part: "t1", interaction: "thermostat", atLeast: 80 }, do: { kind: "end", won: true } },
    ],
  };
  const out = await run(base, (ctx) => {
    ctx.report("run", games.simulate(ctx, games.save(ctx, heat), { people: { me: [{ kind: "use", part: "d1", interaction: "door", state: "Open" }] } }));
  });
  expect(out.report?.[0]?.value).toMatchObject({ phase: "complete" });
  // Exercise the slice advertised to a fresh client. A hosted door is an opening, not a Part.
  const entry = searchReference("games.list").find((hit) => hit.name === "games.list");
  if (entry?.kind !== "function") throw new Error("Missing games.list example");
  const kinds = /kinds: (\[[^\]]+\])/.exec(entry.example)?.[1];
  if (!kinds) throw new Error("The games.list example must declare its element kinds");
  const list = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: JSON.parse(kinds) as string[] },
    parameters: {},
    run(ctx) { ctx.report("Games", games.list(ctx)); },
  });
  const slice = sliceModel(applied(base, out), list.manifest.reads, [], [VIEW_WALK_GAME_FEATURE]);
  const listed = await runScript(list, { slice, values: {}, scriptHash: "sha256:list-games" });
  expect(listed.report?.[0]?.value).toMatchObject([{ name: "Heat", missing: [] }]);
  const asked = (change: Partial<GameSpec>) => run(base, (ctx) => { games.save(ctx, { ...heat, ...change }); });
  await expect(asked({ rules: [{ when: { kind: "begin" }, do: { kind: "set", part: "t1", interaction: "thermostat", state: "Hot" } }] })).rejects.toThrow(/turns from 60 to 85 °F and has no states/);
  await expect(asked({ rules: [{ when: { kind: "reading", part: "d1", interaction: "door", atLeast: 1 }, do: { kind: "end" } }] })).rejects.toThrow(/isn't a dial.*Closed, Open/);
});

const [open, pan] = spec.objectives ?? [];
it.each<[string, object, RegExp]>([
  ["a part that isn't placed", { items: [{ part: "plate" }] }, /items\[0\]: no placed part "plate"/],
  ["something that isn't a part", { items: [{ part: "L1" }] }, /"L1" is a level, not a placed part/],
  ["a use the part doesn't have", { objectives: [{ ...open, interaction: "knob" }] }, /"oven" has no interaction "knob". It has: door/],
  ["a state it doesn't have", { objectives: [{ ...open, state: "Ajar" }] }, /no state "Ajar". It has: Shut, Open/],
  ["a part nobody can carry", { items: undefined, objectives: [open, pan] }, /objectives\[1\]\.part: "pan" isn\'t one of the game's items/],
  ["a loop", { objectives: [{ ...open, after: ["pan"] }, pan] }, /objectives\[0\]\.after\[0\]: "pan" isn't an objective earlier in the list/],
  ["a place with no units", { roles: [{ id: "chef", name: "Chef", start: { x: 1, y: 2 } }] }, /roles\[0\] start x must be a length/],
  ["a level that isn't there", { level: "Roof" }, /"Roof" isn't a level here/],
  ["a misspelled option", { objectives: [{ ...open, point: 5 }] }, /"point"/],
  ["an unknown kind", { objectives: [{ ...open, kind: "fetch" }] }, /kind must be reach, use, bring, stay or event/],
  ["a rule that starts on nothing we know", { rules: [{ when: { kind: "sneeze" }, do: { kind: "end" } }] }, /rules\[0\] when\[0\]: kind must be begin, used, state, .* or near, or an add-on's/],
  ["a rule with another kind's option", { rules: [{ when: { kind: "begin", seconds: 4 }, do: { kind: "end" } }] }, /"seconds"/],
  ["a rule on a state the part doesn't have", { rules: [{ when: { kind: "begin" }, do: { kind: "set", part: "oven", interaction: "door", state: "Ajar" } }] }, /rules\[0\] do\[0\]: "door" has no state "Ajar"/],
  ["a place nobody named", { rules: [{ when: { kind: "enter", place: "cellar" }, do: { kind: "end" } }] }, /names no place "cellar". Its places: chef-start/],
  ["a counter nobody declared", { rules: [{ when: { kind: "begin" }, do: { kind: "count", counter: "coins", by: 1 } }] }, /coins/],
  ["a sound from an unsafe address", { rules: [{ when: { kind: "begin" }, do: { kind: "sound", sound: "http://example.com/a.mp3" } }] }, /https/],
  ["an avatar nobody can wear", { roles: [{ id: "chef", name: "Chef", start: at(0, 0), avatar: "oven-type" }] }, /"oven-type" isn't made to be worn/],
  ["a view that isn't 3D", { id: "oven" }, /"oven" is not a 3D view/],
])("refuses %s in words", async (_name, change, message) => {
  const bad = run(kitchen(), (ctx) => { games.save(ctx, { ...spec, ...change }); });
  await expect(bad).rejects.toThrow(message);
});

it("runs rules on the real parts, and says why a locked one stayed shut", async () => {
  const out = await run(kitchen(), (ctx) => {
    games.save(ctx, {
      id: "vault", name: "Vault", level: "Upstairs", parts: { door: "oven", key: "pan" }, places: { hall: at(20, 0) },
      counters: [{ id: "tries", label: "Tries" }],
      roles: [{ id: "me", name: "Me", start: at(0, 0) }, { id: "ghost", name: "Ghost", start: "hall", npc: true, avatar: "builtin:avatar-robot@1", does: [{ kind: "follow", role: "me", near: units.m(2) }] }],
      items: [{ part: "key" }],
      objectives: [{ id: "in", label: "Open it", role: "me", kind: "event", when: { kind: "state", part: "door", interaction: "door", state: "Open" } }],
      locks: [{ part: "door", if: [{ kind: "holds", part: "key" }] }],
      rules: [{ when: { kind: "timer", seconds: 2, every: true }, do: [{ kind: "count", counter: "tries", by: 1 }, { kind: "say", text: "Boo", place: { part: "door", x: units.m(0), y: units.m(-1) } }] }],
    });
    const use = { kind: "use", part: "door", interaction: "door", state: "Open" } as const;
    ctx.report("without", games.simulate(ctx, "vault", { maxSeconds: 20, people: { me: [use] } }));
    ctx.report("with", games.simulate(ctx, "vault", { maxSeconds: 20, people: { me: [{ kind: "pick", part: "key" }, use] } }));
  });
  const value = (label: string) => out.report?.find((r) => r.label === label)?.value as WalkGameSimulation;
  expect(value("without")).toMatchObject({ phase: "playing", counters: [{ id: "tries", value: 10 }], rules: [{ id: "rule-1", fired: 10, stopped: false }] });
  expect(value("without").log.some((e) => e.type === "state")).toBe(false);
  expect(value("with")).toMatchObject({ phase: "complete", objectives: [{ id: "in", state: "done" }] });
  expect(value("with").log).toContainEqual(expect.objectContaining({ type: "state", partId: "oven", state: "Open" }));
});

it("plays the same game in another project once its names are filled in", async () => {
  const base = kitchen();
  let saved: WalkGame | undefined;
  const out = await run(base, (ctx) => { games.save(ctx, spec); saved = games.data(ctx, "dinner"); });
  expect(out.kind).toBe("edits");
  const other = apply({ modelId: "other", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "G", name: "Basement", elevationMm: -3000 },
    { type: "place_part", partId: "stove", typeId: "stove-type", partType: oven, levelId: "G", position: { x: 2000, y: 0 }, mark: "Stove" },
    { type: "place_part", partId: "pot", typeId: "pot-type", partType: { ...exampleFoldingLeaves(), typeName: "Pot" }, levelId: "G", position: { x: 0, y: 1000 }, mark: "Pot" },
  ]);
  const game = saved;
  if (!game) throw new Error("no game");
  const reports = await run(other, (ctx) => {
    const empty = games.reuse(ctx, { name: "Not filled in", game });
    ctx.report("missing", games.list(ctx)[0]?.missing);
    ctx.report("empty", games.simulate(ctx, empty, { maxSeconds: 10 }).phase);
    ctx.report("filled", games.simulate(ctx, games.reuse(ctx, { name: "Filled in", game, levels: { upstairs: "Basement" }, parts: { oven: "stove", pan: "pot" }, places: { wait: { ...at(1, 0), level: "Basement" } } }), {}));
  });
  const value = (label: string) => reports.report?.find((r) => r.label === label)?.value;
  expect(value("missing")).toEqual(expect.arrayContaining(['level "upstairs"', 'part "pan"', 'part "oven"']));
  expect(value("empty")).toBe("playing");
  expect(value("filled")).toMatchObject({ phase: "complete", missing: [] });
  await expect(run(other, (ctx) => { games.reuse(ctx, { name: "Typo", game, parts: { stove: "stove" } }); })).rejects.toThrow(/names nothing "stove". Its parts: pan, oven/);
});

it("says which games there are when asked for another, and when the server can't store one yet", async () => {
  await expect(run(kitchen(), (ctx) => { games.save(ctx, spec); games.simulate(ctx, "Lunch"); })).rejects.toThrow(/no view "Lunch" holds a game. The games: Dinner/);
  await expect(run(kitchen(), (ctx) => { games.save(ctx, spec); }, [])).rejects.toThrow(/before saving a walk game/);
  await expect(run(kitchen(), (ctx) => { games.save(ctx, { ...spec, name: " " }); })).rejects.toThrow(ScriptRunError);
});

it("the example's dinner is served in time by NPCs", async () => {
  const base = kitchen();
  const out = await runScript(example, { slice: sliceModel(base, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:walk-game" });
  const value = (label: string) => out.report?.find((r) => r.label === label)?.value;
  expect(value("Dinner served in seconds")).toBeLessThan(40);
  // The cabinet opens only for whoever carries its key.
  expect(value("Bottles found without and with the key")).toEqual([0, 1]);
  expect(value("Score with NPCs in both roles")).toBeGreaterThan(200);
});

it.each([
  "door that opens only while you carry the key", "lights out after 60 seconds", "alarm when someone enters a room",
  "gate that opens after three switches", "walk game rules",
])('a search for "%s" leads with games.save', (query) => {
  expect(searchReference(query)[0]?.name).toBe("games.save");
});

const tag: GameSpec = {
  id: "tag", name: "Tag", level: "Upstairs", timeLimitSeconds: 60,
  places: { start: at(0, 0), den: { ...at(9, 0), turnDeg: 180 }, mat: { ...at(4, -6), size: { x: units.m(2), y: units.m(2) } }, booth: { ...at(0, 6), radius: units.m(1) } },
  counters: [{ id: "tags" }],
  roles: [
    { id: "me", name: "Me", start: "start" },
    { id: "it", name: "It", start: "den", npc: true, chases: { roles: ["me"], sees: units.m(10), near: units.mm(400), speedPerSecond: units.m(3), lookSeconds: 2, avoids: ["mat"] } },
    { id: "echo", name: "Echo", start: "den", npc: true, away: true },
  ],
  hides: [{ place: "booth" }],
  rules: [
    { id: "tagged", when: { kind: "near", other: "it", within: units.m(1), sees: true }, do: [{ kind: "count", counter: "tags", by: 1 }, { kind: "move", place: "booth" }, { kind: "look", atmosphere: { darkness: 0.5 } }] },
    { id: "boo", when: { kind: "counter", counter: "tags", atLeast: 1 }, if: [{ kind: "gentle", not: true }], do: { kind: "move", role: "echo", before: "me", ahead: units.m(2) } },
    { id: "gone", when: { kind: "timer", seconds: 20 }, do: { kind: "away", role: "echo" } },
  ],
};

it("saves a chase in millimetres, plays it both ways, and leaves a hidden player alone", async () => {
  const base = kitchen();
  let saved: WalkGame | undefined;
  const out = await run(base, (ctx) => {
    games.save(ctx, tag);
    saved = games.data(ctx, "tag");
    const people = { me: [{ kind: "wait" as const, seconds: 60 }] };
    ctx.report("played", games.simulate(ctx, "tag", { people }));
    ctx.report("gentle", games.simulate(ctx, "tag", { people, gentle: true }));
  });
  expect(saved).toMatchObject({
    roles: [{ id: "me" }, { id: "it", chases: { roles: ["me"], seesMm: 10_000, nearMm: 400, speedMmPerSec: 3000, lookSeconds: 2, avoids: ["mat"] } }, { id: "echo", away: true }],
    hides: [{ place: "booth" }],
    rules: [{ when: [{ kind: "near", other: "it", withinMm: 1000, sees: true }] }, { do: [{ kind: "move", role: "echo", before: "me", aheadMm: 2000 }] }, {}],
  });
  const value = (label: string) => out.report?.find((r) => r.label === label)?.value as WalkGameSimulation;
  // Tagged once, then nobody finds them in the booth.
  expect(value("played").counters).toMatchObject([{ id: "tags", value: 1 }]);
  expect(value("played").log.filter((e) => e.type === "move" || e.type === "away" || e.type === "look")).toMatchObject([{ type: "move", role: "me" }, { type: "look", atmosphere: { darkness: 0.5 } }, { type: "move", role: "echo" }, { type: "away", role: "echo" }]);
  expect(value("gentle").log.some((e) => e.type === "move" && e.role === "echo")).toBe(false);

  // The same chase in another project, in its own places and with another avatar.
  const game = saved;
  if (!game) throw new Error("no game");
  const other = apply({ modelId: "other", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [{ type: "create_level", levelId: "G", name: "Basement", elevationMm: -3000 }]);
  const again = await run(other, (ctx) => {
    const id = games.reuse(ctx, { name: "Tag below", game, levels: { upstairs: "Basement" }, places: { start: { ...at(20, 0), level: "Basement" }, den: { ...at(26, 0), level: "Basement", turnDeg: 180 } } });
    ctx.report("again", games.simulate(ctx, id, { people: { me: [{ kind: "wait", seconds: 60 }] } }));
  });
  expect(again.report?.[0]?.value).toMatchObject({ missing: [], counters: [{ id: "tags", value: 1 }] });
});

it.each<[string, Partial<GameSpec>, RegExp]>([
  ["a chase after nobody", { roles: tag.roles.map((r) => (r.id === "it" ? { ...r, chases: { roles: ["who"] } } : r)) }, /"who"/],
  ["a misspelled chase", { roles: tag.roles.map((r) => (r.id === "it" ? { ...r, chases: { sight: units.m(2) } as object } : r)) }, /"sight"/],
  ["a distance with no units", { rules: [{ when: { kind: "near", other: "it", within: 2 as never }, do: { kind: "end" } }] }, /must be a length/],
  ["a score only gentle people get", { rules: [{ when: { kind: "begin" }, if: [{ kind: "gentle" }], do: { kind: "count", counter: "score", by: 1 } }] }, /can only say, sound, look/],
  ["coming near a role that isn't there", { rules: [{ when: { kind: "near", other: "nobody" }, do: { kind: "end" } }] }, /"nobody"/],
])("refuses %s", async (_name, change, message) => {
  await expect(run(kitchen(), (ctx) => { games.save(ctx, { ...tag, ...change }); })).rejects.toThrow(message);
});

it("says how far voices carry in a game and in one of its places, in the script's units, and refuses distances the wrong way round", async () => {
  const base = kitchen();
  const heard = (hearing: GameSpec["hearing"], here: GameSpec["hearing"]) => run(base, (ctx) => { games.save(ctx, { ...spec, hearing, places: { hall: { ...at(3, 3), hearing: here } } }); });
  const view = applied(base, await heard({ faintFrom: units.ft(200) }, { fullWithin: units.m(1), faintFrom: units.m(6) })).elements.dinner;
  const saved = view?.kind === "view" ? view.props?.walkGame : undefined;
  expect(saved?.hearing).toEqual({ faintFromMm: 60_960 });
  expect(saved?.bindings.places?.hall?.hearing).toEqual({ fullWithinMm: 1000, faintFromMm: 6000 });
  await expect(heard({ fullWithin: units.m(40) }, undefined)).rejects.toThrow(/hearing: faintFromMm must be greater than fullWithinMm: raise/);
  await expect(heard(undefined, { quietest: 0 } as GameSpec["hearing"])).rejects.toThrow(/hall hearing.*quietest/);
});

it("saves a game for a crowd: several people in a role, a score and a counter each, and a key one carries for all", async () => {
  const base = kitchen();
  const crowd: GameSpec = {
    id: "crowd", name: "Crowd", level: "Upstairs", scoreEach: true, counters: [{ id: "coins", label: "Coins", each: true }],
    roles: [{ id: "runner", name: "Runner", start: at(0, 0), many: 8 }], items: [{ part: "pan", team: true }],
    rules: [{ when: { kind: "enter", place: at(3, 0), role: "runner" }, do: [{ kind: "count", counter: "coins", by: 1 }, { kind: "count", counter: "score", by: 5 }] }],
  };
  const saved = applied(base, await run(base, (ctx) => { games.save(ctx, crowd); }));
  let game: WalkGame | null = null;
  let played: WalkGameSimulation | null = null;
  await run(saved, (ctx) => {
    game = games.data(ctx, "crowd");
    played = games.simulate(ctx, "crowd", { maxSeconds: 5, people: { runner: [{ kind: "patrol", places: ["enter"] }] } });
    ctx.report("Played", true);
  });
  expect(game).toMatchObject({ scoreEach: true, counters: [{ id: "coins", each: true }], roles: [{ id: "runner", many: 8 }], items: [{ part: "pan", team: true }] });
  expect(played).toMatchObject({ score: 5, each: { "runner~1": { score: 5, coins: 1 } }, counters: [{ id: "coins", value: 1 }] });
  await expect(run(base, (ctx) => { games.save(ctx, { ...crowd, roles: [{ id: "runner", name: "Runner", start: at(0, 0), many: 8, npc: true }] }); })).rejects.toThrow("nobody can play it");
});

describe("game roles from the script's part library", () => {
  const robot = builtinPartType("builtin:avatar-robot@1")?.definition;
  if (!robot) throw new Error("missing example avatar");
  const library = { "lib.actor": { ...robot, typeName: "Library actor" }, "lib.prop": oven };
  const body = (ctx: ScriptContext, avatar = "lib.actor") => {
    games.save(ctx, { ...spec, roles: [
      { id: "chef", name: "Chef", start: at(0, 0), avatar },
      { id: "friend", name: "Friend", npc: true, start: at(1, 0), avatar },
    ] });
  };
  const save = (base: ModelState, avatar = "lib.actor") => {
    const script = defineScript({ kind: "layout", reads: { all: true, partTypes: ["lib.*"] }, parameters: {}, run(ctx) { body(ctx, avatar); } });
    return runScript(script, { slice: sliceModel(base, script.manifest.reads, [], SERVER_FEATURES, library), values: {}, scriptHash: "sha256:roles" });
  };

  it("pins the requested wearable once for two roles and keeps it when the library is absent", async () => {
    const base = kitchen();
    const result = await save(base);
    if (result.kind !== "edits") throw new Error("no edits");
    expect(result.batches.flatMap(b => b.commands).filter(c => c.type === "save_part_types")).toHaveLength(1);
    const saved = applied(base, result);
    expect(saved.elements["lib.actor"]).toMatchObject({ kind: "part_type", definition: { typeName: "Library actor" } });
    expect(saved.elements["lib.prop"]).toBeUndefined();
    const next = applied(saved, await run(saved, ctx => body(ctx)));
    const view = next.elements.dinner;
    expect(view?.kind === "view" && view.props?.walkGame?.roles.map(r => r.avatar)).toEqual(["lib.actor", "lib.actor"]);
  });

  it("refuses a prop and a library avatar outside the requested reads", async () => {
    await expect(save(kitchen(), "lib.prop")).rejects.toThrow(/isn't made to be worn/);
    await expect(run(kitchen(), ctx => body(ctx))).rejects.toThrow(/no part type "lib.actor"/);
  });
});
