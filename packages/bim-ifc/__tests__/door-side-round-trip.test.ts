/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, gatedRecordFeatures, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { DOOR_HANDING_KEY, DOOR_OPERATION_KEY, DOOR_SWING_KEY, doorLeafSweeps, resolveDoorHanding, resolveDoorOperation, resolveDoorSide, synthesizeLinkedDoorPlanSymbol } from "@permitzip/bim-pack-architecture";
import { building, defineScript, runScript, sliceModel, units } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { importIfc, type ReadEntity, type StepFile } from "../src";
import { exported, num, ofType, ref, refs, text } from "./a13a-ifc-support";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const GLAZED = "architecture.glazed_leaf";
const HOST_SIDE = "host.side";
const STOREFRONT = { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" };
type Values = Record<string, string | number | boolean>;

/** A slanted wall, so a door turned round in it is never a door on a plain axis. */
const START = { x: 1000, y: 500 };
const END = { x: 5800, y: 4100 };

function walled(wall: Values = {}) {
  const m = twoLevels("door-side");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: START, end: END }, values: wall });
  return m;
}

function oneDoor(values: Values, side: 1 | -1, wall: Values = {}): ModelState {
  const m = walled(wall);
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 1900, side,
    size: { widthMm: 1000, heightMm: 2100 }, values });
  return m.head;
}

function back(input: string) {
  const model = hostModel();
  const plan = importIfc(input, { model, referenceId: "ref", sourceKey: "test", sourceId: "v1", label: "Door sides", disciplines: ["architecture"] });
  const landed = withUpgradePolicy(() => true, () => landImport(model, plan.records));
  expect(landed.dropped).toEqual([]);
  return landed.model;
}

const doorsOf = (model: ModelState) => Object.values(model.elements).flatMap((e) => (e.kind === "opening" && e.openingType === "door" ? [e] : []));

/** What the model draws for each door: the hand, the side, the leaf in plan and the solids. */
function drawn(model: ModelState) {
  const { elements } = model;
  const r = (n: number) => Math.round(n * 10) / 10 + 0;
  const at = (p: { x: number; y: number }) => [r(p.x), r(p.y)];
  return doorsOf(model).sort((a, b) => a.offset - b.offset).map((door) => ({
    operation: resolveDoorOperation(door, elements),
    side: resolveDoorSide(door, elements),
    handing: resolveDoorHanding(door, elements),
    leaves: doorLeafSweeps(door, elements)?.map((l) => ({ hinge: at(l.hinge), toward: at(l.toward), out: at(l.out), r: r(l.r) })),
    parts: classSolidsOf(door, { elements, floorMm: 0 }, activeClassRegistry())?.map(({ shape, look }) => [look ?? null,
      shape.form === "prism" ? [r(shape.z0), r(shape.z1), ...shape.outline.map(at).map(String).sort()] : shape.form]),
  }));
}

const direction = (file: StepFile, id: number): number[] => {
  const list = file.entities.get(id)?.args[0];
  return list?.kind === "list" ? list.items.map((v) => (v.kind === "number" ? v.value : NaN)) : [];
};

/** How a program that knows only the IFC standard draws a single swing door: hinged and opening as seen along the door's own +y. */
function standardSwing(file: StepFile, door: ReadEntity) {
  const axes = file.entities.get(ref(file.entities.get(ref(door, 5))!, 1))!;
  const [x = 1, y = 0] = ref(axes, 2) < 0 ? [1, 0] : direction(file, ref(axes, 2));
  const type = ofType(file, "IFCRELDEFINESBYTYPE").filter((r) => refs(r, 4).includes(door.id)).map((r) => file.entities.get(ref(r, 5))!)[0];
  const typed = type && text(type, 10) !== "NOTDEFINED" ? text(type, 10) : null;
  const operation = typed ?? text(door, 11);
  const hinge = operation === "SINGLE_SWING_LEFT" ? -1 : 1;
  const r = (n: number) => Math.round(n * 1000) / 1000 + 0;
  return { towardHinge: [r(x * hinge), r(y * hinge)], out: [r(-y), r(x)] };
}

/** The same two directions, from the leaf our own plan draws. */
function planSwing(model: ModelState, at = 0) {
  const door = doorsOf(model).sort((a, b) => a.offset - b.offset)[at]!;
  const [leaf] = doorLeafSweeps(door, model.elements)!;
  const r = (n: number) => Math.round(n * 1000) / 1000 + 0;
  return { towardHinge: [r(-leaf!.toward.x), r(-leaf!.toward.y)], out: [r(leaf!.out.x), r(leaf!.out.y)] };
}

describe.each([["an ordinary wall", {}], ["a storefront", STOREFRONT]] as const)("a door in %s", (_where, wall) => {
  describe.each([1, -1] as const)("on side %i", (side) => {
    it.each([
      ["SINGLE_SWING_LEFT", true], ["SINGLE_SWING_LEFT", false], ["SINGLE_SWING_RIGHT", true], ["SINGLE_SWING_RIGHT", false],
    ] as const)("hinged %s, glazed %s, reads the same in another program and comes back the same", (operation, glazed) => {
      const model = oneDoor({ [DOOR_OPERATION_KEY]: operation, [GLAZED]: glazed }, side, wall);
      const { text: output, file } = exported(model);
      expect(standardSwing(file, ofType(file, "IFCDOOR")[0]!)).toEqual(planSwing(model));
      const again = back(output);
      expect(drawn(again)).toEqual(drawn(model));
      expect(doorsOf(again)[0]?.values?.[GLAZED]).toBe(glazed);
      // And from there, the file says it again.
      expect(drawn(back(exported(again).text))).toEqual(drawn(model));
    });

    it.each(["DOUBLE_DOOR_SINGLE_SWING", "DOUBLE_SWING_RIGHT", "SWING_FIXED_LEFT", "SLIDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_DOOR_SLIDING", "REVOLVING"])("with operation %s comes back the same", (operation) => {
      const model = oneDoor({ [DOOR_OPERATION_KEY]: operation }, side, wall);
      expect(drawn(back(exported(model).text))).toEqual(drawn(model));
    });
  });
});

it.each(["inward", "outward"] as const)("keeps a door a script makes with swing %s, hinged at either end", async (swing) => {
  const m = walled();
  const def = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["wall", "opening"] },
    parameters: {},
    run(ctx) {
      for (const [at, hinge] of [[1500, "left"], [3500, "right"]] as const) building.door(ctx, { wall: "wall", along: units.mm(at), width: units.mm(900), height: units.mm(2100), hinge, swing });
    },
  });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, ["wall"], FEATURES), values: {}, scriptHash: "sha256:door-swing" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  for (const batch of out.batches) m.ok(batch);
  expect(drawn(m.head).map((d) => [d.operation, d.side])).toEqual([["SINGLE_SWING_LEFT", swing === "outward" ? -1 : 1], ["SINGLE_SWING_RIGHT", swing === "outward" ? -1 : 1]]);
  const { text: output, file } = exported(m.head);
  const placed = ofType(file, "IFCDOOR").map((d) => standardSwing(file, d));
  expect(placed).toEqual(expect.arrayContaining([planSwing(m.head, 0), planSwing(m.head, 1)]));
  expect(drawn(back(output))).toEqual(drawn(m.head));
});

it.each([
  [{ [DOOR_HANDING_KEY]: "LHR" }, 1, -1], [{ [DOOR_HANDING_KEY]: "RHR" }, 1, -1], [{ [DOOR_HANDING_KEY]: "RH" }, 1, 1], [{ [DOOR_SWING_KEY]: "OUTWARD" }, 1, -1],
  // The door's own side wins over its swing and its handing, whichever way they say.
  [{ [DOOR_SWING_KEY]: "OUTWARD", [HOST_SIDE]: 1 }, 1, 1], [{ [DOOR_HANDING_KEY]: "LHR", [HOST_SIDE]: 1 }, 1, 1], [{ [DOOR_SWING_KEY]: "INWARD" }, -1, -1],
] as const)("reads the side of a door with %j on side %i as the plan does", (values, side, drawnSide) => {
  const model = oneDoor(values, side);
  expect(drawn(model)[0]?.side).toBe(drawnSide);
  const { text: output, file } = exported(model);
  expect(standardSwing(file, ofType(file, "IFCDOOR")[0]!)).toEqual(planSwing(model));
  const again = drawn(back(output))[0];
  expect([again?.side, again?.leaves]).toEqual([drawnSide, drawn(model)[0]?.leaves]);
});

it("gives each hand its own type, as a type's operation is the one other programs read", () => {
  const m = walled();
  m.ok({ type: "create_element_type", typeId: "type", name: "Flush", forKinds: ["opening"], values: { [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" } });
  const at = (s: number, side: 1 | -1, values: Values = {}) =>
    m.ok({ type: "create_hosted", elementId: `d${s}`, kind: "opening", openingType: "door", hostId: "wall", typeId: "type", s, side, size: { widthMm: 800, heightMm: 2100 }, values });
  at(800, 1);
  at(1900, -1);
  at(3000, 1, { [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT" });
  at(4100, 1);
  const { text: output, file } = exported(m.head);
  expect(ofType(file, "IFCDOORTYPE").map((t) => [text(t, 2), text(t, 10)]).sort()).toEqual([["Flush", "SINGLE_SWING_LEFT"], ["Flush", "SINGLE_SWING_RIGHT"]]);
  for (const i of [0, 1, 2, 3]) expect(ofType(file, "IFCDOOR").map((d) => standardSwing(file, d))).toContainEqual(planSwing(m.head, i));
  expect(drawn(back(output))).toEqual(drawn(m.head));
});

/** The model with its wall's top drawn to this profile, a wall the reader measures from its solid and can run the other way. */
function topped(model: ModelState, tops: readonly (readonly [atMm: number, topMm: number])[]): ModelState {
  const bodyProfile = tops.map(([atMm, topMm]) => ({ atMm, baseMm: 0, topMm }));
  return { ...model, elements: { ...model.elements, wall: { ...model.elements.wall!, bodyProfile } as ModelState["elements"][string] } };
}
const LENGTH = Math.hypot(END.x - START.x, END.y - START.y);
/** The side the door's own values and side draw it on: 1 is its wall's left. */
const SWINGS = [
  [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" }, 1, 1], [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" }, -1, -1],
  [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT" }, 1, 1], [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT" }, -1, -1],
  [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", [GLAZED]: true }, 1, 1], [{ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", [GLAZED]: true }, -1, -1],
  [{ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_SINGLE_SWING" }, 1, 1], [{ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_SINGLE_SWING" }, -1, -1],
  [{ [DOOR_SWING_KEY]: "OUTWARD" }, 1, -1], [{ [DOOR_SWING_KEY]: "INWARD" }, 1, 1], [{ [DOOR_SWING_KEY]: "INWARD" }, -1, -1], [{ [DOOR_SWING_KEY]: "OUTWARD", [HOST_SIDE]: 1 }, 1, 1],
  [{ [DOOR_HANDING_KEY]: "LH" }, 1, 1], [{ [DOOR_HANDING_KEY]: "RH" }, 1, 1], [{ [DOOR_HANDING_KEY]: "LHR" }, 1, -1], [{ [DOOR_HANDING_KEY]: "RHR" }, 1, -1], [{ [DOOR_HANDING_KEY]: "RHR", [HOST_SIDE]: 1 }, 1, 1],
] as const;

describe.each([
  ["sloped", [[0, 3000], [LENGTH, 4000]]], ["sloped down", [[0, 4000], [LENGTH, 3000]]], ["pitched", [[0, 3000], [LENGTH / 2, 4000], [LENGTH, 3000]]],
] as const)("in a wall whose top is %s", (_top, tops) => {
  it.each(SWINGS)("a door with %j on side %i has its leaf in the same place in the building", (values, side, drawnSide) => {
    const model = topped(oneDoor(values, side), tops);
    expect(drawn(model)[0]?.side).toBe(drawnSide);
    const again = back(exported(model).text);
    const at = (m: ModelState) => drawn(m)[0]!.leaves!.map((l) => JSON.stringify(l)).sort();
    expect(at(again)).toEqual(at(model));
    // And from there, the file says it again.
    expect(at(back(exported(again).text))).toEqual(at(model));
  });
});

it("a file that doesn't say which way its doors open, as before, still puts a left-opening door on the other side of a wall with a sloped top", () => {
  const model = topped(oneDoor({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" }, 1), [[0, 3000], [LENGTH, 4000]]);
  const again = back(exported(model).text.replaceAll("'OpensToward'", "'Unread'"));
  // The wall comes in running the other way, and nothing in the file says the door was meant to face that way. Correcting
  // it would change how files already converted come in.
  const wall = again.elements[doorsOf(again)[0]!.hostId];
  expect(wall).toMatchObject({ kind: "wall", start: END, end: START });
  expect(doorsOf(again)[0]?.values?.[HOST_SIDE]).toBeUndefined();
  const [before, after] = [planSwing(model), planSwing(again)];
  expect(after).toEqual({ towardHinge: before.towardHinge.map((n) => -n + 0), out: before.out.map((n) => -n + 0) });
});

it("cuts the hole where the door is when the hole is larger than it at one end", () => {
  const model = oneDoor({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", "opening.cut_start_mm": 60, "opening.cut_above_mm": 40 }, -1);
  const again = back(exported(model).text);
  expect(doorsOf(again)[0]).toMatchObject({ offset: 1900, width: 1000, values: { "opening.cut_start_mm": 60, "opening.cut_above_mm": 40 } });
  expect(doorsOf(again)[0]?.values?.["opening.cut_end_mm"]).toBeUndefined();
});

describe("a door from a file", () => {
  /** A file as another program, or this one before it turned doors round, writes it: a wall along x and one door. */
  function source(operation: string, turned: boolean, set: Record<string, string> = {}) {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const wall = t.wall("Level 1", "Wall", [0, 0], 6000, 200, 2700);
    const at = [1900, 0, 0] as const;
    const axis = turned ? ([-1, 0, 0] as const) : undefined;
    const place = t.place(t.storeyPlacements.get("Level 1")!, t.axis3(at));
    const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,$,$,$,#${place},#${t.body([t.extrude(t.rect(1000, 200), 2100)])},$,.OPENING.`);
    const door = t.product("Level 1", "IFCDOOR", "Door", at, t.body([t.extrude(t.rect(1000, 200), 2100)]), `2100.,1000.,.DOOR.,${operation},$`, axis ? { axis } : {});
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${hole}`);
    t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${hole},#${door}`);
    if (Object.keys(set).length > 0) t.pset("MutinyBIM_Architecture", [door], set);
    return t.text();
  }
  const read = (...args: Parameters<typeof source>) => {
    const values = doorsOf(back(source(...args)))[0]?.values ?? {};
    return Object.fromEntries([DOOR_OPERATION_KEY, DOOR_SWING_KEY, HOST_SIDE].flatMap((k) => (values[k] === undefined ? [] : [[k, values[k]]])));
  };

  it("standing along its wall imports exactly as it did, with or without a swing direction", () => {
    expect(read(".SINGLE_SWING_RIGHT.", false)).toEqual({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT" });
    expect(read(".SINGLE_SWING_LEFT.", false, { SwingDirection: "OUTWARD" })).toEqual({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", [DOOR_SWING_KEY]: "OUTWARD" });
    expect(read(".NOTDEFINED.", false)).toEqual({});
  });

  it("turned round in its wall opens to the wall's right, hinged where the file has it", () => {
    expect(read(".SINGLE_SWING_RIGHT.", true)).toEqual({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", [HOST_SIDE]: -1 });
    expect(read(".DOUBLE_DOOR_SINGLE_SWING.", true)).toEqual({ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_SINGLE_SWING", [HOST_SIDE]: -1 });
    expect(read(".NOTDEFINED.", true)).toEqual({ [HOST_SIDE]: -1 });
  });
});

it("draws a door on side -1 in a linked file's plan with the swing the model has", () => {
  const model = oneDoor({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" }, -1);
  const { file } = exported(model);
  const door = ofType(file, "IFCDOOR")[0]!;
  const lines = synthesizeLinkedDoorPlanSymbol({ operationType: text(door, 11), overallWidthMm: num(door, 9), overallHeightMm: num(door, 8), chordErrorMm: 5,
    localBoundsMm: { minX: -500, minY: -100, minZ: 0, maxX: 500, maxY: 100, maxZ: 2100 } } as unknown as Parameters<typeof synthesizeLinkedDoorPlanSymbol>[0])!;
  // Its own +y is the wall's right, and our left hinge, at the wall's start, is at its own +x: the open leaf stands there.
  const far = Math.max(...lines.filter((_, i) => i % 2 === 1));
  const tip = lines.flatMap((v, i) => (i % 2 === 1 && Math.abs(v - far) < 1 ? [lines[i - 1]!] : []));
  expect(far).toBeGreaterThan(900);
  expect(Math.min(...tip)).toBeGreaterThan(300);
});
