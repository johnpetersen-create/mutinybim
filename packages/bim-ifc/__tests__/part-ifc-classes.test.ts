/**
 * @jest-environment node
 *
 * #258 item 6: a part was written as its category's one IFC class. Every
 * pipe accessory was an `IfcValve` and every plumbing fixture an
 * `IfcSanitaryTerminal`, with no `PredefinedType`: in the showcase, meters,
 * pumps, tanks and drains were valves, and water heaters were sanitary
 * terminals. A part of a category's built-in class is now written as what its
 * type says it is (its starter connection type, its water heater kind or its
 * drainage role), with the IFC 4.3 entity and `PredefinedType` for that.
 *
 * The importer brings each one back as the class it was exported from, so
 * our own export still lands every part with the class it had.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, PART_TYPE_POINT, activeClassRegistry, asElementId, asRevision, buildClassIndex, gatedRecordFeatures, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { derivedIfcGuid, exportIfc, ifcEntityName, importIfc, isUuid, ownAttributes, predefinedTypes, primaryClass, projectNamespace, readStep, uuidToIfcGuid, type ReadEntity, type StepFile } from "../src";
import { partEntity, partHomes } from "../src/part-entities";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import kitchen from "../../bim-script/examples/commercial-kitchen-dwv-grease";
import recirc from "../../bim-script/examples/domestic-water-recirc-pressure-loss";
import fuelGas from "../../bim-script/examples/fuel-gas-hybrid-pressure";
import riser from "../../bim-script/examples/plumbing-riser";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const PROJECT = { id: PROJECT_ID, name: "Synthetic part classes" };

/** What each first-party plumbing part is written as: entity and PredefinedType. */
const EXPECTED: Readonly<Record<string, readonly [string, string]>> = {
  "builtin:plumbing-wc-flush-tank@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flush-tank-private@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flushometer@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-urinal@1": ["IfcSanitaryTerminal", "URINAL"],
  "builtin:plumbing-lavatory@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-hand-sink@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-sink-1@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-2@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-3@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-mop-sink@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-shower@1": ["IfcSanitaryTerminal", "SHOWER"],
  "builtin:plumbing-floor-drain@1": ["IfcWasteTerminal", "FLOORTRAP"],
  "builtin:plumbing-floor-sink@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-trench-drain@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-hose-bibb@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:plumbing-drinking-fountain@1": ["IfcSanitaryTerminal", "SANITARYFOUNTAIN"],
  "builtin:plumbing-ice-maker@1": ["IfcElectricAppliance", "USERDEFINED"],
  "builtin:plumbing-dishwasher@1": ["IfcElectricAppliance", "DISHWASHER"],
  "builtin:plumbing-water-heater-tank@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tank@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-gas-tankless@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tankless@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-gas-range@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-fryer@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-grill@1": ["IfcBurner", "USERDEFINED"],
  "builtin:water-closet-floor@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:lavatory-wall@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:plumbing-expansion-tank@1": ["IfcTank", "EXPANSION"],
  "builtin:plumbing-buffer-tank@1": ["IfcTank", "STORAGE"],
  "builtin:plumbing-water-meter@1": ["IfcFlowMeter", "WATERMETER"],
  "builtin:plumbing-gas-meter@1": ["IfcFlowMeter", "GASMETER"],
  "builtin:plumbing-recirc-pump@1": ["IfcPump", "CIRCULATOR"],
  "builtin:plumbing-booster-pump@1": ["IfcPump", "USERDEFINED"],
  "builtin:plumbing-sump-pump@1": ["IfcPump", "SUMPPUMP"],
  "builtin:plumbing-sewage-ejector@1": ["IfcPump", "SUBMERSIBLEPUMP"],
  "builtin:plumbing-condensate-pump@1": ["IfcPump", "SUMPPUMP"],
  "builtin:plumbing-grease-interceptor@1": ["IfcInterceptor", "GREASE"],
  "builtin:fp-sprinkler-pendent@1": ["IfcFireSuppressionTerminal", "SPRINKLER"],
  "builtin:fp-sprinkler-upright@1": ["IfcFireSuppressionTerminal", "SPRINKLER"],
  "builtin:fp-sprinkler-sidewall@1": ["IfcFireSuppressionTerminal", "SPRINKLER"],
  "builtin:plumbing-roof-drain@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-overflow-roof-drain@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-vtr@1": ["IfcStackTerminal", "USERDEFINED"],
  "builtin:plumbing-water-softener@1": ["IfcFilter", "WATERFILTER"],
  "builtin:plumbing-condensate-neutralizer@1": ["IfcFilter", "USERDEFINED"],
  "builtin:plumbing-rpz@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-dcva@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-pvb@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:plumbing-prv@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-gas-regulator@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-mixing-valve@1": ["IfcValve", "MIXING"],
  "builtin:plumbing-backwater-valve@1": ["IfcValve", "CHECK"],
  "builtin:plumbing-trap-primer@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-floor@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-wall@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-inline@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sediment-trap@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sanitary-manhole-existing@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-drain-outfall@1": ["IfcWasteTerminal", "USERDEFINED"],
  "builtin:hanger-clevis-1@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-clevis-2@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-clevis-3@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-clevis-4@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-clevis-6@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-strut-single@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-trapeze-18@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-trapeze-24@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:hanger-trapeze-36@1": ["IfcDiscreteAccessory", "USERDEFINED"],
  "builtin:roof-scupper-overflow@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:overflow-downspout-nozzle@1": ["IfcWasteTerminal", "USERDEFINED"],
  "builtin:overflow-downspout-nozzle@2": ["IfcWasteTerminal", "USERDEFINED"],
  // Product options and their additional service templates.
  "builtin:plumbing-rpz-zurn-wilkins-375-4-in-nrs-flanged@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:aav-pvc-15-oatey-sure-vent-39228@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:aav-pvc-15@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:aav-pvc-20-oatey-sure-vent-39016@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:aav-pvc-20@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:gas-service-regulator-125-belgas-p302h-1-25-1-5-in-npt@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:gas-service-regulator-125@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:gas-service-regulator-2-belgas-p302h-2-in-npt@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:gas-service-regulator-2@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:lavatory-wall-kohler-k-2032@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-backwater-valve-zurn-z1090-nh-4@1": ["IfcValve", "CHECK"],
  "builtin:plumbing-booster-pump-federal-pump-vspv-2060-2-d@1": ["IfcPump", "USERDEFINED"],
  "builtin:plumbing-booster-pump-federal-pump-vspv-6060-2-d@1": ["IfcPump", "USERDEFINED"],
  "builtin:plumbing-buffer-tank-a-o-smith-tjv-140a@1": ["IfcTank", "STORAGE"],
  "builtin:plumbing-cleanout-floor-zurn-z1400-nh-4@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-inline-zurn-z1445-nh-4@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-wall-sioux-chief-870-6@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-zurn-z1440-nh-4@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-condensate-neutralizer-a-o-smith-cn2-300@1": ["IfcFilter", "USERDEFINED"],
  "builtin:plumbing-dcva-watts-lf007m1qt-2-in@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-dishwasher-hobart-am16-bas@1": ["IfcElectricAppliance", "DISHWASHER"],
  "builtin:plumbing-drinking-fountain-elkay-ezstl8lc@1": ["IfcSanitaryTerminal", "SANITARYFOUNTAIN"],
  "builtin:plumbing-expansion-tank-watts-plt-12-m1@1": ["IfcTank", "EXPANSION"],
  "builtin:plumbing-floor-drain-zurn-z415b-nh@1": ["IfcWasteTerminal", "FLOORTRAP"],
  "builtin:plumbing-floor-drain-zurn-z415b-nh@2": ["IfcWasteTerminal", "FLOORTRAP"],
  "builtin:plumbing-floor-sink-zurn-z1900-nh@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-gas-fryer-vulcan-lg400@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-grill-vulcan-vcrg36-m@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-meter-apator-ug-g25-g2-bs@1": ["IfcFlowMeter", "GASMETER"],
  "builtin:plumbing-gas-range-vulcan-36s-6bn@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-regulator-maxitrol-325-5l-with-vent-limiter@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-grease-interceptor-zurn-z1172-1000-100-gpm@1": ["IfcInterceptor", "GREASE"],
  "builtin:plumbing-hand-sink-elkay-chsp1716lrsc@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-hose-bibb-woodford-24p-3-4@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:plumbing-ice-maker-scotsman-cu50gax-1@1": ["IfcElectricAppliance", "USERDEFINED"],
  "builtin:plumbing-lavatory-kohler-k-2210@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-mixing-valve-watts-lf1170m2-ut-1-in@1": ["IfcValve", "MIXING"],
  "builtin:plumbing-mop-sink-zurn-z1996-24@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-overflow-roof-drain-zurn-zc100-nh-w2@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-prv-watts-lf25aub-z3-2-in@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-pvb-watts-lf800m4qt-1-in@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:plumbing-recirc-pump-taco-007-sf5@1": ["IfcPump", "CIRCULATOR"],
  "builtin:plumbing-roof-drain-zurn-zc100-nh@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-rpz-watts-lf009m2qt-2-in@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-sanitary-manhole-existing-oldcastle-precast-48-in-mh-pbu-bst@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sediment-trap-trenton-ss316-62006-tee-field-drip-leg@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sewage-ejector-e-one-dh152-93-duplex-grinder@1": ["IfcPump", "SUBMERSIBLEPUMP"],
  "builtin:plumbing-sink-1-elkay-e1c16x20-l-18x@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-1-elkay-lr2522@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-2-elkay-e2c16x20-2-18x@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-3-elkay-e3c16x20-2-18x@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sump-pump-federal-pump-c-2r-a-2-1a@1": ["IfcPump", "SUMPPUMP"],
  "builtin:plumbing-trap-primer-watts-lftp300t@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-trench-drain-zurn-z886-8603n@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-urinal-kohler-k-4991-et@1": ["IfcSanitaryTerminal", "URINAL"],
  "builtin:plumbing-vtr-sioux-chief-868-v234@1": ["IfcStackTerminal", "USERDEFINED"],
  "builtin:plumbing-water-heater-electric-tank-a-o-smith-dre-52-18@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tank-a-o-smith-dre-52-24@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tank-a-o-smith-ens-50@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tankless-stiebel-eltron-tempra-24-plus-224199@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-gas-tankless-rinnai-ru199in@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-tank-a-o-smith-bth-199-cyclone-flex@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-meter-b-meters-wde-k50-dn50@1": ["IfcFlowMeter", "WATERMETER"],
  "builtin:plumbing-water-softener-watts-m4418w@1": ["IfcFilter", "WATERFILTER"],
  "builtin:plumbing-wc-flush-tank-kohler-k-3999@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flush-tank-kohler-k-3999@2": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flush-tank-private-kohler-k-3999@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flushometer-kohler-k-4325@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:water-closet-floor-kohler-k-4350@1": ["IfcSanitaryTerminal", "TOILETPAN"],
};

const PLUMBING_CATEGORIES = new Set(["pipe_accessory", "plumbing_fixture"]);

/** The GlobalId the export gives a record that wasn't imported. */
const guidOf = (id: string): string => (isUuid(id) ? uuidToIfcGuid(id) : derivedIfcGuid(projectNamespace(PROJECT_ID), `element:${id}`));

/** A product's entity (schema spelling), PredefinedType and ObjectType. */
function written(file: StepFile, guid: string): { entity: string; predefinedType: string | null; objectType: string | null } {
  const e: ReadEntity | undefined = [...file.entities.values()].find((x) => x.args[0]?.kind === "string" && x.args[0].value === guid);
  if (!e) throw new Error(`no product with GlobalId ${guid}`);
  const entity = ifcEntityName(e.type) ?? e.type;
  const at = ownAttributes(entity).indexOf("PredefinedType");
  const pt = at >= 0 ? e.args[8 + at] : undefined;
  const ot = e.args[4];
  return { entity, predefinedType: pt?.kind === "enum" ? pt.value : null, objectType: ot?.kind === "string" ? ot.value : null };
}

describe("a part is written as what it is (#258 item 6)", () => {
  const library = activePackSet()
    .items(PART_TYPE_POINT)
    .filter((row) => PLUMBING_CATEGORIES.has(row.entry.definition.category));
  const base = { version: 1, authoredRev: {} };
  const records: BimElement[] = library.flatMap((row, i) => [
    { ...base, id: asElementId(`pt-${i}`), kind: "part_type", definition: row.entry.definition },
    { ...base, id: asElementId(`part-${i}`), kind: "part", typeId: asElementId(`pt-${i}`), levelId: asElementId("lvl-1"), position: { x: 1000 * (i % 10), y: 1000 * Math.floor(i / 10) }, offsetMm: 0, rotationDeg: 0, mark: `P-${i}`, values: {} },
  ] as BimElement[]);
  const out = exportIfc({ model: syntheticModel(records), project: PROJECT, timeStamp: TIME_STAMP });
  const file = readStep(out.text);

  it("writes each first-party plumbing part with its own IFC 4.3 entity and PredefinedType", () => {
    const got: Record<string, readonly [string, string]> = {};
    library.forEach((row, i) => {
      const w = written(file, guidOf(`part-${i}`));
      got[row.entry.id] = [w.entity, w.predefinedType ?? "$"];
    });
    expect(got).toEqual(EXPECTED);
  });

  it("reads accessory roles independently of display names and leaves unrelated accessories alone", () => {
    expect(partHomes("IfcDiscreteAccessory", "USERDEFINED", "pipe_hanger")).toEqual(["IfcValve"]);
    expect(partHomes("IfcDiscreteAccessory", "USERDEFINED", "Firm brace")).toEqual([]);
    expect(partHomes("IfcDiscreteAccessory", "BRACKET", "pipe_hanger")).toEqual([]);
    // Another program's sprinkler carries no role, so it keeps its own mapping (#419).
    expect(partHomes("IfcFireSuppressionTerminal", "SPRINKLER", "sprinkler_head")).toEqual(["IfcValve"]);
    expect(partHomes("IfcFireSuppressionTerminal", "SPRINKLER")).toEqual([]);
    expect(partEntity("IfcValve", {}, "Pipe hanger, clevis")?.entity).toBe("IfcValve");
    expect(partEntity("IfcValve", {}, "Condensate pump")?.entity).toBe("IfcValve");
    expect(partEntity("IfcValve", { accessory_role: "condensate_pump" }, "Bomba de condensado")).toEqual({ entity: "IfcPump", predefinedType: "SUMPPUMP" });
  });

  it("names a user-defined kind by the part's family, and its type object agrees", () => {
    library.forEach((row, i) => {
      const w = written(file, guidOf(`part-${i}`));
      expect(predefinedTypes(w.entity).has(w.predefinedType ?? "")).toBe(true);
      if (w.predefinedType === "USERDEFINED") expect(w.objectType).toBe(row.entry.definition.familyName);
    });
    // Each type object is the entity's own type entity, with the same PredefinedType.
    const types = [...file.entities.values()].filter((e) => /^IFC(DISCRETEACCESSORY|VALVE|SANITARYTERMINAL|WASTETERMINAL|BOILER|BURNER|ELECTRICAPPLIANCE|TANK|FLOWMETER|PUMP|INTERCEPTOR|STACKTERMINAL|FILTER|FIRESUPPRESSIONTERMINAL)TYPE$/.test(e.type));
    expect(new Set(types.map((t) => t.type))).toEqual(new Set(Object.values(EXPECTED).map(([entity]) => `${entity.toUpperCase()}TYPE`)));
    expect(out.report.warnings.filter((w) => /is not a .* type/.test(w))).toEqual([]);
  });

  it("falls back to USERDEFINED for unrecognized prototype-key values without dropping the part", () => {
    const sampleAccessory = library.find((row) => row.entry.definition.category === "pipe_accessory");
    const sampleFixture = library.find((row) => row.entry.definition.category === "plumbing_fixture");
    if (!sampleAccessory || !sampleFixture) throw new Error("expected sample plumbing part types");
    const cases: Array<{ id: string; baseDef: typeof sampleAccessory.entry.definition; familyName: string; typeValues: Record<string, string>; expectedEntity: string }> = [
      { id: "proto-conn-ctor", baseDef: sampleAccessory.entry.definition, familyName: "Firm Valve Constructor", typeValues: { default_connection_type: "constructor" }, expectedEntity: "IfcValve" },
      { id: "proto-conn-dunder", baseDef: sampleAccessory.entry.definition, familyName: "Firm Valve Proto", typeValues: { default_connection_type: "__proto__" }, expectedEntity: "IfcValve" },
      { id: "proto-role-ctor", baseDef: sampleAccessory.entry.definition, familyName: "Firm Drainage Constructor", typeValues: { drainage_role: "constructor" }, expectedEntity: "IfcValve" },
      { id: "proto-role-tostring", baseDef: sampleAccessory.entry.definition, familyName: "Firm Drainage ToString", typeValues: { drainage_role: "toString" }, expectedEntity: "IfcValve" },
      { id: "proto-fixture-ctor", baseDef: sampleFixture.entry.definition, familyName: "Firm Fixture Constructor", typeValues: { default_connection_type: "constructor" }, expectedEntity: "IfcSanitaryTerminal" },
      { id: "proto-fixture-dunder", baseDef: sampleFixture.entry.definition, familyName: "Firm Fixture Proto", typeValues: { default_connection_type: "__proto__" }, expectedEntity: "IfcSanitaryTerminal" },
    ];
    const protoRecords: BimElement[] = cases.flatMap((c, i) => [
      {
        ...base,
        id: asElementId(`pt-${c.id}`),
        kind: "part_type",
        definition: { ...c.baseDef, familyName: c.familyName, typeValues: c.typeValues },
      },
      {
        ...base,
        id: asElementId(c.id),
        kind: "part",
        typeId: asElementId(`pt-${c.id}`),
        levelId: asElementId("lvl-1"),
        position: { x: 1000 * i, y: 0 },
        offsetMm: 0,
        rotationDeg: 0,
        mark: `F-${i}`,
        values: {},
      },
    ] as BimElement[]);
    const protoOut = exportIfc({ model: syntheticModel(protoRecords), project: PROJECT, timeStamp: TIME_STAMP });
    const protoFile = readStep(protoOut.text);
    expect(protoOut.report.warnings.filter((w) => w.includes("left out of the file"))).toEqual([]);
    for (const c of cases) {
      expect(written(protoFile, guidOf(c.id))).toEqual({
        entity: c.expectedEntity,
        predefinedType: "USERDEFINED",
        objectType: c.familyName,
      });
    }
  });
});

describe("our own export brings every part back as the class it had", () => {
  const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const SOURCE = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture", "mechanical", "electrical", "plumbing", "civil"] };

  async function built(def: ScriptDefinition): Promise<ModelState> {
    const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:part-ifc-classes" });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    for (const batch of out.batches) m.ok(batch);
    return m.head;
  }

  const classOf = (model: ModelState) => {
    const registry = activeClassRegistry();
    const index = buildClassIndex(registry, model);
    return (el: BimElement): string | null => primaryClass(registry, index, el)?.id ?? null;
  };

  /** Pipe accessory and plumbing fixture GlobalId -> class id, before export and after import; and the entities they were written as. */
  function roundTrip(model: ModelState): { before: Record<string, string | null>; after: Record<string, string | null>; entities: Set<string> } {
    const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(out.text);
    const before: Record<string, string | null> = {};
    const entities = new Set<string>();
    const was = classOf(model);
    for (const el of Object.values(model.elements)) {
      if (el.kind !== "part" || el.planned) continue;
      const type = model.elements[el.typeId];
      if (type?.kind !== "part_type" || !PLUMBING_CATEGORIES.has(type.definition.category)) continue;
      // A part of a class of its own (the civil add-on's inlets and manholes) is written as that class says; not this change.
      const cls = was(el);
      if (cls !== "mep.pipe_accessory" && cls !== "mep.plumbing_fixture") continue;
      const guid = el.provenance?.ifcGlobalId ?? guidOf(el.id);
      before[guid] = cls;
      entities.add(written(file, guid).entity);
    }
    const plan = importIfc(out.text, { model: { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, ...SOURCE });
    const imported: ModelState = { modelId: "readback", revision: asRevision(1), elements: Object.fromEntries(plan.records.map((r) => [r.id, r])), connections: [], settings: DEFAULT_SETTINGS };
    const is = classOf(imported);
    const after: Record<string, string | null> = {};
    for (const el of plan.records) if (el.kind === "part" && el.provenance?.ifcGlobalId && el.provenance.ifcGlobalId in before) after[el.provenance.ifcGlobalId] = is(el);
    return { before, after, entities };
  }

  it("round trips renamed hangers, roof parts and condensate pumps by role, even with translated labels", () => {
    const roles = new Set(["pipe_hanger", "roof_scupper", "downspout_nozzle", "condensate_pump"]);
    const renamed = activePackSet().items(PART_TYPE_POINT).flatMap(({ entry }, i) => {
      const role = entry.definition.typeValues.accessory_role;
      if (typeof role !== "string" || !roles.delete(role)) return [];
      const definition = { ...entry.definition, familyName: "Familia " + i, typeName: "Tipo " + i,
        typeParams: entry.definition.typeParams.map(p => p.name === "accessory_role" ? { ...p, label: "Función" } : p) };
      const typeId = asElementId("renamed-type-" + i);
      return [
        { version: 1, authoredRev: {}, id: typeId, kind: "part_type", definition },
        { version: 1, authoredRev: {}, id: asElementId("renamed-part-" + i), kind: "part", typeId, levelId: asElementId("lvl-1"),
          position: { x: i * 1000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-" + i, values: {} },
      ] as BimElement[];
    });
    expect(roles.size).toBe(0);
    const { before, after, entities } = roundTrip(syntheticModel(renamed));
    expect(Object.keys(before)).toHaveLength(4);
    expect(entities).toEqual(new Set(["IfcDiscreteAccessory", "IfcWasteTerminal", "IfcPump"]));
    expect(after).toEqual(before);
  });

  it("the showcase", () => {
    const { before, after, entities } = roundTrip(createShowcaseDemoModel("showcase-part-classes"));
    expect(Object.keys(before).length).toBeGreaterThan(15);
    expect(after).toEqual(before);
    // The showcase's meters, pumps, tanks, drains and water heaters are no longer valves and sanitary terminals.
    for (const entity of ["IfcFlowMeter", "IfcPump", "IfcTank", "IfcWasteTerminal", "IfcBoiler"]) expect(entities).toContain(entity);
  });

  it.each([
    ["commercial-kitchen-dwv-grease", kitchen],
    ["domestic-water-recirc-pressure-loss", recirc],
    ["fuel-gas-hybrid-pressure", fuelGas],
    ["plumbing-riser", riser],
  ])("the %s example", async (_name, def) => {
    const { before, after } = roundTrip(await built(def));
    expect(Object.keys(before).length).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });
});
