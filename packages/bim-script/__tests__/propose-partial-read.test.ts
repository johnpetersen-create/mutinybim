/** @jest-environment node */
import { runInNewContext } from "node:vm";
import { API, ModuleKind, ScriptTarget } from "@typescript/native/sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type ProposerAnswer } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";
import * as kit from "../src";

installFirstPartyAddOns();
const FT = 304.8;
const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const outline = [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }, { x: 40 * FT, y: 30 * FT }, { x: 0, y: 30 * FT }];

/** A 40 by 30 ft room with a door in the south wall and one in the north wall. */
function diningRoom(number = "101"): ModelState {
  let model: ModelState = { modelId: "dining", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: unknown[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...outline.map((start, i) => ({ type: "create_element", elementId: `w${i}`, levelId: "L1", kind: "wall", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start, end: outline[(i + 1) % 4] } })),
    { type: "create_hosted", elementId: "d0", kind: "opening", openingType: "door", hostId: "w0", s: 20 * FT, side: 1, size: { widthMm: 6 * FT, heightMm: 2100 } },
    { type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w2", s: 20 * FT, side: 1, size: { widthMm: 6 * FT, heightMm: 2100 } },
    { type: "add_architecture", levelId: "L1", walls: [], openings: [], casework: [], rooms: [{ roomId: "dining", number, name: "Dining", outline }] },
  ];
  for (const command of commands) {
    const done = withFeatures(() => executeCommand(model, command as Command));
    if (!done.ok) throw new Error(`${(command as Command).type}: ${done.error.message}`);
    model = done.model;
  }
  return model;
}

async function propose(reads: ScriptReads, body: (ctx: ScriptContext) => ProposerAnswer, model = diningRoom()): Promise<ProposerAnswer> {
  let answer: ProposerAnswer | undefined;
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => { answer = body(ctx); ctx.report("Proposal", answer.summary); } });
  await withFeatures(() => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:propose" }));
  if (!answer) throw new Error("no answer");
  return answer;
}
const outlets = (ctx: ScriptContext, roomId = "dining") => ctx.propose("electrical.receptacles", { typeId: "builtin:duplex-receptacle@1", roomIds: [roomId], options: { mode: "density", preset: "heavy" } });

describe("proposing in a room the script was only partly given", () => {
  it("is refused, naming what to read, instead of passing with outlets in the doorways", async () => {
    await expect(propose({ levels: true, kinds: ["room"] }, (ctx) => outlets(ctx))).rejects.toThrow(/"wall", "opening", "component", "part", "part_type".*reads\.kinds/);
  });

  it("answers the same from a read that names those kinds as from the whole model", async () => {
    const whole = await propose({ all: true }, (ctx) => outlets(ctx));
    const named = await propose({ levels: true, kinds: ["room", "wall", "opening", "component", "part", "part_type"] }, (ctx) => outlets(ctx));
    expect(whole.passes).toBe(true);
    expect(named).toEqual(whole);
  });

  it("answers for a room the script drew itself, once it reads those kinds", async () => {
    const answer = await propose({ levels: true, kinds: ["wall", "opening", "component", "part", "part_type"] }, (ctx) => {
      const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      return outlets(ctx, building.room(ctx, { level: "L1", number: "201", name: "Office", outline: [at(100, 0), at(120, 0), at(120, 20), at(100, 20)] }));
    });
    expect(answer.ghosts.length).toBeGreaterThan(0);
  });

  it("refuses cleanouts on a drain without the fittings and parts that already serve it", async () => {
    let model = diningRoom();
    const routed = withFeatures(() => executeCommand(model, { type: "route_run", idPrefix: "san", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 100, material: "pvc" }, system: { id: "san", kind: "sanitary", name: "Sanitary" }, elevationMm: -500, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 60000, y: 0 }] } as unknown as Command));
    if (!routed.ok) throw new Error(routed.error.message);
    model = routed.model;
    const drain = Object.values(model.elements).find((e) => e.kind === "run_segment")?.id ?? "";
    const cleanouts = (ctx: ScriptContext) => ctx.propose("plumbing.cleanouts", { typeId: "builtin:plumbing-cleanout-inline@1", roomIds: [drain] });
    await expect(propose({ levels: true, kinds: ["run_segment", "mep_system"] }, cleanouts, model)).rejects.toThrow(/"run_fitting", "part".*reads\.kinds/);
    const named = await propose({ levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "service_catalog"] }, cleanouts, model);
    expect(named.ghosts.length).toBeGreaterThan(0);
    expect(named).toEqual(await propose({ all: true }, cleanouts, model));
  });

  it("doesn't propose a cleanout where the model already has one, or run without being given it", async () => {
    let model = diningRoom();
    const apply = (command: unknown) => {
      const done = withFeatures(() => executeCommand(model, command as Command));
      if (!done.ok) throw new Error(done.error.message);
      model = done.model;
    };
    apply({ type: "route_run", idPrefix: "san", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 100, material: "pvc" }, system: { id: "san", kind: "sanitary", name: "Sanitary" }, elevationMm: -500, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 60000, y: 0 }] });
    const place = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { ctx.report("Placed", kit.plumbing.proposeCleanouts(ctx, { apply: true }).notes.join("; ")); } });
    const placed = await withFeatures(() => runScript(place, { slice: sliceModel(model, place.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:place" }));
    if (placed.kind !== "edits") throw new Error("no cleanout was placed");
    for (const batch of placed.batches) apply(batch);
    const drains = Object.values(model.elements).filter((e) => e.kind === "run_segment").map((e) => e.id);
    const again = (ctx: ScriptContext) => ctx.propose("plumbing.cleanouts", { typeId: "builtin:plumbing-cleanout-inline@1", roomIds: drains });
    const kinds = ["run_segment", "run_fitting", "part", "part_type", "mep_system", "service_catalog"];
    expect((await propose({ levels: true, kinds }, again, model)).ghosts).toEqual([]);
    await expect(propose({ levels: true, kinds: kinds.filter((k) => k !== "part") }, again, model)).rejects.toThrow(/"part".*reads\.kinds/);
  });

  it("is refused for a room the script drew over walls and doors it wasn't given", async () => {
    const draw = (ctx: ScriptContext) => {
      const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      return outlets(ctx, building.room(ctx, { level: "L1", number: "201", name: "Office", outline: [at(0, 0), at(40, 0), at(40, 30), at(0, 30)] }));
    };
    await expect(propose({ levels: true }, draw)).rejects.toThrow(/"wall", "opening".*reads\.kinds/);
    const spots = async (reads: ScriptReads) => (await propose(reads, draw)).ghosts.map((g) => g.position);
    expect(await spots({ levels: true, kinds: ["wall", "opening", "component", "part", "part_type"] })).toEqual(await spots({ all: true }));
  });

  const OBSTACLES = ["wall", "opening", "component", "part", "part_type"];
  const ownAndDining = (ctx: ScriptContext) => {
    const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const own = building.room(ctx, { level: "L1", number: "201", name: "Office", outline: [at(100, 0), at(120, 0), at(120, 20), at(100, 20)] });
    return ctx.propose("electrical.receptacles", { typeId: "builtin:duplex-receptacle@1", roomIds: [own, "dining"], options: { mode: "density", preset: "heavy" } });
  };

  it("is refused when one of the rooms it names wasn't read, beside one it drew", async () => {
    await expect(propose({ levels: true, kinds: OBSTACLES }, ownAndDining)).rejects.toThrow(/dining.*reads\.ids/);
    const whole = await propose({ all: true }, ownAndDining);
    expect(whole.ghosts.some((g) => g.roomId === "dining")).toBe(true);
    const named = await propose({ levels: true, kinds: OBSTACLES, ids: ["dining"] }, ownAndDining);
    expect(named.ghosts.map((g) => g.position)).toEqual(whole.ghosts.map((g) => g.position));
  });

  it("is refused for a room the model doesn't have, even from the whole model", async () => {
    await expect(propose({ all: true }, (ctx) => outlets(ctx, "no-such-room"))).rejects.toThrow(/no-such-room: the model has no such element/);
  });

  const inRooms = (roomIds: readonly string[]) => (ctx: ScriptContext) => ctx.propose("electrical.receptacles", { typeId: "builtin:duplex-receptacle@1", roomIds, options: { mode: "density", preset: "heavy" } });

  it("is refused when it names something that isn't a room, instead of leaving it out", async () => {
    await expect(propose({ all: true }, inRooms(["dining", "w0"]))).rejects.toThrow(/w0 is a wall, not a room/);
    await expect(propose({ all: true }, inRooms(["w0", "d0"]))).rejects.toThrow(/w0 is a wall, not a room; d0 is an opening, not a room/);
  });

  it("proposes once for a room named twice", async () => {
    const whole = await propose({ all: true }, inRooms(["dining"]));
    expect(await propose({ all: true }, inRooms(["dining", "dining"]))).toEqual(whole);
    expect(new Set(whole.ghosts.map((g) => g.key)).size).toBe(whole.ghosts.length);
  });

  it("proposes for the list it checked, even one that reads differently a second time", async () => {
    let looks = 0;
    const changing = new Proxy(["dining"], {
      get: (list, key, self) => (key === Symbol.iterator ? () => (++looks === 1 ? list : ["dining", "w0"])[Symbol.iterator]() : Reflect.get(list, key, self) as unknown),
    });
    expect(await propose({ all: true }, inRooms(changing))).toEqual(await propose({ all: true }, inRooms(["dining"])));
    expect(looks).toBe(1);
  });

  it.each([
    ["a list", ["dining"]],
    ["null", null],
    ["undefined", undefined],
    ["number", 101],
    ["object", { toString: () => "dining" }],
    ["empty", ""],
  ])("is refused when one of the ids it names is %s, instead of leaving it out or counting it twice", async (word, id) => {
    await expect(propose({ all: true }, inRooms(["dining", id as string]))).rejects.toThrow(new RegExp(`list of element ids, and one of them is ${word}`));
  });

  it("is refused for one id given in place of a list", async () => {
    await expect(propose({ all: true }, inRooms("dining" as unknown as readonly string[]))).rejects.toThrow(/roomIds needs to be a list of element ids/);
  });

  it.each(["constructor", "toString", "__proto__"])("is refused for %s, which every object has and no model does", async (id) => {
    await expect(propose({ all: true }, inRooms(["dining", id]))).rejects.toThrow(new RegExp(`${id}: the model has no such element`));
  });

  it("refuses cleanouts when it names anything but a level drain", async () => {
    let model = diningRoom();
    for (const [id, system, points] of [["san", "sanitary", [{ x: 0, y: 0 }, { x: 60000, y: 0 }]], ["cw", "domestic_cold_water", [{ x: 0, y: 9000 }, { x: 6000, y: 9000 }]]] as const) {
      const done = withFeatures(() => executeCommand(model, { type: "route_run", idPrefix: id, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 100, material: "pvc" }, system: { id, kind: system, name: id }, elevationMm: -500, ...(id === "san" ? { slopeInPerFt: 0.25 } : {}), points } as unknown as Command));
      if (!done.ok) throw new Error(done.error.message);
      model = done.model;
    }
    const pipe = (systemId: string) => Object.values(model.elements).find((e) => e.kind === "run_segment" && e.systemId === systemId)?.id ?? "";
    const on = (roomIds: readonly string[]) => (ctx: ScriptContext) => ctx.propose("plumbing.cleanouts", { typeId: "builtin:plumbing-cleanout-inline@1", roomIds });
    const drain = await propose({ all: true }, on([pipe("san")]), model);
    expect(drain.ghosts.length).toBeGreaterThan(0);
    expect(await propose({ all: true }, on([pipe("san"), pipe("san")]), model)).toEqual(drain);
    await expect(propose({ all: true }, on([pipe("san"), "w0"]), model)).rejects.toThrow(/w0 is a wall, not a drain pipe/);
    await expect(propose({ all: true }, on([pipe("san"), pipe("cw")]), model)).rejects.toThrow(/isn't a drain pipe/);
  });

  it("lets every example that proposes outlets or cleanouts run in a model that already has rooms, with the answer the whole model gives", async () => {
    const examples = [...kit.KIT_ENTRIES, ...kit.KIT_RECIPES].filter((e) => /ctx\.propose\(|plumbing\.proposeCleanouts\(/.test(e.example));
    expect(examples.length).toBeGreaterThanOrEqual(8);
    const model = diningRoom("301");
    const api = new API();
    try {
      for (const e of examples) {
        const js = api.transpileModule(e.example, { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.CommonJS } }).outputText;
        const slot: { default?: kit.ScriptDefinition } = {};
        runInNewContext(`const require = () => __kit;\nconst exports = __exports;\n${js}`, { __kit: kit, __exports: slot });
        const script = slot.default;
        if (!script) throw new Error(`${e.name} has no script`);
        const run = (reads: ScriptReads) => withFeatures(() => runScript(script, { slice: sliceModel(model, reads, [], SERVER_FEATURES), values: kit.resolveValues(script.manifest), scriptHash: "sha256:example" }));
        const own = await run(script.manifest.reads);
        const whole = await run({ all: true });
        if (own.kind !== "edits" || whole.kind !== "edits") throw new Error(`${e.name} made no edits`);
        expect([e.name, own.batches]).toEqual([e.name, whole.batches]);
        expect([e.name, kit.checkScriptOutput(model, own, { features: SERVER_FEATURES, pictures: false }).ok]).toEqual([e.name, true]);
      }
    } finally {
      api.close();
    }
  }, 120_000);
});
