/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  SAFETY_ZONE_KIND_KEY,
  SAFETY_ZONE_RULES_KEY,
  SAFETY_ZONE_TRIGGER_KEY,
  SITE_ZONE_FROM_KEY,
  SITE_ZONE_STAGE_KEY,
  SITE_ZONE_TO_KEY,
  asRevision,
  circleOutline,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { exportIfc, readStep, type StepToken } from "../src";

const PROJECT = { id: "safety-ifc", name: "Safety Zones IFC" };
const TIME_STAMP = "2027-04-01T00:00:00Z";

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

const text = (t: StepToken | undefined): string | undefined => (t?.kind === "string" ? t.value : undefined);
const enumVal = (t: StepToken | undefined): string | undefined => (t?.kind === "enum" ? t.value : undefined);
const refId = (t: StepToken | undefined): number => (t?.kind === "ref" ? t.id : NaN);
const refIds = (t: StepToken | undefined): number[] => (t?.kind === "list" ? t.items.map(refId) : []);

function buildModel(): ModelState {
  const empty: ModelState = { modelId: "safety-ifc", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "add_construction_stage", stageId: "st-dig", name: "Trench excavation", order: 1, plannedStart: "2027-04-01", plannedFinish: "2027-04-05" } as Command,
    {
      type: "create_zone",
      zoneId: "zone-tail-swing",
      name: "22t excavator tail-swing circle",
      purpose: "firm:site_safety",
      outline: { levelId: "L1", outline: circleOutline({ x: 10_000, y: 10_000 }, 2830), bottomMm: 0, topMm: 3200 },
    } as Command,
    {
      type: "set_element_values",
      elementIds: ["zone-tail-swing"],
      values: {
        [SAFETY_ZONE_KIND_KEY]: "swing_sector",
        [SAFETY_ZONE_RULES_KEY]: "people:exclude; signaller:permit",
        [SAFETY_ZONE_TRIGGER_KEY]: "slewing",
        [SITE_ZONE_STAGE_KEY]: "st-dig",
      },
    } as Command,
    {
      type: "create_zone",
      zoneId: "zone-walkway",
      name: "North yard pedestrian route",
      purpose: "firm:site_safety",
      outline: {
        levelId: "L1",
        outline: [{ x: 20_000, y: 6_000 }, { x: 23_000, y: 6_000 }, { x: 23_000, y: 16_000 }, { x: 20_000, y: 16_000 }],
        bottomMm: 0,
        topMm: 2500,
      },
    } as Command,
    {
      type: "set_element_values",
      elementIds: ["zone-walkway"],
      values: {
        [SAFETY_ZONE_KIND_KEY]: "pedestrian_route",
        [SAFETY_ZONE_RULES_KEY]: "machines:exclude",
        [SAFETY_ZONE_TRIGGER_KEY]: "always",
        [SITE_ZONE_FROM_KEY]: "2027-04-01T07:00Z",
        [SITE_ZONE_TO_KEY]: "2027-04-01T17:00Z",
      },
    } as Command,
  ]);
}

function psetsOf(entities: ReturnType<typeof readStep>["entities"], targetId: number): Map<string, Map<string, unknown>> {
  const out = new Map<string, Map<string, unknown>>();
  for (const e of entities.values()) {
    if (e.type !== "IFCRELDEFINESBYPROPERTIES") continue;
    if (!refIds(e.args[4]).includes(targetId)) continue;
    const pset = entities.get(refId(e.args[5]));
    if (!pset || pset.type !== "IFCPROPERTYSET") continue;
    const setName = text(pset.args[2]) ?? "";
    const props = new Map<string, unknown>();
    for (const pid of refIds(pset.args[4])) {
      const prop = entities.get(pid);
      if (!prop) continue;
      const pname = text(prop.args[0]) ?? "";
      if (prop.type === "IFCPROPERTYSINGLEVALUE") {
        const val = prop.args[2];
        props.set(pname, val?.kind === "typed" ? text(val.value) : val);
      } else if (prop.type === "IFCPROPERTYENUMERATEDVALUE") {
        const list = prop.args[2];
        props.set(pname, list?.kind === "list" ? list.items.map((x) => (x.kind === "typed" ? text(x.value) : x)) : []);
      }
    }
    out.set(setName, props);
  }
  return out;
}

describe("IFC 4.3 export for operational site-safety zones (#1541)", () => {
  it("exports IfcSpatialZone (USERDEFINED + ObjectType), Pset_Risk, and IfcTask/IfcTaskTime linkage", () => {
    const m = buildModel();
    const out = exportIfc({ model: m, project: PROJECT, timeStamp: TIME_STAMP });
    const entities = readStep(out.text).entities;
    const all = [...entities.values()];
    const spatialZones = all.filter((e) => e.type === "IFCSPATIALZONE");
    expect(spatialZones).toHaveLength(2);

    const swing = spatialZones.find((z) => text(z.args[2]) === "22t excavator tail-swing circle")!;
    expect(enumVal(swing.args[8])).toBe("USERDEFINED");
    expect(text(swing.args[4])).toBe("Swing sector");
    // Has extruded geometry representation
    expect(swing.args[6]?.kind).toBe("ref");

    const psets = psetsOf(entities, swing.id);
    const risk = psets.get("Pset_Risk");
    expect(risk).toBeDefined();
    expect(risk?.get("RiskName")).toBe("22t excavator tail-swing circle");
    expect(risk?.get("RiskType")).toEqual(["HEALTHANDSAFETY"]);
    expect(risk?.get("NatureOfRisk")).toBe("Swing sector (trigger: slewing)");
    expect(risk?.get("MitigationPlanned")).toBe("Exclude: people; Permit: signaller");
    expect(risk?.get("AssociatedActivity")).toBe("Trench excavation");
    expect(risk?.get("AssociatedLocation")).toBe("Level 1");

    const safety = psets.get("MutinyBIM_SiteSafety");
    expect(safety?.get("Kind")).toBe("swing_sector");
    expect(safety?.get("Rules")).toBe("people:exclude; signaller:permit");
    expect(safety?.get("Trigger")).toBe("slewing");
    expect(safety?.get("StageId")).toBe("st-dig");

    // Both zones have windows -> each linked to an IfcTask (SAFETY) + IfcTaskTime via IfcRelAssignsToProcess
    const tasks = all.filter((e) => e.type === "IFCTASK");
    expect(tasks).toHaveLength(2);
    const rels = all.filter((e) => e.type === "IFCRELASSIGNSTOPROCESS");
    expect(rels).toHaveLength(2);

    const walkway = spatialZones.find((z) => text(z.args[2]) === "North yard pedestrian route")!;
    expect(text(walkway.args[4])).toBe("Pedestrian route");
    const walkwayRel = rels.find((r) => refIds(r.args[4]).includes(walkway.id))!;
    const walkwayTask = entities.get(refId(walkwayRel.args[6]))!;
    expect(walkwayTask.type).toBe("IFCTASK");
    expect(enumVal(walkwayTask.args[12])).toBe("SAFETY");
    const walkwayTime = entities.get(refId(walkwayTask.args[11]))!;
    expect(walkwayTime.type).toBe("IFCTASKTIME");
    expect(text(walkwayTime.args[4])).toBe("PT36000S");
    expect(text(walkwayTime.args[5])).toBe("2027-04-01T07:00:00Z");
    expect(text(walkwayTime.args[6])).toBe("2027-04-01T17:00:00Z");
  });

  it("keeps a one-day restriction active through the final day in IFC", () => {
    const model = run(buildModel(), [{
      type: "set_element_values",
      elementIds: ["zone-walkway"],
      values: { [SITE_ZONE_FROM_KEY]: "2027-04-01", [SITE_ZONE_TO_KEY]: "2027-04-01" },
    }]);
    const file = readStep(exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text);
    const tasks = [...file.entities.values()].filter((e) => e.type === "IFCTASKTIME");
    expect(tasks.map((e) => e.args.slice(4, 7).map(text))).toContainEqual(["P1D", "2027-04-01T00:00:00Z", "2027-04-02T00:00:00Z"]);
  });

  it("reuses the 4D construction stage IfcTask when include4d is enabled", () => {
    const m = buildModel();
    const out = exportIfc({ model: m, project: PROJECT, timeStamp: TIME_STAMP, include4d: true });
    const entities = readStep(out.text).entities;
    const all = [...entities.values()];
    // One CONSTRUCTION task for st-dig + one SAFETY task for the explicit-window walkway (no duplicate task for st-dig)
    const tasks = all.filter((e) => e.type === "IFCTASK");
    expect(tasks).toHaveLength(2);
    const digTask = tasks.find((t) => text(t.args[5]) === "st-dig")!;
    expect(enumVal(digTask.args[12])).toBe("CONSTRUCTION");

    const swing = all.find((e) => e.type === "IFCSPATIALZONE" && text(e.args[2]) === "22t excavator tail-swing circle")!;
    const rel = all.find((e) => e.type === "IFCRELASSIGNSTOPROCESS" && refIds(e.args[4]).includes(swing.id))!;
    expect(refId(rel.args[6])).toBe(digTask.id);
  });
});
