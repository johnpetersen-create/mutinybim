/**
 * @jest-environment node
 *
 * `effects`: a script asks what a breaker feeds and what happens when it is
 * switched off, gets the answer a walk gives, and is told in words when the
 * model doesn't say.
 */
import {
  asRevision, bindWalkGame, DEFAULT_SETTINGS, effectLinksOf, EffectRun, exampleFoldingLeaves, executeCommand, PartPlay, WalkGamePlay, walkGameSchema, withUpgradePolicy,
  type Command, type ModelState, type UseEvent, type WalkGame,
} from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, effects, games, runScript, ScriptReadError, ScriptRunError, sliceModel, units, use, type EffectStep, type ScriptContext } from "../src";
import example from "../examples/wired-room";

const empty = (): ModelState => ({ modelId: "effects", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void, reads: { all: true } | { levels: true } = { all: true }) {
  const slice = { ...sliceModel(model, reads), features: [...SERVER_FEATURES] };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  return runScript(script, { slice, values: {}, scriptHash: "sha256:effects" });
}

async function room(): Promise<ModelState> {
  const slice = { ...sliceModel(empty(), { all: true }), features: [...SERVER_FEATURES] };
  const out = await runScript(example, { slice, values: {}, scriptHash: "sha256:wired-room" });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  return withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, empty()));
}

const edited = (model: ModelState, command: Command): ModelState => withUpgradePolicy(() => true, () => {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
});

const byMark = (model: ModelState, mark: string) => {
  const part = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === mark);
  if (!part) throw new Error(`no ${mark}`);
  return part.id;
};

describe("effects", () => {
  it("says what a circuit feeds and what a switch changes", async () => {
    const model = await room();
    const [panel, wallSwitch] = [byMark(model, "LP-1"), byMark(model, "S-1")];
    await run(model, (ctx) => {
      expect(effects.feeds(ctx, { part: panel, position: 1 }).map((p) => p.mark).sort()).toEqual(["L-1", "L-2"]);
      expect(effects.handles(ctx, panel).map((h) => [h.name, h.note])).toEqual([["Circuit 1", "Room lights"], ["Circuit 3", "Power door"]]);
      const off = effects.simulate(ctx, [{ part: wallSwitch, turn: "off" }]);
      expect(off.changed.map((p) => [p.mark, p.running, p.supplied, p.because])).toEqual([["L-1", false, true, ["Switch S-1"]], ["L-2", false, true, ["Switch S-1"]]]);
      // Turned off and on again, nothing ends up different.
      expect(effects.simulate(ctx, [{ part: panel, position: 1, turn: "off" }, { part: panel, position: 1, turn: "on" }]).changed).toEqual([]);
    });
  });

  it.each([
    ["a part the model doesn't have", { part: "nope", turn: "off" }, /step 1: no placed part "nope"/],
    ["a circuit the panel doesn't have", { part: "LP-1", position: 9, turn: "off" }, /nothing at position 9.*Circuit 1 \(position 1\)/],
    ["a panel with no main", { part: "LP-1", turn: "off" }, /no main or switch; name a position/],
    ["a part that turns nothing", { part: "L-1", turn: "off" }, /nothing on L-1 turns anything on or off/],
    ["a turn that is neither", { part: "S-1", turn: "half" as "off" }, /"on" or "off"/],
  ] satisfies [string, EffectStep, RegExp][])("explains %s", async (_why, step, message) => {
    const model = await room();
    const part = typeof step.part === "string" && step.part !== "nope" ? byMark(model, step.part) : step.part;
    await run(model, (ctx) => {
      let thrown: unknown;
      try { effects.simulate(ctx, [{ ...step, part }]); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(ScriptRunError);
      expect(String(thrown)).toMatch(message);
    });
  });

  it("plays it as a walk does: a breaker stops the door, and a light follows the door", async () => {
    const model = await room();
    const [panel, door, light] = [byMark(model, "LP-1"), byMark(model, "D-1"), byMark(model, "L-3")];
    await run(model, (ctx) => {
      expect(use.list(ctx, panel).map((u) => [u.use, u.name, u.states, u.turns])).toEqual([
        ["electrical:way:wired-lights", "Circuit 1, Room lights", ["On", "Off"], "LP-1-1"], ["electrical:way:wired-door", "Circuit 3, Power door", ["On", "Off"], "LP-1-3"],
      ]);
      expect(use.list(ctx, door)).toMatchObject([{ use: "slide", needsSupply: true }]);
      const off = { element: panel, use: "electrical:way:wired-door", to: "Off" };
      expect(use.play(ctx, [off, { element: door }])).toMatchObject({ events: [{ element: panel, state: "Off" }], stopped: [{ step: 2, element: door, use: "slide", why: "No power: LP-1-3" }] });
      expect(effects.simulate(ctx, []).changed).toEqual([]);
      expect(use.play(ctx, [{ element: door }]).stopped).toEqual([]);
      expect(effects.handles(ctx, door)).toMatchObject([{ name: "Power door" }]);
      expect(effects.feeds(ctx, { part: door, use: "slide" }).map((p) => p.part)).toEqual([light]);
    });
  });

  it("saves what follows what, and says why it can't", async () => {
    const model = await room();
    const [panel, light] = [byMark(model, "LP-1"), byMark(model, "L-1")];
    await run(model, (ctx) => {
      expect(() => use.follow(ctx, light, light)).toThrow(/can't follow itself/);
      expect(() => use.follow(ctx, light, { element: panel, use: "a", position: 1 })).toThrow(/not both/);
      use.follow(ctx, light, { element: panel, position: 3 });
      expect(effects.feeds(ctx, { part: panel, position: 3 }).map((p) => p.mark).sort()).toEqual(["D-1", "L-1"]);
      // L-3 follows whether the door is open, and a door without power stays as it is.
      use.follow(ctx, light, null);
      expect(effects.feeds(ctx, { part: panel, position: 3 }).map((p) => p.mark).sort()).toEqual(["D-1"]);
    });
  });

  it("won't answer from part of a model, where a missing link would read as no link", async () => {
    await run(await room(), (ctx) => expect(() => effects.handles(ctx)).toThrow(ScriptReadError), { levels: true });
  });
});

describe("a game on what is wired", () => {
  const LIGHTS = "electrical:way:wired-lights";
  const DOOR = "electrical:way:wired-door";
  const parsed = (rules: WalkGame["rules"], parts: Record<string, string>, more: object = {}) => walkGameSchema.parse({
    version: 1, title: "Wired", roles: [{ id: "me", name: "Me", start: "start" }],
    bindings: { parts, places: { start: { x: 0, y: 0 } } }, counters: [{ id: "n", name: "Heard" }], rules, ...more,
  });
  const heardAs = (id: string, when: object) => ({ id, when: [when], do: [{ kind: "count", counter: "n", by: 1 }] }) as NonNullable<WalkGame["rules"]>[number];

  /** One person's walk with a game on, wired as a viewer wires it. */
  function walk(model: ModelState, game: WalkGame) {
    const { uses, graph } = effectLinksOf(model.elements);
    const run = new EffectRun(graph);
    const events: UseEvent[] = [];
    const parts = new PartPlay((id) => {
      const el = model.elements[id];
      const type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
      return el?.kind === "part" && type?.kind === "part_type" ? { definition: type.definition, values: el.values, uses: uses.usesOf(id) } : null;
    }, () => uses.ids(), (event) => { events.push(event); play.heard(event, "me"); });
    parts.connect(run);
    const play: WalkGamePlay = new WalkGamePlay(game, bindWalkGame(game, model.elements), { parts, people: ["me"] });
    play.step(0.1);
    return { run, parts, play, events, heard: () => play.status().rules.map((r) => [r.id, r.fired]) };
  }

  it("puts the lights out by a rule, as someone at the panel would", async () => {
    const model = await room();
    const panel = byMark(model, "LP-1");
    const out = parsed([{ id: "out", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "set", part: "panel", interaction: LIGHTS, state: "Off" }, { kind: "say", text: "Lights out" }] }], { panel });
    const { run: links, play } = walk(model, out);
    const lit = () => ["L-1", "L-2", "L-3"].map((mark) => links.isSupplied(byMark(model, mark)));
    expect(lit()).toEqual([true, true, true]);
    play.step(2);
    expect(lit()).toEqual([false, false, true]);

    await run(model, (ctx) => {
      const id = games.save(ctx, {
        name: "Lights out", level: "Wired room", roles: [{ id: "me", name: "Me", start: { x: units.m(1), y: units.m(1) } }],
        rules: [{ when: { kind: "timer", seconds: 2 }, do: { kind: "set", part: panel, interaction: LIGHTS, state: "Off" } }],
      });
      expect(games.simulate(ctx, id, { maxSeconds: 5 }).log.filter((e) => e.type === "state")).toMatchObject([{ partId: panel, interaction: LIGHTS, state: "Off" }]);
      expect(() => games.save(ctx, {
        name: "No such circuit", level: "Wired room", roles: [{ id: "me", name: "Me", start: { x: units.m(1), y: units.m(1) } }],
        rules: [{ when: { kind: "timer", seconds: 2 }, do: { kind: "set", part: panel, interaction: "ckt_9", state: "Off" } }],
      })).toThrow(new RegExp(`no interaction "ckt_9". It has: ${LIGHTS}, ${DOOR}`));
    });
  });

  it("hears a breaker, a thermostat and a door without power once each", async () => {
    const { positions: _parked, interactions: _none, ...plain } = exampleFoldingLeaves();
    const start = await room();
    const level = Object.values(start.elements).find((el) => el.kind === "level");
    const model = edited(start, { type: "place_part", partId: "dial", typeId: "dial-type", partType: { ...plain, familyName: "Wall thermostat" }, levelId: level?.id ?? "", position: { x: 3000, y: 4900 } });
    const [panel, door] = [byMark(model, "LP-1"), byMark(model, "D-1")];
    const { parts, play, events, heard } = walk(model, parsed([
      heardAs("breaker", { kind: "state", part: "panel", interaction: DOOR, state: "Off" }),
      heardAs("dial", { kind: "reading", part: "dial", interaction: "thermostat", atLeast: 73 }),
      heardAs("tried", { kind: "used", part: "door", state: "Shut" }),
      heardAs("opened", { kind: "state", part: "door", interaction: "slide", state: "Open" }),
    ], { panel, door, dial: "dial" }, { objectives: [{ id: "in", label: "Use the door", role: "me", kind: "use", part: "door", interaction: "slide" }] }));

    expect([parts.use(panel, DOOR), parts.use("dial", "thermostat"), parts.use(door, "slide")]).toEqual([true, true, false]);
    expect(heard()).toEqual([["breaker", 1], ["dial", 1], ["tried", 1], ["opened", 0]]);
    expect(events.at(-1)).toEqual({ element: door, use: "slide", value: 0, state: "Shut", cause: "used", still: true, without: "No power" });
    // Trying it isn't doing it, and a rule or an NPC is told why it can't.
    expect(play.status().objectives[0]?.state).toBe("open");
    expect(parts.send(door, "slide", "Open")).toBe("No power");
    parts.use(panel, DOOR);
    parts.use(door, "slide");
    expect(heard()).toEqual([["breaker", 1], ["dial", 1], ["tried", 1], ["opened", 1]]);
    expect(play.status().objectives[0]?.state).toBe("done");
  });
});
