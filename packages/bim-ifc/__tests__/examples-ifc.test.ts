/**
 * @jest-environment node
 *
 * IFC 4.3 export of three synthetic example buildings (#40). Each script in
 * packages/bim-script/examples runs with the script kit's own runner on an
 * empty model, its edits are committed through the kernel, and the exported
 * STEP text is read back. small-office's storey names, wall count and room
 * names are checked in packages/bim-mcp/__tests__/examples-run.test.ts (#50);
 * this file covers the rest of it, the duct run and the panel.
 */
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { danglingReferences, entityCounts, exportIfc, importIfc, readStep, type ReadEntity, type StepFile } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import electricalRoom from "../../bim-script/examples/electrical-room";
import rooftopUnit from "../../bim-script/examples/rooftop-unit";
import smallOffice from "../../bim-script/examples/small-office";
import { num, ofType, ref, refs, text } from "./a13a-ifc-support";

const FT = 304.8;
const IN = 25.4;
/** What a current server takes, as the tool server's slice features. */
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

/** Runs each script on an empty model in turn and commits its edits through the kernel. */
async function build(...scripts: ScriptDefinition[]): Promise<ModelState> {
  const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  for (const [i, def] of scripts.entries()) {
    const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: `sha256:examples-ifc-${i}` });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    for (const batch of out.batches) m.ok(batch);
  }
  return m.head;
}

const PROJECT = { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Synthetic examples" };
const TIME_STAMP = "2026-11-12T00:00:00";

/** The model's IFC 4.3 export and its checked STEP contents. */
function exported(model: ModelState): { source: string; file: StepFile } {
  const source = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text;
  const file = readStep(source);
  expect(file.schemas).toEqual(["IFC4X3_ADD2"]);
  expect(danglingReferences(file)).toEqual([]);
  return { source, file };
}

/** The entity at `#id`, or a failure naming it. */
function get(file: StepFile, id: number | undefined): ReadEntity {
  const e = id === undefined ? undefined : file.entities.get(id);
  if (!e) throw new Error(`no entity #${id}`);
  return e;
}

/** The only entity of a type. */
function only(file: StepFile, type: string): ReadEntity {
  const all = ofType(file, type);
  expect(all).toHaveLength(1);
  return get(file, all[0]?.id);
}

/** Property set name → property name → value, on an entity or (HasPropertySets) its type. */
function psets(file: StepFile, e: ReadEntity): Record<string, Record<string, unknown>> {
  const ids = ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(e.id)).map((r) => ref(r, 5));
  if (e.type.endsWith("TYPE")) ids.push(...refs(e, 5));
  const out: Record<string, Record<string, unknown>> = {};
  for (const set of ids.flatMap((id) => file.entities.get(id) ?? [])) {
    const props: Record<string, unknown> = {};
    for (const p of refs(set, set.type === "IFCPROPERTYSET" ? 4 : 5).flatMap((id) => file.entities.get(id) ?? [])) {
      const v = p.type === "IFCPROPERTYSINGLEVALUE" ? p.args[2] : p.args[3];
      props[text(p, 0) ?? "?"] = v?.kind === "typed" && "value" in v.value ? v.value.value : v?.kind === "number" ? v.value : null;
    }
    out[text(set, 2) ?? "?"] = props;
  }
  return out;
}

/** The entities a relationship of type `rel` ties to `of`: its owner at argument `owner`, its members at `members`. */
const related = (file: StepFile, rel: string, owner: number, members: number, of: number) => ofType(file, rel).filter((r) => ref(r, owner) === of).flatMap((r) => refs(r, members));

describe("small-office", () => {
  let model: ModelState;
  let source: string;
  let file: StepFile;
  beforeAll(async () => {
    model = await build(smallOffice);
    ({ source, file } = exported(model));
  });

  function readBack(input: string) {
    const empty: ModelState = { ...model, modelId: "small-office-readback", elements: {}, connections: [] };
    return importIfc(input, {
      model: empty, referenceId: "ref", sourceKey: "small-office", sourceId: "v1",
      label: "Small office", disciplines: ["architecture"],
    });
  }

  it("imports Level 2 at its original 12 ft elevation (#62)", () => {
    const back = readBack(source);
    const levels = back.records.filter((record) => record.kind === "level");
    expect(levels).toHaveLength(2);
    expect(levels.find((level) => level.name === "Level 2")?.elevationMm).toBeCloseTo(12 * FT, 6);
  });

  it("accounts for all 12 walls when one wall refers to a missing placement", () => {
    const walls = ofType(file, "IFCWALL");
    expect(walls).toHaveLength(12);
    const wall = walls[0]!;
    const guid = text(wall, 0)!;
    const line = source.split("\n").find((row) => row.startsWith(`#${wall.id}=IFCWALL(`))!;
    const placementAndBody = `,#${ref(wall, 5)},#${ref(wall, 6)},`;
    const damaged = source.replace(line, line.replace(placementAndBody, `,#999999,#${ref(wall, 6)},`));
    expect(danglingReferences(readStep(damaged))).toEqual([999999]);

    const intact = readBack(source);
    expect(intact.report.classes.find((c) => c.classId === "arch.wall")).toMatchObject({ converted: 12, linked: [] });
    const back = readBack(damaged);
    expect(back.records.filter((r) => r.kind === "wall")).toHaveLength(11);
    expect(back.converted.has(guid)).toBe(false);
    const row = back.report.classes.find((c) => c.classId === "arch.wall");
    expect(row).toMatchObject({
      converted: 11, linked: [{ count: 1, reason: expect.stringContaining(guid) }],
    });
    expect(row?.linked[0]?.reason).toMatch(/placement.*#999999.*missing/i);
    expect(back.report.converted + back.report.stayLinked).toBe(intact.report.converted + intact.report.stayLinked);
  });

  it("writes each storey at its elevation, with its six walls in it", () => {
    const storeys = ofType(file, "IFCBUILDINGSTOREY").sort((a, b) => (num(a, 9) ?? 0) - (num(b, 9) ?? 0));
    expect(storeys.map((s) => text(s, 2))).toEqual(["Level 1", "Level 2"]);
    expect(num(storeys[0], 9)).toBeCloseTo(0, 3);
    expect(num(storeys[1], 9)).toBeCloseTo(12 * FT, 3);
    for (const s of storeys) expect(related(file, "IFCRELCONTAINEDINSPATIALSTRUCTURE", 5, 4, s.id).filter((id) => file.entities.get(id)?.type === "IFCWALL")).toHaveLength(6);
  });

  it("sizes every door and window, and tags the entry door 101A", () => {
    const doors = ofType(file, "IFCDOOR");
    expect(doors.map((d) => [num(d, 8), num(d, 9)])).toEqual(Array(5).fill([2134, 36 * IN]));
    expect(doors.filter((d) => text(d, 7) !== null).map((d) => [text(d, 2), text(d, 7)])).toEqual([["101A", "101A"]]);
    expect(ofType(file, "IFCWINDOW").map((w) => [num(w, 8), num(w, 9)])).toEqual(Array(6).fill([5 * FT, 4 * FT]));
  });

  it("gives every room its number as Reference and a floor area", () => {
    for (const space of ofType(file, "IFCSPACE")) {
      const sets = psets(file, space);
      expect(sets.Pset_SpaceCommon?.Reference).toBe(text(space, 2));
      expect(sets.Qto_SpaceBaseQuantities?.NetFloorArea).toBeGreaterThan(10);
    }
  });
});

describe("rooftop-unit", () => {
  let file: StepFile;
  beforeAll(async () => {
    file = exported(await build(rooftopUnit)).file;
  });

  it("writes the duct run: four segments swept at the sized section and two elbows, each run in its system with the unit", () => {
    expect(entityCounts(file)).toMatchObject({ IFCDUCTSEGMENT: 4, IFCDUCTFITTING: 2, IFCUNITARYEQUIPMENT: 1 });
    const sections = ofType(file, "IFCDUCTSEGMENT").map((seg) => {
      const rep = get(file, refs(get(file, ref(seg, 6)), 2)[0]);
      const profile = get(file, ref(get(file, refs(rep, 3)[0]), 0));
      expect(text(seg, 2)).toMatch(/ mm (Supply air|Return air)$/);
      expect(psets(file, seg).Pset_DuctSegmentTypeCommon).toEqual({
        NominalDiameterOrWidth: num(profile, 3), NominalHeight: num(profile, 4),
      });
      return [num(profile, 3), num(profile, 4)];
    });
    // 4000 CFM at 12 in deep: wider than 20 in.
    expect(new Set(sections.map(String)).size).toBe(1);
    expect(sections[0]?.[0]).toBeGreaterThan(20 * IN);
    expect(sections[0]?.[1]).toBe(305);
    const systems = ofType(file, "IFCDISTRIBUTIONSYSTEM");
    expect(systems.map((s) => [text(s, 2), text(s, 6)]).sort()).toEqual([["Return air", "AIRCONDITIONING"], ["Supply air", "AIRCONDITIONING"]]);
    for (const s of systems) {
      const members = related(file, "IFCRELASSIGNSTOGROUP", 6, 4, s.id).map((id) => file.entities.get(id)?.type);
      expect(members.sort()).toEqual(["IFCDUCTFITTING", "IFCDUCTSEGMENT", "IFCDUCTSEGMENT", "IFCUNITARYEQUIPMENT"]);
    }
  });

  it("joins the unit's supply and return ports to a duct port each", () => {
    const unit = only(file, "IFCUNITARYEQUIPMENT");
    expect(text(unit, 2)).toBe("RTU-1");
    const unitPorts = related(file, "IFCRELNESTS", 4, 5, unit.id);
    const ductPorts = new Set(ofType(file, "IFCDUCTSEGMENT").flatMap((s) => related(file, "IFCRELNESTS", 4, 5, s.id)));
    const partners = ofType(file, "IFCRELCONNECTSPORTS").flatMap((c) => (unitPorts.includes(ref(c, 4)) ? [ref(c, 5)] : unitPorts.includes(ref(c, 5)) ? [ref(c, 4)] : []));
    expect(unitPorts).toHaveLength(2);
    expect(partners.filter((p) => ductPorts.has(p))).toHaveLength(2);
  });
});

/** After electrical-room: two of the panel's own instance parameters, set as an agent's script would. */
const setPanelValues = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "service_link"], partTypes: ["builtin:panelboard-*"] },
  parameters: {},
  run(ctx) {
    const panel = ctx.model.ofKind("part").find((p) => p.kind === "part" && p.mark === "LP-1");
    if (!panel) throw new Error("no LP-1");
    ctx.edit({ type: "set_parameters", id: panel.id, scope: "instance", values: { panel_name: "LP-1 synthetic", aic: 22000 } });
  },
});

describe("electrical-room", () => {
  let file: StepFile;
  let board: ReadEntity;
  beforeAll(async () => {
    file = exported(await build(electricalRoom, setPanelValues)).file;
    board = only(file, "IFCELECTRICDISTRIBUTIONBOARD");
  });

  it("writes one board named and tagged LP-1, where the script put it", () => {
    expect(entityCounts(file)).toMatchObject({ IFCELECTRICDISTRIBUTIONBOARD: 1, IFCDISTRIBUTIONCIRCUIT: 2 });
    expect([text(board, 2), text(board, 7)]).toEqual(["LP-1", "LP-1"]);
    const point = get(file, ref(get(file, ref(get(file, ref(board, 5)), 1)), 0)).args[0];
    const xyz = point?.kind === "list" ? point.items.map((c) => (c.kind === "number" ? c.value : NaN)) : [];
    expect(xyz.map((c) => Math.round(c * 10) / 10)).toEqual([2 * FT, 13.75 * FT, 4 * FT]);
  });

  it("types the board by its panelboard type, with its rated voltage and ratings", () => {
    const rel = ofType(file, "IFCRELDEFINESBYTYPE").find((r) => refs(r, 4).includes(board.id));
    const type = get(file, rel && ref(rel, 5));
    expect([type.type, text(type, 2)]).toEqual(["IFCELECTRICDISTRIBUTIONBOARDTYPE", "125A 120/208V 1-phase 3-wire 30 circuit, main breaker"]);
    const sets = psets(file, type);
    expect(sets.Pset_ElectricalDeviceCommon?.RatedVoltage).toBe(208);
    expect(sets.MutinyBIM_Parameters).toMatchObject({ "Bus rating": 125, Circuits: 30, Mains: "125A MCB", Phases: "1" });
  });

  it("writes the parameters a script set on the board", () => {
    expect(Object.assign({}, ...Object.values(psets(file, board)))).toMatchObject({ "Panel name": "LP-1 synthetic", "Short-circuit rating": 22000 });
  });

  it.each(["unrated", "other-adapter"])("omits the electrical rating for %s links", async (mode) => {
    const model = await build(electricalRoom);
    const elements = Object.fromEntries(Object.entries(model.elements).map(([id, element]) => [
      id, element.kind === "service_link" ? {
        ...element,
        ...(mode === "unrated" ? { electrical: undefined } : { adapter: "sample-other" }),
      } : element,
    ]));
    const output = exported({ ...model, elements }).file;
    const circuits = ofType(output, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits).toHaveLength(2);
    for (const circuit of circuits) {
      expect(psets(output, circuit).MutinyBIM_Circuit?.Rating).toBeUndefined();
      expect(related(output, "IFCRELASSIGNSTOGROUP", 6, 4, circuit.id).length).toBeGreaterThan(1);
    }
  });

  it("writes each stored 20 A circuit rating with an ampere unit (#64)", () => {
    const circuits = ofType(file, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits).toHaveLength(2);
    for (const circuit of circuits) {
      expect(psets(file, circuit).MutinyBIM_Circuit?.Rating).toBe(20);
      const set = ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((rel) => refs(rel, 4).includes(circuit.id))
        .map((rel) => get(file, ref(rel, 5))).find((entry) => text(entry, 2) === "MutinyBIM_Circuit");
      if (!set) throw new Error("Missing circuit properties");
      const rating = refs(set, 4).map((id) => get(file, id)).find((entry) => text(entry, 0) === "Rating");
      expect(rating?.args[2]).toEqual({ kind: "typed", type: "IFCELECTRICCURRENTMEASURE", value: { kind: "number", value: 20 } });
    }
    expect(ofType(file, "IFCSIUNIT").some((unit) => text(unit, 1) === "ELECTRICCURRENTUNIT" && text(unit, 3) === "AMPERE")).toBe(true);
  });

  /** The MutinyBIM_Circuit property named `name` on a circuit, as the STEP entity. */
  const circuitProperty = (f: StepFile, circuit: ReadEntity, name: string): ReadEntity | undefined => {
    const set = ofType(f, "IFCRELDEFINESBYPROPERTIES").filter((rel) => refs(rel, 4).includes(circuit.id))
      .map((rel) => get(f, ref(rel, 5))).find((entry) => text(entry, 2) === "MutinyBIM_Circuit");
    if (!set) throw new Error("Missing circuit properties");
    return refs(set, 4).map((id) => get(f, id)).find((entry) => text(entry, 0) === name);
  };

  it("names each circuit's source by the board's GlobalId, and the port that feeds it", () => {
    const circuits = ofType(file, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits).toHaveLength(2);
    const globalId = text(board, 0);
    expect(globalId).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/);
    for (const circuit of circuits) {
      expect(circuitProperty(file, circuit, "Source")?.args[2]).toEqual({ kind: "typed", type: "IFCLABEL", value: { kind: "string", value: globalId } });
      expect(circuitProperty(file, circuit, "SourcePort")?.args[2]).toEqual({ kind: "typed", type: "IFCLABEL", value: { kind: "string", value: "bus" } });
      // The value finds exactly one entity in the file: the board, which is also in the circuit's group.
      const source = psets(file, circuit).MutinyBIM_Circuit?.Source;
      const found = [...file.entities.values()].filter((e) => text(e, 0) === source && e.args[1]?.kind !== "string");
      expect(found.map((e) => e.id)).toEqual([board.id]);
      expect(related(file, "IFCRELASSIGNSTOGROUP", 6, 4, circuit.id)).toContain(board.id);
    }
  });

  it("leaves out the source and its port when the source is not in the file", async () => {
    const model = await build(electricalRoom);
    const panel = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === "LP-1");
    if (!panel) throw new Error("no LP-1");
    const elements = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== panel.id));
    const output = exported({ ...model, elements }).file;
    expect(ofType(output, "IFCELECTRICDISTRIBUTIONBOARD")).toHaveLength(0);
    const circuits = ofType(output, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits).toHaveLength(2);
    for (const circuit of circuits) {
      const set = psets(output, circuit).MutinyBIM_Circuit ?? {};
      expect(set).toMatchObject({ Role: "branch", Adapter: "electrical" });
      expect(Object.keys(set)).not.toContain("Source");
      expect(Object.keys(set)).not.toContain("SourcePort");
    }
  });

  it("a stored circuit with no source port still exports, with the source and no port", async () => {
    const model = await build(electricalRoom);
    const elements = Object.fromEntries(
      Object.entries(model.elements).map(([id, e]) => {
        const source: unknown = Reflect.get(e, "source");
        if (e.kind !== "service_link" || !source || typeof source !== "object") return [id, e];
        const { port: _port, ...rest } = source as Record<string, unknown>;
        return [id, { ...e, source: rest }];
      }),
    ) as typeof model.elements;
    const output = exported({ ...model, elements }).file;
    const circuits = ofType(output, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits).toHaveLength(2);
    for (const circuit of circuits) {
      const set = psets(output, circuit).MutinyBIM_Circuit ?? {};
      expect(Object.keys(set)).toContain("Source");
      expect(Object.keys(set)).not.toContain("SourcePort");
    }
  });

  it("writes one circuit per room, each grouping the board, and every outlet in one", () => {
    const circuits = ofType(file, "IFCDISTRIBUTIONCIRCUIT");
    expect(circuits.map((c) => text(c, 2)).sort()).toEqual(["Bedroom receptacles", "Living room receptacles"]);
    const members = circuits.map((c) => related(file, "IFCRELASSIGNSTOGROUP", 6, 4, c.id));
    for (const m of members) expect(m).toContain(board.id);
    const outlets = ofType(file, "IFCOUTLET").map((o) => o.id);
    expect(outlets.length).toBeGreaterThanOrEqual(6);
    expect(outlets.filter((o) => members.filter((m) => m.includes(o)).length !== 1)).toEqual([]);
  });
});
