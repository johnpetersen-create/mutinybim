/**
 * @jest-environment node
 *
 * `routes.changeHeight` and `building.copyToLevels` with a per-target `dzMm`
 * (#1377): a supply tree (a riser up from an air handler into a bullhead tee
 * part, two trunks, side taps and sidewall registers) goes up or down as one
 * piece in one edit, and the riser joined to the air handler that stays
 * stretches. Before this, every route was refused: `move_elements` with a
 * height on runs ("Runs have no height of their own"), `drag_run` on a trunk
 * (`anchored_would_move` on the tee part) and the parts first ("can only
 * slide along its trunk").
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type PartInstance, type Revision, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, equipment, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const ft = units.ft;
const inch = units.in;
const IN = 25.4;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const READS = { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system"] };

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

interface Ran {
  readonly model: ModelState;
  readonly batches: readonly Command[];
}

async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<Ran> {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "change-height-test" });
  if (r.kind === "edits") return { model: apply(m, r.batches), batches: r.batches };
  throw new Error(`unexpected script result ${r.kind}: ${JSON.stringify(r).slice(0, 400)}`);
}

const refusalOf = async (m: ModelState, body: (ctx: ScriptContext) => void): Promise<string> => {
  try {
    await run(m, body);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected the script to stop");
};

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};
const fit = (m: ModelState, id: string): RunFitting => {
  const el = m.elements[id];
  if (el?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
  return el;
};
const part = (m: ModelState, id: string): PartInstance => {
  const el = m.elements[id];
  if (el?.kind !== "part") throw new Error(`${id} is not a part`);
  return el;
};
const ofKind = <K extends string>(m: ModelState, kind: K, prefix: string) => Object.values(m.elements).filter((e) => e.kind === kind && e.id.startsWith(prefix));

const sa = { id: "sa-unit-c", kind: "supply_air", name: "Unit Supply" } as const;
const duct = (id: string, position: [number, number, number], direction: [number, number, number], w: number, h: number) =>
  ({ id, label: id, domain: "duct", systemKind: "supply_air", position, direction, shape: "rect", width: w * IN, height: h * IN });
const type = (familyName: string, category: string, connectors: unknown[], size: [number, number, number], z = 0) => ({
  familyName, typeName: familyName, category, typeParams: [], typeValues: {}, instanceParams: [], connectors,
  geometry: [{ kind: "box", center: [0, 0, z], size }], symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
});

/** Unit 1C on Level 1 (riser from 1C-AH up to 10'-0" into the bullhead tee, two trunks with a tap each, four registers) and 2C-AH on Level 2. */
async function treeModel(): Promise<ModelState> {
  const empty: ModelState = { modelId: "change-height", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const { model } = await run(empty, (ctx) => {
    const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
    ctx.edit({
      type: "save_part_types",
      types: [
        { typeId: "t.ahu", definition: type("Air handler", "mechanical_equipment", [duct("supply", [0, 0, 508], [0, 0, 1], 10, 8)], [610, 508, 508], 254) },
        { typeId: "t.tee", definition: type("Bullhead tee", "duct_accessory", [duct("in", [-203, 0, 0], [-1, 0, 0], 10, 8), duct("north", [0, 203, 0], [0, 1, 0], 10, 8), duct("south", [0, -203, 0], [0, -1, 0], 10, 8)], [406, 406, 254]) },
        { typeId: "t.reg", definition: type("Sidewall register", "air_terminal", [duct("neck", [-38, 0, 0], [-1, 0, 0], 6, 6)], [76, 305, 203]) },
      ],
    } as never);
    const ah1 = equipment.place(ctx, { id: "ah-1c", type: "t.ahu", level: l1, at: at(0, 0), mark: "1C-AH" });
    equipment.place(ctx, { id: "ah-2c", type: "t.ahu", level: l2, at: at(0, 0), mark: "2C-AH" });
    const tee = equipment.place(ctx, { id: "bt-1c", type: "t.tee", level: l1, at: at(12, 0), height: ft(10), mark: "1C-BT" });
    routes.along(ctx, { id: "sa-1c-riser", level: l1, domain: "duct", size: routes.rect(inch(10), inch(8)), system: sa, height: ft(10), from: ah1.connector("supply"), to: tee.connector("in"), points: [] });
    const reg = (id: string, x: number, y: number, rotationDeg: number) => equipment.place(ctx, { id, type: "t.reg", level: l1, at: at(x, y), height: ft(10), rotationDeg });
    const n = reg("sr-1c-n", 12, 16, 90);
    const s = reg("sr-1c-s", 12, -16, -90);
    const tn = routes.along(ctx, { id: "sa-1c-north", level: l1, domain: "duct", size: routes.rect(inch(10), inch(8)), system: sa, from: tee.connector("north"), to: n.connector("neck"), points: [] });
    const ts = routes.along(ctx, { id: "sa-1c-south", level: l1, domain: "duct", size: routes.rect(inch(10), inch(8)), system: sa, from: tee.connector("south"), to: s.connector("neck"), points: [] });
    routes.branch(ctx, { id: "sa-1c-north-tap", trunk: tn.segment(1), level: l1, domain: "duct", size: routes.rect(inch(6), inch(6)), system: sa, height: ft(10), points: [at(12, 8), at(17, 8)], to: reg("sr-1c-ne", 18, 8, 0).connector("neck") });
    routes.branch(ctx, { id: "sa-1c-south-tap", trunk: ts.segment(1), level: l1, domain: "duct", size: routes.rect(inch(6), inch(6)), system: sa, height: ft(10), points: [at(12, -8), at(17, -8)], to: reg("sr-1c-se", 18, -8, 0).connector("neck") });
  });
  return model;
}

const TREE_PARTS = ["bt-1c", "sr-1c-n", "sr-1c-ne", "sr-1c-s", "sr-1c-se"];
const zOf = (m: ModelState, id: string): number[] => {
  const el = m.elements[id];
  if (el?.kind === "run_segment") return [el.start.z, el.end.z];
  if (el?.kind === "run_fitting") return [el.position.z, ...el.ports.map((p) => p.position.z)];
  if (el?.kind === "part") return [el.offsetMm];
  throw new Error(`${id} has no height`);
};

describe("routes.changeHeight: a supply tree and its terminals go up or down together (#1377)", () => {
  let before: ModelState;
  beforeAll(async () => {
    before = await treeModel();
  }, 120_000);

  it("the model it starts from is whole: the riser rises from 1C-AH straight up, every register and tap joined", () => {
    expect(validateModel(before)).toEqual([]);
    const riser = seg(before, "sa-1c-riser-s1");
    expect([riser.start.x, riser.start.y]).toEqual([riser.end.x, riser.end.y]);
    expect(riser.links.start).toEqual({ elementId: "ah-1c", port: "supply" });
    for (const id of TREE_PARTS) expect(Object.keys(part(before, id).links ?? {}).length).toBeGreaterThan(0);
  });

  it("the refusal the issue reports is gone: one move_elements lowers the runs, taps, tee and registers 250 mm and the riser shrinks at its top", async () => {
    const { model: after, batches } = await run(before, (ctx) => {
      const r = routes.changeHeight(ctx, { prefixes: ["sa-1c-"], by: units.mm(-250) });
      expect([...r.partIds].sort()).toEqual(TREE_PARTS);
      expect(r.stretchIds).toEqual(["sa-1c-riser-s1"]);
      expect(r.elementIds).not.toContain("ah-1c");
      expect(r.elementIds).not.toContain("sa-1c-riser-s1");
    });
    // One edit, one undo step.
    const sent = batches.flatMap((c) => (c.type === "batch_edits" ? c.commands : [c])) as readonly Command[];
    expect(sent).toEqual([expect.objectContaining({ type: "move_elements", delta: { x: 0, y: 0 }, dzMm: -250 })]);
    // Every level piece, fitting and tap is 250 mm lower; the parts' heights too.
    const level = [...ofKind(before, "run_segment", "sa-1c-"), ...ofKind(before, "run_fitting", "sa-1c-")].map((e) => e.id).filter((id) => id !== "sa-1c-riser-s1");
    expect(level.length).toBeGreaterThanOrEqual(8);
    for (const id of [...level, ...TREE_PARTS]) {
      const was = zOf(before, id);
      zOf(after, id).forEach((z, i) => expect(z).toBeCloseTo((was[i] ?? 0) - 250, 3));
    }
    // The riser keeps its foot on 1C-AH and loses 250 mm at its top; the air handler doesn't move.
    const r0 = seg(before, "sa-1c-riser-s1");
    const r1 = seg(after, "sa-1c-riser-s1");
    expect(r1.start).toEqual(r0.start);
    expect(r1.end.z).toBeCloseTo(r0.end.z - 250, 3);
    expect(part(after, "ah-1c")).toEqual(part(before, "ah-1c"));
    // Links are all still made; the model validates.
    for (const id of TREE_PARTS) expect(part(after, id).links).toEqual(part(before, id).links);
    expect(validateModel(after)).toEqual([]);
  });

  it("raising stretches the riser the other way, and naming the parts and fittings too gives the same move", async () => {
    const ids = [...ofKind(before, "run_segment", "sa-1c-"), ...ofKind(before, "run_fitting", "sa-1c-")].map((e) => e.id);
    const { model: after } = await run(before, (ctx) => {
      routes.changeHeight(ctx, { ids: [...ids, ...TREE_PARTS], by: units.in(6) });
    });
    expect(seg(after, "sa-1c-riser-s1").end.z).toBeCloseTo(seg(before, "sa-1c-riser-s1").end.z + 6 * IN, 3);
    expect(part(after, "bt-1c").offsetMm).toBeCloseTo(part(before, "bt-1c").offsetMm + 6 * IN, 3);
    expect(validateModel(after)).toEqual([]);
  });

  it("a drop that would shrink the riser below its shortest straight piece is refused, naming the riser", async () => {
    const riser = seg(before, "sa-1c-riser-s1");
    const length = riser.end.z - riser.start.z;
    const message = await refusalOf(before, (ctx) => routes.changeHeight(ctx, { prefixes: ["sa-1c-"], by: units.mm(-(length - 20)) }));
    expect(message).toContain("sa-1c-riser-s1");
    expect(message).toMatch(/shortest straight piece/);
  });

  it("a part joined to something that stays is not taken along: lowering only the north trunk would pull the tee part, and says so", async () => {
    const message = await refusalOf(before, (ctx) => routes.changeHeight(ctx, { prefixes: ["sa-1c-north"], by: units.mm(-250) }));
    expect(message).toMatch(/is connected and stays where it is/);
  });

  it("names what it can't move: an id that isn't a run or part", async () => {
    const message = await refusalOf(before, (ctx) => routes.changeHeight(ctx, { ids: ["L1"], by: units.mm(-250) }));
    expect(message).toContain('"L1"');
  });
});

describe("building.copyToLevels with a per-target dzMm (#1377)", () => {
  it.each(["linkTo", "coincident"])("keeps an existing register fixed when the copied run rejoins by %s", async (by) => {
    const { model: before } = await run(await treeModel(), (ctx) => {
      building.copyToLevels(ctx, { ids: ["sr-1c-ne"], fromToken: "1c", levels: ["L2"] });
    });
    const message = await refusalOf(before, (ctx) => {
      building.copyToLevels(ctx, {
        ids: ["sa-1c-north-tap-s1"], fromToken: "1c",
        levels: [{ level: "L2", dzMm: -70, ...(by === "linkTo" ? { linkTo: { "sr-1c-ne": "sr-2c-ne" } } : {}) }],
        ...(by === "coincident" ? { rejoin: "coincident" } : {}),
      });
    });
    expect(message).toMatch(/dzMm.*stays where it is/);
  }, 120_000);

  it("refuses a change that would propagate through a new link into an existing run", async () => {
    const { model: before } = await run(await treeModel(), (ctx) => {
      building.copyToLevels(ctx, { ids: ["sa-1c-north-tap-s1"], fromToken: "1c", levels: ["L2"] });
    });
    const message = await refusalOf(before, (ctx) => {
      building.copyToLevels(ctx, {
        ids: ["sr-1c-ne"], fromToken: "1c",
        levels: [{ level: "L2", dzMm: 125, linkTo: { "sa-1c-north-tap-s1": "sa-2c-north-tap-s1" } }],
      });
    });
    expect(message).toMatch(/dzMm.*sa-2c-north-tap-s1.*outside the copy/);
  }, 120_000);

  it("does not claim to stretch a lone plumb piece or stage a copy after a caught refusal", async () => {
    const before = await treeModel();
    const { model: after } = await run(before, (ctx) => {
      expect(() => building.copyToLevels(ctx, {
        ids: ["sa-1c-riser-s1"], fromToken: "1c",
        levels: [{ level: "L2", dzMm: -70, linkTo: { "ah-1c": "ah-2c" } }],
      })).toThrow(/dzMm.*nothing to move/);
      expect(() => building.copyToLevels(ctx, {
        prefixes: ["sa-1c-", "bt-1c", "sr-1c-"], fromToken: "1c",
        levels: [{ level: "L2", dzMm: -2400, linkTo: { "ah-1c": "ah-2c" } }],
      })).toThrow(/dzMm.*shortest straight piece/);
      // The successful retry must be able to use the same ids and connector.
      building.copyToLevels(ctx, {
        ids: ["sa-1c-riser-s1"], fromToken: "1c",
        levels: [{ level: "L2", linkTo: { "ah-1c": "ah-2c" } }],
      });
    });
    expect(seg(after, "sa-2c-riser-s1").links.start).toEqual({ elementId: "ah-2c", port: "supply" });
    expect(after.elements["bt-2c"]).toBeUndefined();
    expect(validateModel(after)).toEqual([]);
  }, 120_000);

  it("copies unit 1C to Level 2 joined to 2C-AH and 70 mm lower; the copied riser stretches, the source is untouched", async () => {
    const before = await treeModel();
    let stretched: readonly string[] = [];
    const { model: after } = await run(before, (ctx) => {
      const copy = building.copyToLevels(ctx, { prefixes: ["sa-1c-", "bt-1c", "sr-1c-"], levels: [{ level: "L2", token: "2c", linkTo: { "ah-1c": "ah-2c" }, dzMm: units.mm(-70) }], fromToken: "1c" });
      expect(copy.copies[0]?.dzMm).toBe(-70);
      expect(copy.openEnds).toBe(0);
      stretched = copy.copies[0]?.stretched ?? [];
    });
    expect(stretched).toEqual(["sa-2c-riser-s1"]);
    // The copy sits 70 mm lower than the source above its own floor; its riser runs from 2C-AH to 70 mm short of where the source's top is.
    expect(part(after, "bt-2c").offsetMm).toBeCloseTo(part(before, "bt-1c").offsetMm - 70, 3);
    expect(part(after, "sr-2c-ne").offsetMm).toBeCloseTo(part(before, "sr-1c-ne").offsetMm - 70, 3);
    const src = seg(before, "sa-1c-riser-s1");
    const copied = seg(after, "sa-2c-riser-s1");
    expect(copied.links.start).toEqual({ elementId: "ah-2c", port: "supply" });
    expect(copied.end.z - copied.start.z).toBeCloseTo(src.end.z - src.start.z - 70, 3);
    expect(fit(after, "sa-2c-north-tap-f1").position.z).toBeCloseTo(fit(before, "sa-1c-north-tap-f1").position.z - 70, 3);
    // The source on Level 1 hasn't moved.
    for (const id of ["sa-1c-riser-s1", "sa-1c-north-s1"]) expect(seg(after, id)).toEqual(seg(before, id));
    expect(validateModel(after)).toEqual([]);
  }, 120_000);
});
