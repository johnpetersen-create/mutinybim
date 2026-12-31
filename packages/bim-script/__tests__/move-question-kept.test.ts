/** @jest-environment node */
// The move engine loads on first use. What the script does with its question while that happens can't change the answer.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checks, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units, deg = (n: number) => units.of("angle", n, "deg");
/** A 100 mm box at the origin and a post whose near face is 1 m away. */
async function inRoom<T>(ask: (ctx: ScriptContext) => Promise<T>): Promise<T> {
  const m = twoLevels("questions");
  const type = (size: number[]) => ({ familyName: "Test", typeName: size.join("x"), category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 0], size }],
    symbol: [{ kind: "rect", center: [0, 0], size: size.slice(0, 2) }], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } });
  m.ok({ type: "place_part", partId: "box", typeId: "box-type", partType: type([100, 100, 100]), levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 500 });
  m.ok({ type: "place_part", partId: "post", typeId: "post-type", partType: type([100, 100, 1000]), levelId: "L1", position: { x: 1050, y: 0 }, offsetMm: 500 });
  let out: T | undefined;
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) { out = await ask(ctx); ctx.report("asked", true); } });
  await runScript(script, { slice: sliceModel(m.head, { all: true }, [], [], {}, { moveLinkInventoryComplete: true }), scriptHash: "sha256:kept", values: {} });
  if (out === undefined) throw new Error("the script did not answer");
  return out;
}

it("one question object asked three times gets three answers", async () => {
  const [shared, separate] = await inRoom(async (ctx) => {
    const one = { partId: "box", kind: "slide" as const, localAxis: [1, 0, 0] as [number, number, number], from: mm(0), to: mm(0) };
    const asked = [2000, 1500, 500].map((to) => { one.to = mm(to); return checks.move(ctx, one); });
    const fresh = [2000, 1500, 500].map((to) => checks.move(ctx, { ...one, to: mm(to) }));
    return [await Promise.all(asked), await Promise.all(fresh)];
  });
  expect(separate.map((a) => a.state)).toEqual(["blocked", "blocked", "clear"]);
  expect(shared).toEqual(separate);
});

it.each(["slide", "turn", "vehicle"] as const)("a %s keeps every part of its question, however deep the change", async (kind) => {
  const [changed, kept] = await inRoom(async (ctx) => {
    const same = () => ({ partId: "box", localAxis: [1, 0, 0], restsOn: ["post"] });
    const question = () => kind === "slide" ? { ...same(), kind, from: mm(0), to: mm(500) }
      : kind === "turn" ? { ...same(), kind, localAxis: [0, 0, 1], localPivot: [mm(0), mm(0), mm(0)], from: deg(0), to: deg(90) }
      : { kind, levelId: "L1", start: { x: mm(0), y: mm(3000), headingDeg: 0 }, segments: [{ kind: "straight", length: mm(500) }],
        vehicle: { wheelbase: mm(500), maxSteerDeg: 40, pieces: [{ id: "body", x: [mm(-100), mm(100)], y: [mm(-100), mm(100)], z: [mm(10), mm(900)] }] } };
    const before = question(), pending = checks.move(ctx, before as never);
    const spoil = (o: Record<string, unknown>): void => { for (const [k, v] of Object.entries(o)) { if (v && typeof v === "object") spoil(v as Record<string, unknown>); else o[k] = typeof v === "number" ? v + 1 : `${String(v)}-changed`; } };
    spoil(before);
    return [await pending, await checks.move(ctx, question() as never)];
  });
  expect(changed).toEqual(kept);
});

it.each([
  ["an axis with a gap in it", "localAxis", () => { const v = [1, 0, 0]; Reflect.deleteProperty(v, "1"); return v; }, (v: unknown[]) => { v[1] = 0; }],
  ["a support list with a gap in it", "restsOn", () => { const v = ["post"]; v.length = 2; return v; }, (v: unknown[]) => { v.length = 1; }],
  ["an axis read through a getter", "localAxis", () => Object.defineProperty([1, 0, 0], "1", { get: () => 0, enumerable: true, configurable: true }), (v: unknown[]) => { Object.defineProperty(v, "1", { value: 0, enumerable: true }); }],
] as const)("%s is refused, even when it is put right before the answer", async (_name, field, bad, repair) => {
  const [mended, good] = await inRoom(async (ctx) => {
    const ask = { partId: "box", kind: "slide" as const, localAxis: [1, 0, 0] as [number, number, number], from: mm(0), to: mm(500) };
    const value = bad(), pending = checks.move(ctx, { ...ask, [field]: value });
    repair(value);
    return [await pending, await checks.move(ctx, ask)];
  });
  expect([mended.state, good.state]).toEqual(["not-proven", "clear"]);
});

it("asks a value only once, so one that answers differently the second time can't split the question", async () => {
  const [answer, again] = await inRoom(async (ctx) => {
    let looks = 0;
    const axis = new Proxy([1, 0, 0], { getOwnPropertyDescriptor(target, key) {
      if (key === "0") looks += 1;
      const field = Reflect.getOwnPropertyDescriptor(target, key);
      return field && key === "0" && looks > 1 ? { ...field, value: -1 } : field;
    } });
    const ask = { partId: "box", kind: "slide" as const, localAxis: axis as [number, number, number], from: mm(0), to: mm(2000) };
    return [await checks.move(ctx, ask), looks];
  });
  expect([answer.state, again]).toEqual(["blocked", 1]);
});

it("does not share a vehicle conversion's mapped arrays with the caller", async () => {
  const [answer, expected, short] = await inRoom(async (ctx) => {
    const question = (length: number) => ({ kind: "vehicle" as const, levelId: "L1", partId: undefined,
      start: { x: mm(0), y: mm(3000), headingDeg: 0 }, segments: [{ kind: "straight" as const, length: mm(length) }],
      vehicle: { wheelbase: mm(500), maxSteerDeg: 40, pieces: [{ id: "body", x: [mm(-100), mm(100)] as const, y: [mm(-100), mm(100)] as const, z: [mm(10), mm(900)] as const }] },
      obstacles: [{ kind: "post" as const, id: "road-post", at: { x: mm(1000), y: mm(3000) }, radius: mm(100), z: [mm(0), mm(1000)] as const }] });
    const spec = question(2000);
    const captured: { segments?: { lengthMm: number }[] } = {};
    const segments = new Proxy(spec.segments, { get(target, key, receiver) {
      if (key === "map") return (convert: (s: typeof target[number]) => { lengthMm: number }) => (captured.segments = target.map(convert));
      return Reflect.get(target, key, receiver);
    } });
    const pending = checks.move(ctx, { ...spec, segments });
    const first = captured.segments?.[0];
    if (first) first.lengthMm = 500;
    return [await pending, await checks.move(ctx, question(2000)), await checks.move(ctx, question(500))];
  });
  expect([expected.state, short.state]).toEqual(["blocked", "clear"]);
  expect(answer).toEqual(expected);
});

it("does not lose a colliding obstacle to a stateful iterator", async () => {
  const result = await inRoom(async (ctx) => {
    const spec = { kind: "vehicle" as const, levelId: "L1",
      start: { x: mm(0), y: mm(3000), headingDeg: 0 },
      segments: [{ kind: "straight" as const, length: mm(2000) }],
      vehicle: { wheelbase: mm(500), maxSteerDeg: 40, pieces: [{ id: "body", x: [mm(-100), mm(100)] as const, y: [mm(-100), mm(100)] as const, z: [mm(10), mm(900)] as const }] },
      obstacles: [{ kind: "post" as const, id: "road-post", at: { x: mm(1000), y: mm(3000) }, radius: mm(100), z: [mm(0), mm(1000)] as const }] };
    let reads = 0;
    const obstacleList = new Proxy(spec.obstacles, { get(target, key, receiver) {
      if (key === Symbol.iterator) return ++reads === 1 ? target[Symbol.iterator].bind(target) : [][Symbol.iterator].bind([]);
      return Reflect.get(target, key, receiver);
    } });
    const answer = await checks.move(ctx, { ...spec, obstacles: obstacleList });
    const ordinary = await checks.move(ctx, spec);
    expect(reads).toBe(0);
    const hidden = Object.defineProperty([...spec.obstacles], Symbol.iterator, { value: function* () {} });
    await expect(checks.move(ctx, { ...spec, obstacles: hidden })).rejects.toThrow(/plain data/);
    const accessor = Object.defineProperty([...spec.obstacles], "0", { enumerable: true, get() { throw new Error("must not read an accessor"); } });
    await expect(checks.move(ctx, { ...spec, obstacles: accessor })).rejects.toThrow(/plain data/);
    expect((await checks.move(ctx, { ...spec, partId: undefined, obstacles: undefined })).state).toBe("clear");
    return [answer, ordinary];
  });
  expect(result.map(a => a.state)).toEqual(["blocked", "blocked"]);
});
