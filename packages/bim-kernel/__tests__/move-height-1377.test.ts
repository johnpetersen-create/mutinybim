/**
 * @jest-environment node
 *
 * `move_elements` with `dzMm` on runs (#1377). Selected runs, their fittings
 * and the parts with them go up or down together; a plumb piece they meet
 * outside the selection stretches or shrinks at the end that meets them. A
 * piece shrunk below its shortest straight piece is refused, naming it; a
 * height change and a plan move at once is still refused. Before this, any
 * `dzMm` on a run was refused ("Runs have no height of their own").
 */
import { DEFAULT_SETTINGS, collectHeightChange, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type PartInstance, type Revision, type RunSegment } from "../src";

const FT = 304.8;
const IN = 25.4;
const ft = (n: number): number => Math.round(n * FT * 1000) / 1000;

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of cmds) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

function refusal(m: ModelState, c: Command): { message: string; ids: readonly string[] } {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
  if (r.ok) throw new Error(`${c.type} was expected to be refused`);
  return { message: r.error.message, ids: r.error.elementIds ?? [] };
}

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};
const part = (m: ModelState, id: string): PartInstance => {
  const el = m.elements[id];
  if (el?.kind !== "part") throw new Error(`${id} is not a part`);
  return el;
};

const duct = (id: string, position: [number, number, number], direction: [number, number, number]) =>
  ({ id, label: id, domain: "duct", systemKind: "supply_air", position, direction, shape: "rect", width: 10 * IN, height: 8 * IN });
const type = (familyName: string, category: string, connectors: unknown[], z = 0) => ({
  familyName, typeName: familyName, category, typeParams: [], typeValues: {}, instanceParams: [], connectors,
  geometry: [{ kind: "box", center: [0, 0, z], size: [500, 500, 500] }], symbol: [{ kind: "rect", center: [0, 0], size: [500, 500] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
});

function supplyParts(): ModelState {
  return apply({ modelId: "move-height", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "save_part_types",
      types: [
        { typeId: "t.ahu", definition: type("Air handler", "mechanical_equipment", [duct("supply", [0, 0, 508], [0, 0, 1])], 254) },
        { typeId: "t.reg", definition: type("Register", "air_terminal", [duct("neck", [-250, 0, 0], [-1, 0, 0])]) },
      ],
    },
    { type: "place_part", partId: "ahu", typeId: "t.ahu", levelId: "L1", position: { x: 0, y: 0 }, mark: "AH" },
    { type: "place_part", partId: "reg", typeId: "t.reg", levelId: "L1", position: { x: ft(12), y: 0 }, offsetMm: ft(10), mark: "R" },
  ] as Command[]);
}

/** An air handler with its supply on top (20" up), a duct riser to 10'-0", a level run east and a register at its end. */
function model(): ModelState {
  const system = { id: "sa", kind: "supply_air", name: "Supply" } as const;
  return apply(supplyParts(), [
    {
      type: "route_run", idPrefix: "sa", levelId: "L1", domain: "duct", size: { shape: "rect", width: 10 * IN, height: 8 * IN }, system, elevationMm: ft(10), points: [],
      from: { kind: "part", partId: "ahu", connectorId: "supply" }, to: { kind: "part", partId: "reg", connectorId: "neck" },
    },
  ] as Command[]);
}

describe("move_elements up or down with runs (#1377)", () => {
  const before = model();
  const set = collectHeightChange(before.elements, ["sa-s1", "sa-s2"]);

  it("collectHeightChange: the riser joined to the air handler stays and stretches; the elbow and the register go", () => {
    expect(seg(before, "sa-s1").links.start).toEqual({ elementId: "ahu", port: "supply" });
    expect(set.stretchIds).toEqual(["sa-s1"]);
    expect([...set.elementIds].sort()).toEqual(["reg", "sa-f1", "sa-s2"]);
    expect(set.partIds).toEqual(["reg"]);
    expect(set.fittingIds).toEqual(["sa-f1"]);
    expect(collectHeightChange(before.elements, ["L1", "nope"]).unmovableIds).toEqual(["L1", "nope"]);
  });

  it("can carry supports of selected runs while the fixed riser and its support stay put", () => {
    const mounted = apply(before, [
      { type: "save_part_types", types: [{ typeId: "t.support", definition: type("Support", "generic", []) }] },
      { type: "place_part", partId: "base", typeId: "t.support", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 900 },
      { type: "place_part", partId: "shoe", typeId: "t.support", levelId: "L1", position: { x: ft(6), y: 0 }, offsetMm: 2900 },
      { type: "set_run_support", partId: "base", segmentId: "sa-s1" },
      { type: "set_run_support", partId: "shoe", segmentId: "sa-s2" },
    ] as Command[]);
    const runs = ["sa-s1", "sa-s2"];
    expect(collectHeightChange(mounted.elements, runs)).toEqual(set);
    const withShoes = collectHeightChange(mounted.elements, runs, { carrySupports: true });
    expect(withShoes.partIds).toContain("shoe");
    expect(withShoes.elementIds).not.toContain("base");
    const named = collectHeightChange(mounted.elements, [...runs, "shoe"], { carrySupports: true });
    expect(named.elementIds.filter((id) => id === "shoe")).toHaveLength(1);
    const moved = apply(mounted, [{ type: "move_elements", ids: [...withShoes.elementIds], delta: { x: 0, y: 0 }, dzMm: 250 }]);
    expect(part(moved, "shoe")).toMatchObject({ offsetMm: 3150, supportedRunId: "sa-s2" });
    expect(part(moved, "base")).toEqual(part(mounted, "base"));
    expect(validateModel(moved)).toEqual([]);
    const cleared = apply(mounted, [{ type: "set_run_support", partId: "shoe", segmentId: null }]);
    expect(collectHeightChange(cleared.elements, runs, { carrySupports: true })).toEqual(set);
  });

  it("lowers the level run, its elbow and the register 250 mm; the riser shrinks at its top and the air handler stays", () => {
    const after = apply(before, [{ type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: -250 }]);
    expect(seg(after, "sa-s2").start.z).toBeCloseTo(seg(before, "sa-s2").start.z - 250, 3);
    expect(seg(after, "sa-s2").end.z).toBeCloseTo(seg(before, "sa-s2").end.z - 250, 3);
    expect(part(after, "reg").offsetMm).toBeCloseTo(part(before, "reg").offsetMm - 250, 3);
    expect(seg(after, "sa-s1").start).toEqual(seg(before, "sa-s1").start);
    expect(seg(after, "sa-s1").end.z).toBeCloseTo(seg(before, "sa-s1").end.z - 250, 3);
    expect(part(after, "ahu")).toEqual(part(before, "ahu"));
    expect(validateModel(after)).toEqual([]);
    // And back up: every piece where it was.
    const back = apply(after, [{ type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: 250 }]);
    for (const id of ["sa-s1", "sa-s2"]) for (const end of ["start", "end"] as const) expect(seg(back, id)[end].z).toBeCloseTo(seg(before, id)[end].z, 3);
  });

  it("refuses a drop that would shrink the riser below its shortest straight piece, naming it", () => {
    const riser = seg(before, "sa-s1");
    const r = refusal(before, { type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: -(riser.end.z - riser.start.z - 10) });
    expect(r.message).toMatch(/^That would (shrink|leave) the .* \(sa-s1\)/);
    expect(r.ids).toEqual(["sa-s1"]);
  });

  it("refuses a riser reversed between two parts even at the original length or longer", () => {
    // A plenum instead of an elbow: neither end has a fitting to catch a fold-back.
    const system = { id: "sa", kind: "supply_air", name: "Supply" } as const;
    const route = { type: "route_run", levelId: "L1", domain: "duct", size: { shape: "rect", width: 10 * IN, height: 8 * IN }, system, points: [] };
    const m = apply(supplyParts(), [
      {
        type: "save_part_types",
        types: [{ typeId: "t.box", definition: type("Plenum", "duct_accessory", [duct("bottom", [0, 0, -250], [0, 0, -1]), duct("east", [250, 0, 0], [1, 0, 0])]) }],
      },
      { type: "place_part", partId: "box", typeId: "t.box", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: ft(10) },
      {
        ...route, idPrefix: "rise", elevationMm: ft(10) - 250,
        from: { kind: "part", partId: "ahu", connectorId: "supply" }, to: { kind: "part", partId: "box", connectorId: "bottom" },
      },
      {
        ...route, idPrefix: "east", elevationMm: ft(10),
        from: { kind: "part", partId: "box", connectorId: "east" }, to: { kind: "part", partId: "reg", connectorId: "neck" },
      },
    ] as Command[]);
    const riser = seg(m, "rise-s1");
    const height = riser.end.z - riser.start.z;
    const move = (dzMm: number): Command => ({ type: "move_elements", ids: ["box", "east-s1", "reg"], delta: { x: 0, y: 0 }, dzMm });
    expect(seg(apply(m, [move(-259)]), "rise-s1").end.z).toBeCloseTo(riser.end.z - 259);
    for (const factor of [2, 3]) {
      const r = refusal(m, move(-factor * height));
      expect(r.ids).toEqual(["rise-s1"]);
      expect(r.message).toContain("(rise-s1) back past its other end");
    }
  });

  it("still refuses: up or down and across in one move; the riser moved whole with the air handler left behind", () => {
    expect(refusal(before, { type: "move_elements", ids: [...set.elementIds], delta: { x: 100, y: 0 }, dzMm: -250 }).message).toBe(
      "Move runs up or down, or across, not both in one move; move them across first, then change their height",
    );
    expect(refusal(before, { type: "move_elements", ids: ["sa-s1", "sa-f1", "sa-s2", "reg"], delta: { x: 0, y: 0 }, dzMm: -250 }).message).toMatch(/stays where it is/);
  });
});
