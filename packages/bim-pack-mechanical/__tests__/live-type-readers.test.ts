// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Soft-deleted part types (`deleted: true`) must not leak stale definitions,
 * connector sizes, type defaults, sections, speeds or pressure drops through
 * mechanical pack readers. Every case compares live, soft-deleted, missing
 * and type-only-restored states, while preserving intentional missing-type
 * fallbacks and dependency tracking.
 */
import { pinSpaceUse } from "@permitzip/bim-calc";
import {
  DEFAULT_SETTINGS,
  asElementId,
  builtinPartType,
  insertPartOnRun,
  planCommit,
  resolveField,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type ParamValue,
  type PartConnector,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS, spaceUseCatalog } from "@permitzip/bim-library";
import {
  PA_PER_IN_WC,
  PressureEngine,
  VentilationEngine,
  airSourceRole,
  evaluateMultiZoneSystemFromModel,
  mechanicalAdapter,
  partPressureEntry,
  partPressureLabel,
  renderVentilationTable,
  scheduledUnitAirflows,
  unitDescription,
} from "../src";
import { systemZoneReads, systemZonesOf } from "../src/calc/ventilation/system-zones";
import { CREATE_CONTROL_POINTS } from "../src/controls/points";
import { controlsIndexOf, sectionsOf } from "../src/controls/resolve";
import { sequenceProgramOf } from "../src/sequence/program";
import { exhaustCfmOf, unitFactsOf, unitPointsOf } from "../src/sequence/unit";


const FT = 304.8;
const IN = 25.4;
const L1 = asElementId("lvl-1");
const base = { version: 1, authoredRev: {} } as const;
const { catalog } = spaceUseCatalog();

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `lt-${++seq}`,
          baseRevision: model.revision,
          actor: { id: "sam", name: "Sam", kind: "human" },
          command,
        },
        () => "2026-12-29T14:00:00.000Z",
      ),
  );
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}

function softDelete(elements: ModelState["elements"], id: string): ModelState["elements"] {
  const el = elements[id];
  if (!el) throw new Error(`missing ${id}`);
  return { ...elements, [id]: { ...el, deleted: true } as BimElement };
}

function omitElement(elements: ModelState["elements"], id: string): ModelState["elements"] {
  const next = { ...elements };
  delete next[id];
  return next;
}

function restoreElement(elements: ModelState["elements"], original: ModelState["elements"], id: string): ModelState["elements"] {
  const el = original[id];
  if (!el) throw new Error(`missing original ${id}`);
  return { ...elements, [id]: el };
}

const ductPort = (
  id: string,
  systemKind: string,
  flowDirection: "in" | "out",
  extra: Partial<PartConnector> = {},
): PartConnector => ({
  id,
  label: id,
  domain: "duct",
  systemKind,
  position: [0, 0, 0],
  direction: [0, 0, 1],
  shape: "round",
  diameter: 254,
  flowDirection,
  ...extra,
});

const makePartType = (
  id: string,
  category: PartTypeDefinition["category"],
  connectors: PartConnector[],
  extra: Partial<PartTypeDefinition> = {},
): PartTypeElement => ({
  ...base,
  id: asElementId(id),
  kind: "part_type",
  definition: {
    familyName: extra.familyName ?? id,
    typeName: extra.typeName ?? id,
    category,
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors,
    geometry: [],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
    ...extra,
  },
});

const makePart = (
  id: string,
  typeId: string,
  xFt: number,
  values: Record<string, ParamValue> = {},
  links: Readonly<Record<string, readonly [string, string]>> = {},
): PartInstance => ({
  ...base,
  id: asElementId(id),
  kind: "part",
  typeId: asElementId(typeId),
  levelId: L1,
  position: { x: xFt * FT, y: 12 * FT },
  offsetMm: 0,
  rotationDeg: 0,
  mark: id.toUpperCase(),
  values,
  links: Object.fromEntries(
    Object.entries(links).map(([at, [elementId, to]]) => [at, { elementId: asElementId(elementId), port: to }]),
  ),
});

const spaceUse = (useId: string) => {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  const use = row && pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (!row || !use || typeof use === "string") throw new Error(useId);
  return use;
};

const makeSpace = (id: string, number: string, name: string, useId: string, xFt: number, widthFt: number): BimElement => {
  const [x0, x1, d] = [xFt * FT, (xFt + widthFt) * FT, 25 * FT];
  return {
    ...base,
    id: asElementId(id),
    kind: "space",
    number,
    name,
    levelId: L1,
    use: spaceUse(useId),
    bounds: {
      kind: "outline",
      outline: [
        { x: x0, y: 0 },
        { x: x1, y: 0 },
        { x: x1, y: d },
        { x: x0, y: d },
      ],
    },
    origin: { kind: "drawn" },
  };
};

const makeZone = (
  id: string,
  name: string,
  spaceIds: readonly string[],
  servedBy: string,
  values?: Record<string, ParamValue>,
): BimElement => ({
  ...base,
  id: asElementId(id),
  kind: "zone",
  name,
  purpose: "thermal",
  spaceIds: spaceIds.map(asElementId),
  servedBy: asElementId(servedBy),
  ...(values ? { values } : {}),
});

const toElements = (list: readonly BimElement[]): ModelState["elements"] =>
  Object.fromEntries(list.map((el) => [el.id, el]));

const emptyModel = (modelId: string, elements: ModelState["elements"]): ModelState => ({
  modelId,
  revision: 0 as ModelState["revision"],
  elements,
  connections: [],
  settings: DEFAULT_SETTINGS,
});

describe("multi-zone ventilation and recirculation with soft-deleted part types", () => {
  const numParams = (names: readonly string[]) =>
    names.map((name) => ({ name, label: name, kind: "number" as const, unit: "cfm" as const }));

  it("drops type-sourced scheduledUnitAirflows while matching missing-type fallback for instance values", () => {
    const unitType = makePartType(
      "t-rtu",
      "mechanical_equipment",
      [
        ductPort("sa", "supply_air", "out"),
        ductPort("oa", "outside_air", "in"),
      ],
      {
        typeParams: numParams(["supply_cfm", "outdoor_cfm", "min_outdoor_cfm", "heating_outdoor_cfm"]),
        typeValues: { supply_cfm: 2000, outdoor_cfm: 500, min_outdoor_cfm: 450, heating_outdoor_cfm: 350 },
      },
    );
    const unit = makePart("rtu-1", "t-rtu", 0, { outdoor_cfm: 600 });
    const live = toElements([unitType, unit]);
    const deleted = softDelete(live, "t-rtu");
    const missing = omitElement(live, "t-rtu");
    const restored = restoreElement(deleted, live, "t-rtu");

    expect(scheduledUnitAirflows(live, unit)).toEqual({
      heatingOutdoorCfm: 350,
      supplyCfm: 2000,
      outdoorCfm: 600,
      minimumOutdoorCfm: 450,
    });
    expect(scheduledUnitAirflows(missing, unit)).toEqual({
      heatingOutdoorCfm: null,
      supplyCfm: null,
      outdoorCfm: 600,
      minimumOutdoorCfm: null,
    });
    // Fields in a schedule must agree with the airflow calculation, including an instance override.
    expect(resolveField(deleted, unit.id, "param.supply_cfm").value).toBeNull();
    expect(resolveField(deleted, unit.id, "param.outdoor_cfm").value).toBe(600);
    expect(resolveField(restored, unit.id, "param.supply_cfm").value).toBe(2000);
    expect(scheduledUnitAirflows(deleted, unit)).toEqual(scheduledUnitAirflows(missing, unit));
    expect(scheduledUnitAirflows(restored, unit)).toEqual(scheduledUnitAirflows(live, unit));
  });

  it("counts only live supply diffusers and watches for restoration of a deleted instance", () => {
    const engine = new VentilationEngine({ uses: catalog });
    const live = toElements([
      { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 },
      makePartType("t-rtu", "mechanical_equipment", [ductPort("sa", "supply_air", "out")]),
      makePartType("t-sd", "air_terminal", [ductPort("neck", "supply_air", "in")], { instanceParams: numParams(["airflow"]) }),
      makeSpace("class", "101", "Classroom", "classroom_5_8", 0, 30),
      makeSpace("art", "102", "Art room", "art_classroom", 35, 30),
      makeZone("z-class", "Class", ["class"], "rtu"),
      makeZone("z-art", "Art", ["art"], "rtu", { supply_cfm: 800 }),
      makePart("rtu", "t-rtu", -10, { outdoor_cfm: 1000 }),
      makePart("sd-1", "t-sd", 10, { airflow: 1200 }),
      makePart("sd-2", "t-sd", 20, { airflow: 300 }),
    ]);
    const run = (elements: ModelState["elements"]) =>
      evaluateMultiZoneSystemFromModel(elements, asElementId("rtu"), { engine, standard: "ashrae_62_1" });

    const deleted = softDelete(live, "sd-2");
    expect(run(live).vpsCfm).toBe(2300);
    expect(run(deleted).vpsCfm).toBe(2000);
    expect(run(deleted)).toEqual(run(omitElement(live, "sd-2")));
    const table = renderVentilationTable(emptyModel("zones", deleted), { kind: "ventilation", scope: { kind: "model" } }, engine);
    expect(table.dependsOn).toContain("sd-2");
    expect(run(restoreElement(deleted, live, "sd-2")).vpsCfm).toBe(2300);
  });

  it("excludes soft-deleted supply and return terminal types without triggering the missing-type fallback", () => {
    const engine = new VentilationEngine({ uses: catalog });
    const unitType = makePartType(
      "t-rtu",
      "mechanical_equipment",
      [ductPort("sa", "supply_air", "out"), ductPort("oa", "outside_air", "in")],
      { instanceParams: numParams(["outdoor_cfm"]) },
    );
    const supplyType = makePartType(
      "t-sd",
      "air_terminal",
      [ductPort("neck", "supply_air", "in", { flow: { param: "airflow" } })],
      { instanceParams: numParams(["airflow"]) },
    );
    const returnType = makePartType(
      "t-rg",
      "air_terminal",
      [ductPort("neck", "return_air", "out", { flow: { param: "airflow" } })],
      { instanceParams: numParams(["airflow"]) },
    );
    const live = toElements([
      { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 },
      unitType,
      supplyType,
      returnType,
      makeSpace("sp-class", "101", "Classroom", "classroom_5_8", 0, 30),
      makeSpace("sp-office", "102", "Art room", "art_classroom", 35, 30),
      makeZone("z-class", "Class", ["sp-class"], "rtu-1"),
      makeZone("z-office", "Office", ["sp-office"], "rtu-1", { supply_cfm: 800 }),
      makePart("rtu-1", "t-rtu", -10, { outdoor_cfm: 1000 }),
      makePart("sd-1", "t-sd", 10, { airflow: 1200 }),
      makePart("rg-1", "t-rg", 20, { airflow: 500 }),
    ]);

    const run = (els: ModelState["elements"]) =>
      evaluateMultiZoneSystemFromModel(els, asElementId("rtu-1"), { engine, standard: "ashrae_62_1" });

    // Live: only SD-1 (1200 cfm) feeds Classroom; RG-1 (500 cfm) is return and excluded.
    expect(run(live).zones.find((z) => z.zoneId === "z-class")?.primaryAirflowVpzCfm).toBe(1200);

    // Soft-deleting the return grille type must NOT flip it into a 500 cfm supply diffuser.
    const deletedReturn = softDelete(live, "t-rg");
    expect(run(deletedReturn).zones.find((z) => z.zoneId === "z-class")?.primaryAirflowVpzCfm).toBe(1200);

    // Soft-deleting the supply diffuser type drops SD-1 so Class lacks supply airflow.
    const deletedSupply = softDelete(live, "t-sd");
    expect(run(deletedSupply).issues.some((i) => i.message.includes("primary airflow Vpz is missing"))).toBe(true);
    // Dependency tracking keeps the placed terminal and its deleted type for restoration invalidation.
    expect(systemZoneReads(deletedSupply, asElementId("rtu-1"))).toEqual(
      expect.arrayContaining([asElementId("sd-1"), asElementId("t-sd")]),
    );

    // A truly missing type keeps the intentional minimal-model fallback (part.values.airflow).
    const missingSupply = omitElement(live, "t-sd");
    expect(run(missingSupply).zones.find((z) => z.zoneId === "z-class")?.primaryAirflowVpzCfm).toBe(1200);

    // An edit to the instance alone still changes a type-less diffuser's contribution.
    const changedSupply = { ...missingSupply, "sd-1": makePart("sd-1", "t-sd", 10, { airflow: 900 }) };
    expect(run(changedSupply).zones.find((z) => z.zoneId === "z-class")?.primaryAirflowVpzCfm).toBe(900);
    const table = renderVentilationTable(emptyModel("zones", missingSupply), { kind: "ventilation", scope: { kind: "model" } }, engine);
    expect(table.dependsOn).toEqual(expect.arrayContaining(["sd-1", "t-sd"]));

    // Type-only restoration brings SD-1 back.
    const restoredSupply = restoreElement(deletedSupply, live, "t-sd");
    expect(run(restoredSupply).zones.find((z) => z.zoneId === "z-class")?.primaryAirflowVpzCfm).toBe(1200);
  });

  it("stops reading fan_speeds from soft-deleted unit types in recirculation checks and ignores soft-deleted duct-only air sources", () => {
    const engine = new VentilationEngine({ uses: catalog });
    const unitType = makePartType(
      "t-unit",
      "mechanical_equipment",
      [
        ductPort("sa1", "supply_air", "out"),
        ductPort("sa2", "supply_air", "out"),
        ductPort("oa", "outside_air", "in"),
      ],
      {
        typeParams: [{ name: "fan_speeds", label: "Fan speeds", kind: "number" }],
        typeValues: { fan_speeds: 2 },
        instanceParams: numParams(["outdoor_cfm"]),
      },
    );
    const otherType = makePartType(
      "t-other",
      "mechanical_equipment",
      [ductPort("sa", "supply_air", "out"), ductPort("oa", "outside_air", "in")],
      { instanceParams: numParams(["outdoor_cfm"]) },
    );
    const diffType = makePartType(
      "t-diff",
      "air_terminal",
      [ductPort("neck", "supply_air", "in", { flow: { param: "airflow" } })],
      { instanceParams: numParams(["airflow"]) },
    );
    const live = toElements([
      { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 },
      unitType,
      otherType,
      diffType,
      makeSpace("class", "104", "Classroom", "classroom_5_8", 0, 36),
      makeSpace("art", "105", "Art room", "art_classroom", 40, 40),
      makePart("rtu-1", "t-unit", -50, { outdoor_cfm: 700 }, { sa1: ["sd-1", "neck"], sa2: ["sd-2", "neck"] }),
      makePart("sd-1", "t-diff", 5, { airflow: 1875 }, { neck: ["rtu-1", "sa1"] }),
      makePart("sd-2", "t-diff", 45, { airflow: 575 }, { neck: ["rtu-1", "sa2"] }),
      // Duct-only second unit feeding SD-3 inside the art room (not named in any zone.servedBy).
      makePart("rtu-2", "t-other", -60, { outdoor_cfm: 200 }, { sa: ["sd-3", "neck"] }),
      makePart("sd-3", "t-diff", 55, { airflow: 300 }, { neck: ["rtu-2", "sa"] }),
      makeZone("z", "East rooms", ["class", "art"], "rtu-1"),
    ]);

    const recircWords = (els: ModelState["elements"]) => {
      const r = evaluateMultiZoneSystemFromModel(els, asElementId("rtu-1"), { engine, standard: "imc" }).recirculation;
      return [...(r?.steps ?? []).map((s) => s.detail), ...(r?.issues ?? []).map((i) => i.message)].join("\n");
    };

    expect(recircWords(live)).toContain("states 2 fan speeds");
    expect(recircWords(omitElement(live, "t-unit"))).not.toContain("states 2 fan speeds");
    const deletedUnit = softDelete(live, "t-unit");
    expect(recircWords(deletedUnit)).not.toContain("states 2 fan speeds");
    expect(recircWords(restoreElement(deletedUnit, live, "t-unit"))).toContain("states 2 fan speeds");

    const zoned = (els: ModelState["elements"]) => {
      const z = els["z"];
      if (z?.kind !== "zone") throw new Error("zone");
      return systemZonesOf({
        elements: els,
        reader: engine,
        standard: "imc",
        unitId: asElementId("rtu-1"),
        zones: [z],
        statedCfm: () => null,
        roomDiffusers: () => ({ count: 2, cfm: 875 }),
        unitAirflows: (u) => scheduledUnitAirflows(els, u),
        statesWholeZone: () => false,
      });
    };

    expect(zoned(live).notes.some((n) => n.includes("RTU-2"))).toBe(true);
    expect(zoned(omitElement(live, "t-other")).notes.some((n) => n.includes("RTU-2"))).toBe(false);
    const deletedOther = softDelete(live, "t-other");
    expect(zoned(deletedOther).notes.some((n) => n.includes("RTU-2"))).toBe(false);
    expect(systemZoneReads(deletedOther, asElementId("rtu-1"))).toContain("t-other");
    expect(systemZoneReads(omitElement(live, "t-other"), asElementId("rtu-1"))).toContain("t-other");
    expect(zoned(restoreElement(deletedOther, live, "t-other")).notes.some((n) => n.includes("RTU-2"))).toBe(true);
  });
});

describe("equipment description, controls, sequence and mechanical adapter with soft-deleted part types", () => {
  it("treats soft-deleted unit and fan types as missing across unitDescription, controls, sequence and adapter", () => {
    const rtuType = makePartType(
      "t-rtu",
      "mechanical_equipment",
      [
        ductPort("supply", "supply_air", "out", { flow: 1600 }),
        ductPort("return", "return_air", "in", { openAsDesigned: true, endType: "mechanical.plenum" }),
        ductPort("oa", "outside_air", "in", { flow: 400 }),
      ],
      {
        familyName: "Rooftop unit",
        typeName: "RTU-1600",
        typeParams: [{ name: "cooling_stage_1_airflow_cfm", label: "Stage 1", kind: "number", unit: "cfm" }],
        typeValues: { cooling_stage_1_airflow_cfm: 1000 },
        sections: [
          { id: "ctrl", name: "Controls", role: "controls", order: 0 },
          { id: "fan", name: "Supply fan", role: "fan", order: 1 },
          { id: "cool", name: "Cooling coil", role: "cooling_coil", order: 2, params: { medium: "dx", stages: 1 } },
        ],
      },
    );
    const fanType = makePartType(
      "t-fan",
      "mechanical_equipment",
      [ductPort("in", "exhaust_air", "in", { flow: 300 })],
      {
        familyName: "Exhaust fan",
        typeName: "EF-300",
        typeParams: [{ name: "exhaust_cfm", label: "Exhaust airflow", kind: "number", unit: "cfm" }],
        typeValues: { exhaust_cfm: 300 },
        sections: [{ id: "fan", name: "Fan", role: "fan", order: 0 }],
      },
    );
    const diffType = makePartType(
      "t-diff",
      "air_terminal",
      [ductPort("neck", "supply_air", "in", { flow: 200 })],
      { familyName: "Supply diffuser", typeName: "SD" },
    );

    let m = emptyModel("seq-live-types", toElements([{ ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 }, rtuType, fanType, diffType]));
    m = commit(m, { type: "place_part", partId: "rtu", typeId: "t-rtu", levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "RTU-1" });
    m = commit(m, { type: "place_part", partId: "ef", typeId: "t-fan", levelId: "lvl-1", position: { x: 10 * FT, y: 0 }, mark: "EF-1" });
    m = commit(m, { type: "place_part", partId: "sd", typeId: "t-diff", levelId: "lvl-1", position: { x: 20 * FT, y: 0 }, mark: "SD-1" });
    m = commit(m, {
      type: CREATE_CONTROL_POINTS,
      points: [
        { id: "rtu-sf-proof", hostId: "rtu", sectionId: "fan", name: "Fan proof", tag: "SF-P", type: "BI", purpose: "supply_fan.proof" },
        { id: "ef-start", hostId: "ef", sectionId: "fan", name: "EF start", tag: "EF-C", type: "BO", purpose: "fan.start", interlockIds: ["rtu-sf-proof"] },
      ],
    } as unknown as Command);

    const live = m.elements;
    const rtu = live["rtu"] as PartInstance;
    const ef = live["ef"] as PartInstance;
    const sd = live["sd"] as PartInstance;

    // Live baseline.
    expect(unitDescription(live, "rtu")?.airflow.supply.cfm).toBe(1600);
    expect(unitFactsOf(live, "rtu")?.airflow.stages).toEqual([1000]);
    expect(sequenceProgramOf(live, "rtu")).not.toBeNull();
    expect(sectionsOf(live, rtu).map((s) => s.id)).toEqual(["ctrl", "fan", "cool"]);
    expect(controlsIndexOf(live).byId.get("rtu-sf-proof")?.problems).toEqual([]);
    expect(exhaustCfmOf(live, ef)).toBe(300);
    expect(unitPointsOf(live, "rtu").exhaust.map((p) => p.host?.id)).toEqual(["ef"]);
    expect(airSourceRole(live, rtu)).toBe("equipment");
    expect(mechanicalAdapter.source(live, rtu)).not.toBeNull();
    expect(mechanicalAdapter.connectors(live, rtu)).toEqual(["supply", "return", "oa"]);
    expect(mechanicalAdapter.inferMemberConnector?.(live, rtu, sd)).toBe("neck");

    // Soft-deleted unit type matches missing unit type.
    const deletedRtu = softDelete(live, "t-rtu");
    const missingRtu = omitElement(live, "t-rtu");
    expect(unitDescription(deletedRtu, "rtu")).toBeNull();
    expect(unitDescription(missingRtu, "rtu")).toBeNull();
    expect(unitFactsOf(deletedRtu, "rtu")).toBeNull();
    expect(unitFactsOf(missingRtu, "rtu")).toBeNull();
    expect(sequenceProgramOf(deletedRtu, "rtu")).toBeNull();
    expect(sequenceProgramOf(missingRtu, "rtu")).toBeNull();
    expect(sectionsOf(deletedRtu, rtu)).toEqual([]);
    expect(sectionsOf(missingRtu, rtu)).toEqual([]);
    expect(controlsIndexOf(deletedRtu).byId.get("rtu-sf-proof")?.problems.map((p) => p.kind)).toEqual(["no_section", "no_controller"]);
    expect(controlsIndexOf(missingRtu).byId.get("rtu-sf-proof")?.problems.map((p) => p.kind)).toEqual(["no_section", "no_controller"]);
    expect(airSourceRole(deletedRtu, rtu)).toBeNull();
    expect(airSourceRole(missingRtu, rtu)).toBeNull();
    expect(mechanicalAdapter.source(deletedRtu, rtu)).toBeNull();
    expect(mechanicalAdapter.connectors(deletedRtu, rtu)).toEqual([]);
    expect(mechanicalAdapter.inferMemberConnector?.(deletedRtu, rtu, sd)).toBeUndefined();

    // Soft-deleted fan type drops exhaust_cfm and exhaust interlock classification.
    const deletedFan = softDelete(live, "t-fan");
    const missingFan = omitElement(live, "t-fan");
    expect(exhaustCfmOf(deletedFan, ef)).toBeNull();
    expect(exhaustCfmOf(missingFan, ef)).toBeNull();
    expect(unitPointsOf(deletedFan, "rtu").exhaust).toEqual([]);
    expect(unitPointsOf(missingFan, "rtu").exhaust).toEqual([]);

    // Type-only restoration restores everything without touching the placed parts.
    const restoredRtu = restoreElement(deletedRtu, live, "t-rtu");
    expect(unitDescription(restoredRtu, "rtu")?.airflow.supply.cfm).toBe(1600);
    expect(sequenceProgramOf(restoredRtu, "rtu")).not.toBeNull();
    expect(airSourceRole(restoredRtu, rtu)).toBe("equipment");
    expect(controlsIndexOf(restoredRtu).byId.get("rtu-sf-proof")?.problems).toEqual([]);
    const restoredFan = restoreElement(deletedFan, live, "t-fan");
    expect(exhaustCfmOf(restoredFan, ef)).toBe(300);
    expect(unitPointsOf(restoredFan, "rtu").exhaust.map((p) => p.host?.id)).toEqual(["ef"]);
  });
});

describe("duct pressure with soft-deleted part types", () => {
  const RTU = builtinPartType("builtin:rtu-5-ton@1");
  const SD = builtinPartType("builtin:supply-diffuser-24@1");

  function ductModel(damperValues: PartTypeDefinition["typeValues"] = { pressure_drop: 0.1 }): ModelState {
    if (!RTU || !SD) throw new Error("starter library");
    const damper: PartTypeDefinition = {
      familyName: "Volume damper",
      typeName: "14x10",
      category: "duct_accessory",
      typeParams: [{ name: "pressure_drop", label: "Air pressure drop", kind: "number", unit: "in_wc", min: 0 }],
      typeValues: damperValues,
      instanceParams: [],
      tagFields: ["mark"],
      connectors: [
        { id: "in", label: "Inlet", domain: "duct", systemKind: "supply_air", position: [-75, 0, 0], direction: [-1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flowDirection: "in" },
        { id: "out", label: "Outlet", domain: "duct", systemKind: "supply_air", position: [75, 0, 0], direction: [1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flowDirection: "out" },
      ],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [150, 14 * IN, 10 * IN] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [150, 14 * IN] }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    let m = emptyModel("duct-live-types", {});
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "place_part", partId: "rtu", typeId: RTU.id, partType: RTU.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 12 * FT, mark: "RTU-1" });
    m = commit(m, { type: "place_part", partId: "sd-a", typeId: SD.id, partType: SD.definition, levelId: "lvl-1", position: { x: 30 * FT, y: 0 }, offsetMm: 8 * FT, mark: "SD-1" });
    const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
    m = commit(m, { type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [], from: { kind: "part", partId: "rtu", connectorId: "supply" }, to: { kind: "part", partId: "sd-a", connectorId: "neck" } });
    const trunk = m.elements["trunk-s2"];
    if (trunk?.kind !== "run_segment") throw new Error("trunk");
    const plan = insertPartOnRun(m, { runId: trunk.id, atMm: 15 * FT - trunk.start.x, partDefinitionId: "t-vd", partType: damper, idPrefix: "vd", mark: "VD-1" });
    if ("refused" in plan) throw new Error(plan.refused);
    for (const c of plan) m = commit(m, c);
    return m;
  }

  it("drops type pressure drop and label, preserves instance mechanical.pressure_drop, and invalidates PressureEngine on type-only restore", () => {
    const m = ductModel({ pressure_drop: 0.1 });
    const vd = m.elements["vd-part"] as PartInstance;
    const deleted = softDelete(m.elements, "t-vd");
    const missing = omitElement(m.elements, "t-vd");
    const restored = restoreElement(deleted, m.elements, "t-vd");

    expect(partPressureEntry(m.elements, vd)).toEqual({ source: "type", dropInWc: 0.1 });
    expect(partPressureLabel(m.elements, vd)).toBe("VD-1 volume damper");
    expect(partPressureEntry(deleted, vd)).toBeNull();
    expect(partPressureEntry(missing, vd)).toBeNull();
    expect(partPressureLabel(deleted, vd)).toBe("VD-1");
    expect(partPressureLabel(missing, vd)).toBe("VD-1");
    expect(partPressureEntry(restored, vd)).toEqual({ source: "type", dropInWc: 0.1 });
    expect(partPressureLabel(restored, vd)).toBe("VD-1 volume damper");

    // Instance-level mechanical.pressure_drop stays intact when type is soft-deleted or missing.
    const ownVd: PartInstance = { ...vd, values: { ...vd.values, "mechanical.pressure_drop": 0.25 } };
    expect(partPressureEntry({ ...deleted, "vd-part": ownVd }, ownVd)).toEqual({ source: "instance", dropInWc: 0.25 });
    expect(partPressureEntry({ ...missing, "vd-part": ownVd }, ownVd)).toEqual({ source: "instance", dropInWc: 0.25 });

    const engine = new PressureEngine();
    const liveReport = engine.report(m, "sys-sa");
    const deletedReport = engine.report({ ...m, elements: deleted }, "sys-sa");
    const missingReport = engine.report({ ...m, elements: missing }, "sys-sa");
    const restoredReport = engine.report({ ...m, elements: restored }, "sys-sa");

    expect(liveReport?.elements["vd-part"]?.lossPa).toBeCloseTo(0.1 * PA_PER_IN_WC, 3);
    expect(deletedReport?.elements["vd-part"]).toBeUndefined();
    expect(missingReport?.elements["vd-part"]).toBeUndefined();
    expect(restoredReport?.elements["vd-part"]?.lossPa).toBeCloseTo(0.1 * PA_PER_IN_WC, 3);
    expect(engine.stats.computed).toBe(4);
  });

  it("stops reading connector duct size from a soft-deleted type when computing loss_coefficient velocity pressure", () => {
    const m = ductModel({});
    const vd = m.elements["vd-part"] as PartInstance;
    const withC: ModelState["elements"] = {
      ...m.elements,
      "vd-part": { ...vd, values: { ...vd.values, "mechanical.loss_coefficient": 1.5 } },
    };
    const deleted = softDelete(withC, "t-vd");
    const missing = omitElement(withC, "t-vd");
    const restored = restoreElement(deleted, withC, "t-vd");

    const engine = new PressureEngine();
    const liveReport = engine.report({ ...m, elements: withC }, "sys-sa");
    const deletedReport = engine.report({ ...m, elements: deleted }, "sys-sa");
    const missingReport = engine.report({ ...m, elements: missing }, "sys-sa");
    const restoredReport = engine.report({ ...m, elements: restored }, "sys-sa");

    expect(liveReport?.elements["vd-part"]?.lossPa).toBeGreaterThan(0);
    expect(deletedReport?.elements["vd-part"]).toBeUndefined();
    expect(missingReport?.elements["vd-part"]).toBeUndefined();
    expect(deletedReport?.warnings.some((w) => w.includes("has no duct size"))).toBe(true);
    expect(missingReport?.warnings.some((w) => w.includes("has no duct size"))).toBe(true);
    expect(restoredReport?.elements["vd-part"]?.lossPa).toBeCloseTo(liveReport?.elements["vd-part"]?.lossPa ?? -1, 4);
  });
});
