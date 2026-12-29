/** @jest-environment node */
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";
import { pastHost } from "../src/cast-in";
import { boxConvex, prismConvex } from "../src/geometry/convex";

type Box = readonly [size: readonly [number, number, number], base?: number];

/** A part of upright boxes round its insertion, each `[x, y, height]` from its base up. */
function place(m: Model, id: string, boxes: readonly Box[], at: { x: number; y: number }, offsetMm = 0): void {
  const geometry = boxes.map(([[x, y, z], base = 0]) => ({ kind: "box", center: [0, 0, base + z / 2], size: [x, y, z] })) as unknown as PartTypeDefinition["geometry"];
  m.ok({
    type: "place_part", partId: id, typeId: `type-${id}`, levelId: "lvl-1", mark: id, position: at, offsetMm, rotationDeg: 0,
    partType: {
      familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry,
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    },
  } as Command);
}

const HERE = { x: 5 * FT, y: 5 * FT };
/** A 24 in. pier 4 ft high, and an 18 in. cage in it. */
function pier(cageHeight = 42 * IN, cageBase = 3 * IN): Model {
  const m = new Model();
  place(m, "pier", [[[24 * IN, 24 * IN, 48 * IN]]], HERE);
  place(m, "cage", [[[18 * IN, 18 * IN, cageHeight]]], HERE, cageBase);
  return m;
}
const castIn = (hostId: string | null, partIds = ["cage"]): Command => ({ type: "set_cast_in", partIds, hostId });
const found = (m: Model) => engineFor(m.head).check({ config: config() })
  .filter((f) => f.rule.startsWith("clash-") || f.rule === "cast-in-host")
  .map((f) => ({ rule: f.rule, ids: [...f.elementIds].sort(), message: f.message }));

describe("a cage cast into its pier (#274)", () => {
  it("is a clash until the pier is named as its host, and again once that is taken off", () => {
    const m = pier();
    expect(found(m)).toMatchObject([{ rule: "clash-hard", ids: ["cage", "pier"] }]);
    expect(m.ok(castIn("pier"))).toEqual(["cage"]);
    expect(found(m)).toEqual([]);
    m.ok(castIn(null));
    expect(found(m)).toMatchObject([{ rule: "clash-hard" }]);
  });

  it("is reported once, with how far, when it comes out of the pier by more than the tolerance", () => {
    // 3 in. up and 51 in. long: 6 in. out of the top of a 48 in. pier.
    const m = pier(51 * IN);
    m.ok(castIn("pier"));
    expect(found(m)).toEqual([{ rule: "cast-in-host", ids: ["cage", "pier"], message: expect.stringMatching(/cage stands 0'-6" out of pier/) }]);
    const tol = config().tolerance_in * IN;
    const [just, past] = [pier(45 * IN + tol * 0.9), pier(45 * IN + tol * 1.5)];
    for (const model of [just, past]) model.ok(castIn("pier"));
    expect(found(just)).toEqual([]);
    expect(found(past)).toMatchObject([{ rule: "cast-in-host" }]);
  });

  it("still clashes with a duct, with another pier and with another cage", () => {
    const m = pier();
    m.ok(castIn("pier"));
    place(m, "pier-2", [[[4 * IN, 24 * IN, 48 * IN]]], { x: HERE.x + 8 * IN, y: HERE.y });
    m.duct("sa", SUPPLY, [[0, 5], [10, 5]], 2);
    const pairs = found(m).filter((f) => f.rule === "clash-hard").map((f) => f.ids.join(" "));
    expect(pairs).toEqual(expect.arrayContaining(["cage pier-2", "cage sa-s1", "pier sa-s1"]));
    expect(pairs).not.toContain("cage pier");
  });

  it("says so when it stands beside the pier it names, or the pier is gone", () => {
    const m = pier();
    m.ok(castIn("pier"));
    m.ok({ type: "move_elements", ids: ["cage"], delta: { x: 10 * FT, y: 0 } });
    expect(found(m)).toMatchObject([{ rule: "cast-in-host", message: expect.stringContaining("none of it stands in it") }]);
    m.ok({ type: "delete_elements", ids: ["pier"], policy: "disconnect" });
    expect(found(m)).toMatchObject([{ rule: "cast-in-host", ids: ["cage"], message: expect.stringContaining("which is gone") }]);
    m.ok(castIn(null));
    expect(found(m)).toEqual([]);
  });

  it("goes back to the clash rules when its own rule is off", () => {
    const m = pier(51 * IN);
    m.ok(castIn("pier"));
    const off = engineFor(m.head).check({ config: { ...config(), disabled_rules: ["cast-in-host"] } }).filter((f) => f.elementIds.includes("cage"));
    expect(off).toMatchObject([{ rule: "clash-hard" }]);
  });

  it("refuses a host that can't hold it, whole, and leaves the model as it was", () => {
    const m = pier();
    place(m, "cage-2", [[[2 * IN, 2 * IN, 6 * IN]]], HERE);
    m.placeDiffuser("diff", { x: 0, y: 0 });
    m.duct("sa", SUPPLY, [[0, 12], [10, 12]], 8);
    const before = m.head;
    expect(typeof m.try(castIn("missing"))).toBe("string");
    expect(m.try(castIn("cage"))).toMatch(/into itself/);
    expect(m.try(castIn("sa-s1"))).toMatch(/Nothing can be cast into run_segment/);
    expect(m.try(castIn("diff"))).toMatch(/service connectors/);
    // The second of two is refused, so the first isn't written either.
    expect(m.try(castIn("pier", ["cage", "diff"]))).toMatch(/service connectors/);
    expect(m.head).toBe(before);
    m.ok(castIn("pier"));
    expect(m.try(castIn("cage", ["cage-2"]))).toMatch(/itself cast into pier/);
    expect(m.try(castIn("cage-2", ["pier"]))).toMatch(/cage is cast into pier/);
  });

  it("copies with its pier, and names no pier when copied alone", () => {
    const m = pier();
    m.ok(castIn("pier"));
    m.ok({ type: "copy_elements", ids: ["pier", "cage"], newIds: ["pier-b", "cage-b"], delta: { x: 10 * FT, y: 0 } } as Command);
    m.ok({ type: "copy_elements", ids: ["cage"], newIds: ["cage-c"], delta: { x: 20 * FT, y: 0 } } as Command);
    expect(m.head.elements["cage-b"]).toMatchObject({ castInId: "pier-b" });
    expect(m.head.elements["cage-c"]).not.toHaveProperty("castInId");
    expect(found(m)).toEqual([]);
  });
});

describe("what stands out of a host of several solids", () => {
  const box = (x0: number, x1: number, z0 = 0, z1 = 100) => boxConvex({ min: { x: x0, y: 0, z: z0 }, max: { x: x1, y: 100, z: z1 } });
  const bar = (x0: number, x1: number) => boxConvex({ min: { x: x0, y: 40, z: 40 }, max: { x: x1, y: 60, z: 60 } });
  it("does not let faceting of a distant curved piece hide a 5 mm projection through a flat face", () => {
    const host = [box(0, 100), { ...box(300, 400), facetMm: 10 }];
    expect(pastHost([bar(10, 105)], host, 1)?.mm).toBeCloseTo(5, 5);
    expect(pastHost([bar(10, 101)], host, 1)).toBeNull();
  });
  it("counts two lifts as one, and a hole between them as outside", () => {
    expect(pastHost([bar(10, 190)], [box(0, 100), box(100, 200)], 1)).toBeNull();
    // 30 mm between them: the middle of it is 15 mm from either.
    expect(pastHost([bar(10, 190)], [box(0, 80), box(110, 200)], 1)?.mm).toBeGreaterThan(0);
    expect(pastHost([bar(10, 230)], [box(0, 100), box(100, 200)], 1)).toMatchObject({ mm: 30, whollyOut: false });
    expect(pastHost([bar(300, 400)], [box(0, 100)], 1)).toMatchObject({ mm: 300, whollyOut: true });
  });
  it("measures to a sloping side", () => {
    const wedge = prismConvex([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: 200 }], 0, 100);
    expect(pastHost([bar(10, 100)], [wedge], 1)).toBeNull();
    expect(pastHost([bar(10, 180)], [wedge], 1)?.mm).toBeCloseTo(40 / Math.SQRT2, 3);
  });
});
