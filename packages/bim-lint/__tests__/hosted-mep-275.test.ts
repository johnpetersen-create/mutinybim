/**
 * @jest-environment node
 *
 * #275: a sleeve cast into a wall or slab, what goes through it, and parts joined into a run, against real clashes.
 *
 * A sleeve is a clash with its wall until it says it is cast into it (`set_cast_in`). Then it has to come out at both
 * faces, and a pipe or damper wholly in its bore meets no wall. Nothing is let off by its category or its name.
 */
import { insertPartOnRun, withUpgradePolicy, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { lintEdit } from "../src/block";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";

const WATER = { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" } as const;
const THICK = 8 * IN;

const base = { typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } } as const;
const circle = (id: string, radius: number) => ({
  id, name: id, plane: "base", points: [{ id: `${id}_c`, u: 0, v: 0 }],
  entities: [{ kind: "circle", id: `${id}_loop`, center: `${id}_c`, radius }], constraints: [{ kind: "fix", point: `${id}_c`, u: 0, v: 0 }],
});
/** A tube round its insertion, its bore along its own height. */
const tube = (outer: number, inner: number, length: number) => ({
  ...base, familyName: "Tube", typeName: `${outer} x ${inner} x ${length}`, category: "generic", geometry: [],
  model: {
    id: "tube", referencePlanes: [], planDisplay: "model", types: [], sketches: [circle("outer", outer / 2), circle("inner", inner / 2)],
    features: [
      { kind: "extrude", id: "stock", name: "Stock", operation: "join", sketch: "outer", start: -length / 2, end: length / 2 },
      { kind: "extrude", id: "cut", name: "Cut", operation: "cut", sketch: "inner", start: -length / 2 - 1, end: length / 2 + 1 },
    ],
  },
}) as unknown as PartTypeDefinition;
const box = (name: string, size: readonly [number, number, number]) => ({ ...base, familyName: name, typeName: "box", category: "generic", geometry: [{ kind: "box", center: [0, 0, 0], size }] }) as unknown as PartTypeDefinition;

const X = 5 * FT, UP = 4 * FT;
/** A 20 ft x 10 ft x 8 in. wall along x on y = 0, with a floor 8 in. thick beside it. */
function room(): Model {
  const m = new Model();
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, size: { thicknessMm: THICK, heightMm: 10 * FT } } as Command);
  m.ok({ type: "create_element", elementId: "f", kind: "slab", levelId: "lvl-1", placement: { kind: "area", outline: [{ x: 0, y: 2 * FT }, { x: 20 * FT, y: 2 * FT }, { x: 20 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }] }, size: { thicknessMm: THICK } } as Command);
  return m;
}
const place = (m: Model, id: string, partType: PartTypeDefinition, position: { x: number; y: number }, offsetMm: number, extra: object = {}) =>
  m.ok({ type: "place_part", partId: id, typeId: `type-${id}`, levelId: "lvl-1", mark: id, position, offsetMm, partType, ...extra } as Command);
/** A tube across the wall: 5 in. outside, 4.5 in. inside, 10 in. long unless told. */
const sleeve = (m: Model, at: { x?: number; y?: number; up?: number; length?: number } = {}) =>
  place(m, "sl", tube(5 * IN, 4.5 * IN, at.length ?? 10 * IN), { x: at.x ?? X, y: at.y ?? 0 }, at.up ?? UP, { mount: "on_side", rotationDeg: 90 });
const pipe = (m: Model, id: string, points: readonly (readonly [x: number, y: number, z: number])[], nominalIn = 2, insulationMm?: number) => m.ok({
  type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: nominalIn * IN, material: "copper" }, system: WATER, elevationMm: points[0]![2],
  points: points.map(([x, y, elevationMm]) => ({ x, y, elevationMm })), ...(insulationMm ? { insulation: { kind: "wrap", thicknessMm: insulationMm } } : {}),
} as Command);
const across = (dx = 0): readonly (readonly [number, number, number])[] => [[X + dx, -2 * FT, UP], [X + dx, 1.5 * FT, UP]];
const castIn = (hostId: string | null, partIds = ["sl"]): Command => ({ type: "set_cast_in", partIds, hostId }) as Command;
const found = (m: Model) => engineFor(m.head).check({ config: config() })
  .filter((f) => f.rule.startsWith("clash-") || f.rule === "cast-in-host" || f.rule === "penetration")
  .map((f) => `${f.rule} ${[...f.elementIds].sort().join(" ")}`).sort();
const words = (m: Model, rule: string) => engineFor(m.head).check({ config: config(), onlyRules: [rule] }).map((f) => f.message);
const at = (run: () => void) => () => withUpgradePolicy(() => true, run);

describe("a sleeve cast into a wall", () => {
  it("clashes, and so does its pipe, until it says which wall it is cast into", at(() => {
    const m = room();
    sleeve(m);
    pipe(m, "p", across());
    expect(found(m)).toEqual(["clash-hard p-s1 w", "clash-hard sl w"]);
    m.ok(castIn("w"));
    expect(found(m)).toEqual(["penetration p-s1 w"]);
    expect(words(m, "penetration")[0]).toMatch(/passes through .* at .*sl/);
    m.ok(castIn(null));
    expect(found(m)).toEqual(["clash-hard p-s1 w", "clash-hard sl w"]);
  }));

  it("only has to go through the wall left behind a recess", at(() => {
    const through = (recessed: boolean) => {
      const m = room();
      if (recessed) m.ok({ type: "set_wall_cut", wallId: "w", cutId: "r", cut: { kind: "recess", face: "left", fromMm: X - FT, toMm: X + FT, bottomMm: UP - FT, topMm: UP + FT, depthMm: 4 * IN } } as Command);
      // 6 in. long: an inch out of the south face, and an inch past the middle of the wall.
      sleeve(m, { y: -2 * IN, length: 6 * IN });
      pipe(m, "p", across());
      m.ok(castIn("w"));
      return found(m);
    };
    expect(through(true)).toEqual(["penetration p-s1 w"]);
    expect(through(false)).toEqual(expect.arrayContaining(["cast-in-host sl w", "clash-hard p-s1 w"]));
  }));

  it("lets a riser off only where it is sleeved, not where it goes back into the wall under a recess", at(() => {
    // A recess 4 in. deep from 2 ft to 8 ft up, a riser standing in it, and a sleeve in the wall above.
    const riser = (footFt: number, sleeves: readonly (readonly [id: string, middle: number])[]) => {
      const m = room();
      m.ok({ type: "set_wall_cut", wallId: "w", cutId: "r", cut: { kind: "recess", face: "left", fromMm: X - FT, toMm: X + FT, bottomMm: 2 * FT, topMm: 8 * FT, depthMm: 4 * IN } } as Command);
      for (const [id, middle] of sleeves) place(m, id, tube(3 * IN, 2.5 * IN, 26 * IN), { x: X, y: 2 * IN }, middle);
      pipe(m, "p", [[X, 2 * IN, footFt * FT], [X, 2 * IN, 11 * FT]], 1);
      if (sleeves.length) m.ok(castIn("w", sleeves.map(([id]) => id)));
      return found(m);
    };
    const [above, below] = [["sl", 9 * FT], ["sl-2", FT]] as const;
    expect(riser(3, [])).toEqual(["clash-hard p-s1 w"]);
    expect(riser(3, [above])).toEqual(["penetration p-s1 w"]);
    expect(riser(0.5, [above])).toContain("clash-hard p-s1 w");
    expect(riser(-0.5, [above, below])).toEqual(["penetration p-s1 w"]);
    expect(riser(-0.5, [below, above])).toEqual(["penetration p-s1 w"]);
  }));

  it("lets a run along the wall off only as far as its sleeve, past a second recess", at(() => {
    const along = (endFt: number) => {
      const m = room();
      for (const [cutId, from] of [["a", 2], ["b", 6]] as const)
        m.ok({ type: "set_wall_cut", wallId: "w", cutId, cut: { kind: "recess", face: "left", fromMm: from * FT, toMm: (from + 3) * FT, bottomMm: UP - FT, topMm: UP + FT, depthMm: 4 * IN } } as Command);
      // Through the foot of wall between the two recesses.
      place(m, "sl", tube(3 * IN, 2.5 * IN, 14 * IN), { x: 5.5 * FT, y: 2 * IN }, UP, { mount: "on_side", rotationDeg: 0 });
      pipe(m, "p", [[3 * FT, 2 * IN, UP], [endFt * FT, 2 * IN, UP]], 1);
      m.ok(castIn("w"));
      return found(m);
    };
    expect(along(8)).toEqual(["penetration p-s1 w"]);
    expect(along(12)).toContain("clash-hard p-s1 w");
  }));

  it("re-checks the pipe when only the sleeve's host is edited", at(() => {
    const m = room();
    sleeve(m);
    pipe(m, "p", across());
    const before = m.head, engine = engineFor(before);
    const hard = engine.check({ config: config(), onlyRules: ["clash-hard"] }).map((f) => f.id);
    expect(hard).toHaveLength(2);
    const changedIds = m.ok(castIn("w"));
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: 60_000 });
    expect(block.status).not.toBe("deferred");
    expect(block.resolved).toEqual(expect.arrayContaining(hard));
  }));

  it("lets through only what is in its bore", at(() => {
    const m = room();
    sleeve(m);
    m.ok(castIn("w"));
    pipe(m, "beside", across(5 * IN));
    pipe(m, "far", across(5 * FT));
    // 1.125 in. off centre: a 2-1/8 in. pipe stops 0.06 in. short of the 4.5 in. bore. 2 in. off it cuts the sleeve.
    const near = room();
    sleeve(near);
    near.ok(castIn("w"));
    pipe(near, "p", across(1.125 * IN));
    expect(found(m).filter((f) => f.endsWith(" w"))).toEqual(["clash-hard beside-s1 w", "clash-hard far-s1 w"]);
    expect(found(near)).toEqual(["penetration p-s1 w"]);
    const off = room();
    sleeve(off);
    off.ok(castIn("w"));
    pipe(off, "p", across(2 * IN));
    expect(found(off)).toEqual(["clash-hard p-s1 sl", "clash-hard p-s1 w"]);
  }));

  it("counts insulation, and a pipe too big for it still clashes", at(() => {
    for (const [nominal, wrap, fits] of [[2, 1 * IN, true], [2, 1.5 * IN, false], [4, undefined, true], [5, undefined, false]] as const) {
      const m = room();
      sleeve(m);
      m.ok(castIn("w"));
      pipe(m, "p", across(), nominal, wrap);
      expect({ nominal, wrap, hard: found(m).filter((f) => f === "clash-hard p-s1 w").length }).toEqual({ nominal, wrap, hard: fits ? 0 : 1 });
    }
  }));

  it("a future or removed sleeve cannot clear an existing pipe clash", at(() => {
    const m = room();
    sleeve(m);
    pipe(m, "p", across());
    m.ok(castIn("w"));
    m.ok({ type: "set_element_phases", ids: ["w", "p-s1"], phaseCreated: "phase-existing" });
    m.ok({ type: "set_element_phases", ids: ["sl"], phaseCreated: "phase-new" });
    expect(found(m)).toContain("clash-hard p-s1 w");
    m.ok({ type: "set_element_phases", ids: ["sl"], phaseCreated: "phase-existing" });
    expect(found(m)).toEqual(["penetration p-s1 w"]);
    m.ok({ type: "set_element_phases", ids: ["sl"], phaseDemolished: "phase-new" });
    expect(found(m)).toContain("clash-hard p-s1 w");
  }));

  it("has to come out at both faces: one that stops inside, stands beside the wall or hangs past its end is reported", at(() => {
    const cases = [
      [{ length: 6 * IN }, /stops 0'-1" short of the face/],
      [{ y: 2 * IN }, /stops 0'-1" short of the face/],
      [{ y: -3 * FT }, /none of it stands in its solid/],
      [{ x: 0 }, /part of it is past the edge/],
      [{ up: 10 * FT }, /part of it is past the edge/],
    ] as const;
    for (const [where, message] of cases) {
      const m = room();
      sleeve(m, where);
      m.ok(castIn("w"));
      expect(words(m, "cast-in-host")).toEqual([expect.stringMatching(message)]);
      const x = "x" in where ? where.x : X, up = "up" in where ? where.up : UP;
      pipe(m, "p", [[x, -2 * FT, up], [x, 1.5 * FT, up]]);
      expect(found(m)).toContain("clash-hard p-s1 w");
    }
    // Flush with both faces is right through.
    const flush = room();
    sleeve(flush, { length: 8 * IN });
    flush.ok(castIn("w"));
    expect(found(flush)).toEqual([]);
  }));

  it("speaks for its own wall only", at(() => {
    const m = room();
    m.ok({ type: "create_element", elementId: "w2", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: -1 * FT }, end: { x: 20 * FT, y: -1 * FT } }, size: { thicknessMm: THICK, heightMm: 10 * FT } } as Command);
    sleeve(m);
    m.ok(castIn("w"));
    pipe(m, "p", across());
    m.duct("sa", SUPPLY, [[5, -3], [5, 1.5]], 4 + 4 / 12, { shape: "rect", width: 4 * IN, height: 4 * IN });
    expect(found(m)).toEqual(expect.arrayContaining(["clash-hard p-s1 w2", "penetration p-s1 w", "clash-hard sa-s1 w", "clash-hard sa-s1 sl"]));
    expect(found(m)).not.toContain("clash-hard p-s1 w");
  }));

  it("takes a solid block for a sleeve no more than before", at(() => {
    const m = room();
    place(m, "sl", box("Sleeve", [5 * IN, 10 * IN, 5 * IN]), { x: X, y: 0 }, UP);
    m.ok(castIn("w"));
    pipe(m, "p", across());
    expect(found(m)).toEqual(["cast-in-host sl w", "clash-hard p-s1 sl", "clash-hard p-s1 w"]);
  }));

  it("a damper wholly in the bore meets no wall, and one wider than it does", at(() => {
    for (const [size, hard] of [[3 * IN, 0], [6 * IN, 1]] as const) {
      const m = room();
      sleeve(m);
      m.ok(castIn("w"));
      place(m, "fd", box("Damper", [size, 4 * IN, size]), { x: X, y: 0 }, UP);
      expect(found(m).filter((f) => f === "clash-hard fd w")).toHaveLength(hard);
    }
  }));
});

describe("a sleeve cast into a floor", () => {
  const floorSleeve = (m: Model) => place(m, "sl", tube(5 * IN, 4.5 * IN, 12 * IN), { x: X, y: 6 * FT }, -4 * IN);
  it("meets the slab by design once cast in, and the riser is still listed to seal", at(() => {
    const m = room();
    floorSleeve(m);
    expect(found(m)).toEqual(["clash-hard f sl"]);
    m.ok(castIn("f"));
    pipe(m, "r", [[X, 6 * FT, -2 * FT], [X, 6 * FT, 3 * FT]]);
    expect(found(m)).toEqual(["penetration f r-s1"]);
  }));
});

describe("a part joined into a run", () => {
  const end = (id: string, y: number, dy: number) => ({ id, label: id, domain: "pipe", systemKind: "domestic_cold_water", position: [0, y, 0], direction: [0, dy, 0], shape: "round", diameter: 2 * IN });
  const valve = { ...base, familyName: "Valve", typeName: "2 in", category: "pipe_accessory", geometry: [{ kind: "box", center: [0, 0, 3 * IN], size: [6 * IN, 6 * IN, 12 * IN] }], connectors: [end("a", -3 * IN, -1), end("b", 3 * IN, 1)] } as unknown as PartTypeDefinition;
  const run = () => {
    const m = room();
    pipe(m, "p", [[X, 5 * FT, UP], [X, 15 * FT, UP]]);
    return m;
  };

  it("doesn't clash with the pipes it joins; a duct through it, and the same valve only laid on the pipe, do", at(() => {
    const m = run();
    const commands = insertPartOnRun(m.head, { runId: Object.values(m.head.elements).find((e) => e.kind === "run_segment")!.id, atMm: 5 * FT, partDefinitionId: "type-v", partType: valve });
    if ("refused" in commands) throw new Error(commands.refused);
    for (const c of commands) m.ok(c);
    expect(found(m)).toEqual([]);
    m.duct("sa", SUPPLY, [[2, 10], [8, 10]], 4 + 6 / 12, { shape: "rect", width: 4 * IN, height: 4 * IN });
    expect(found(m).filter((f) => f.startsWith("clash-hard") && f.includes("sa-s1")).length).toBeGreaterThan(0);

    const loose = run();
    place(loose, "v", valve, { x: X, y: 10 * FT }, UP);
    expect(found(loose)).toEqual(["clash-hard p-s1 v"]);
  }));

  it("so does a damper joined into a duct, and a cleanout on a short branch off its main", at(() => {
    const side = (id: string, x: number, dx: number) => ({ id, label: id, domain: "duct", systemKind: "supply_air", position: [x, 0, 0], direction: [dx, 0, 0], shape: "rect", width: 12 * IN, height: 8 * IN });
    // Its frame stands 1 in. past the duct all round, and its actuator 4 in. more to one side.
    const damper = { ...base, familyName: "Damper", typeName: "12 x 8", category: "duct_accessory", geometry: [{ kind: "box", center: [0, 0, 0], size: [6 * IN, 14 * IN, 10 * IN] }, { kind: "box", center: [0, 9 * IN, 0], size: [5 * IN, 4 * IN, 5 * IN] }], connectors: [side("a", -3 * IN, -1), side("b", 3 * IN, 1)] } as unknown as PartTypeDefinition;
    const m = room();
    m.duct("sa", SUPPLY, [[2, 10], [14, 10]], 7, { shape: "rect", width: 12 * IN, height: 8 * IN });
    const commands = insertPartOnRun(m.head, { runId: Object.values(m.head.elements).find((e) => e.kind === "run_segment")!.id, atMm: 6 * FT, partDefinitionId: "type-d", partType: damper });
    if ("refused" in commands) throw new Error(commands.refused);
    for (const c of commands) m.ok(c);
    expect(found(m)).toEqual([]);

    const cleanout = { ...base, familyName: "Cleanout", typeName: "2 in", category: "pipe_accessory", geometry: [{ kind: "box", center: [0, 2 * IN, 0], size: [3 * IN, 4 * IN, 3 * IN] }], connectors: [end("a", 0, -1)] } as unknown as PartTypeDefinition;
    const b = room();
    pipe(b, "main", [[2 * FT, 10 * FT, UP], [12 * FT, 10 * FT, UP]]);
    place(b, "co", cleanout, { x: X, y: 10 * FT + 7 * IN }, UP);
    b.ok({ type: "route_run", idPrefix: "stub", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" }, system: WATER, elevationMm: UP, from: { kind: "run_branch", segmentId: "main-s1" }, to: { kind: "part", partId: "co", connectorId: "a" }, points: [{ x: X, y: 10 * FT }, { x: X, y: 10 * FT + 7 * IN }] } as unknown as Command);
    expect(Object.values(b.head.elements).filter((e) => e.kind === "run_segment" && e.links.end?.elementId === "co")).toHaveLength(1);
    expect(found(b)).toEqual([]);
  }));
});
