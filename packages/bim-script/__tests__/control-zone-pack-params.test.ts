/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  buildViewScene,
  builtinFormTemplate,
  builtinPartType,
  evaluateFormSchedule,
  executeCommand,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, queryElements } from "@permitzip/bim-sync";
import { defineScript, equipment, runScript, searchReference, sliceModel } from "@permitzip/bim-script";
import switchedLighting from "../examples/switched-lighting";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "control-zone-pack-params",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runCmds(m: ModelState, cmds: readonly Command[]): ModelState {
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

const CUSTOM_LUMINAIRE: PartTypeDefinition = {
  familyName: "Custom Architectural Pendant",
  typeName: "24W LED",
  category: "lighting_fixture",
  geometry: [
    { kind: "box", center: [0, 0, 0], size: [1200, 100, 80] },
  ],
  symbol: [{ kind: "rect", center: [0, 0], size: [1200, 100] }],
  connectors: [
    { id: "power", label: "Power", domain: "electrical", direction: [0, 0, 1], position: [0, 0, 40], systemKind: "lighting", shape: "none", voltage: 120, poles: 1, flow: 24 },
  ],
  typeParams: [],
  typeValues: {},
  // Deliberately NO switch_leg / control_type / emergency_mode in instanceParams (custom part type scenario).
  instanceParams: [],
  tagFields: [],
  source: { kind: "cut_sheet", fileName: "test.pdf" },
};

it("finds switched lighting and toggles fixture lines and curves without changing manual home runs", async () => {
  expect(searchReference("switched lighting", 3).map(hit => hit.name)).toContain("switched-lighting");
  const viewId = "view-elec-ctrl";
  const hints = { ckt: { homeRun: { memberId: "switch", tipOffset: { x: 450, y: 750 } } } };
  let model = runCmds(emptyModel(), [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_view", viewId, name: "Controls", viewType: "ceiling_plan", props: { level: "L1", discipline: "electrical", circuitGraphics: { style: "arcs", hints } } },
  ]);
  for (const [showCircuits, showSwitchedFixturePower, curvedHomeRuns] of [[true, true, true], [true, false, false], [false, false, true]] as const) {
    const slice = sliceModel(model, switchedLighting.manifest.reads, [], Object.values(PROTOCOL_FEATURES));
    const result = await runScript(switchedLighting, { slice, values: { showCircuits, showSwitchedFixturePower, curvedHomeRuns }, scriptHash: "switched-lighting" });
    if (result.kind !== "edits") throw new Error("Expected a view edit");
    model = runCmds(model, result.batches);
    expect(model.elements[viewId]).toMatchObject({ props: { circuitGraphics: {
      style: "arcs", hints, showCircuits, homeRuns: true, switchLegs: true, showSwitchedFixturePower, curvedHomeRuns,
    } } });
  }
});

describe("equipment.controlZone pack-parameter fallback and downstream electrical consumers", () => {
  it("stores switch_leg, control_type, and emergency_mode via electrical.* pack parameters on custom part types without instanceParams", async () => {
    const sw = builtinPartType("builtin:switch-dimmer@1");
    const panel = builtinPartType("builtin:panelboard-225@1");
    if (!sw || !panel) throw new Error("Missing built-in electrical types");

    let m = runCmds(emptyModel(), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: sw.id, definition: sw.definition }, { typeId: panel.id, definition: panel.definition }, { typeId: "firm:custom-pendant@1", definition: CUSTOM_LUMINAIRE }] },
      { type: "place_part", partId: "lp-1", typeId: panel.id, levelId: "L1", position: { x: 0, y: 0 }, mark: "LP-1" },
      { type: "place_part", partId: "sw-1", typeId: sw.id, levelId: "L1", position: { x: 600, y: 0 }, mark: "SD-1" },
      { type: "place_part", partId: "cust-lt-1", typeId: "firm:custom-pendant@1", levelId: "L1", position: { x: 2400, y: 2400 }, offsetMm: 2700, mark: "CL-1" },
      { type: "create_service_link", linkId: "ckt-1", sourceId: "lp-1", positions: [1], electrical: { ratingA: 20 }, description: "Custom Lighting", members: [{ elementId: "cust-lt-1" }] },
      { type: "create_view", viewId: "v-e", name: "L1 Lighting", viewType: "floor_plan", props: { level: "L1", discipline: "electrical", circuitGraphics: { style: "arcs", homeRuns: true, switchLegs: true, switchLegLabels: true } } },
      { type: "create_view", viewId: "v-ctrl", name: "Lighting Controls Diagram", viewType: "detail", props: { discipline: "electrical", diagram: { kind: "controls_diagram" } } },
    ]);

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        equipment.controlZone(ctx, {
          leg: "a",
          controllers: ["sw-1"],
          loads: ["cust-lt-1"],
          protocol: "0-10v",
          emergencyMode: "switched",
        });
      },
    });

    const slice = { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) };
    const res = await runScript(script, { slice, values: {}, scriptHash: "ctrl-pack-fallback" });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("Expected edits");

    m = runCmds(m, res.batches);
    const customLt = m.elements["cust-lt-1"];
    expect(customLt?.kind).toBe("part");
    if (customLt?.kind !== "part") throw new Error("Missing custom luminaire");

    // Pack parameters persisted cleanly without silent dropping and surface in agent reads (bim_query_elements).
    expect(customLt.values["electrical.switch_leg"]).toBe("a");
    expect(customLt.values["electrical.control_type"]).toBe("0-10v");
    expect(customLt.values["electrical.control_emergency_mode"]).toBe("switched");
    const queried = queryElements(m, { ids: ["cust-lt-1"] });
    expect(queried.rows[0]?.facts["electrical.switch_leg"]).toBe("a");
    expect(queried.rows[0]?.facts["electrical.control_type"]).toBe("0-10v");
    expect(queried.rows[0]?.facts["electrical.control_emergency_mode"]).toBe("switched");

    // Live Controls Diagram picks up the custom luminaire under leg "a".
    const ctrlSvg = sceneToSvg(buildViewScene(m, "v-ctrl").scene);
    expect(ctrlSvg).toContain("SD-1");
    expect(ctrlSvg).toContain("CL-1");
    expect(ctrlSvg).toContain("0-10V");

    // Plan view circuit graphics reads switch_leg "a" from pack values and renders switch-leg graphics + label.
    const planSvg = sceneToSvg(buildViewScene(m, "v-e").scene);
    expect(planSvg).toContain(">A<");

    // Live Lighting Controls Schedule includes leg "a" with CL-1, 0-10V Dimming, and Switched EM (UL 924).
    const sched = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(sched.grid.rows).toHaveLength(1);
    expect(sched.grid.rows[0]![0]).toBe("A");
    expect(sched.grid.rows[0]![4]).toBe("0-10V Dimming");
    expect(sched.grid.rows[0]![6]).toBe("Switched EM (UL 924)");
  });

  it("fails loudly when equipment.controlZone is given empty lists or non-existent part ids", async () => {
    const m = runCmds(emptyModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);

    const emptySpec = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        equipment.controlZone(ctx, { leg: "a", controllers: [], loads: [] });
      },
    });
    await expect(
      runScript(emptySpec, {
        slice: { ...sliceModel(m, emptySpec.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
        values: {},
        scriptHash: "empty-ctrl",
      }),
    ).rejects.toThrow("at least one controller or load");

    const missingId = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        equipment.controlZone(ctx, { leg: "a", controllers: ["missing-sw"], loads: [] });
      },
    });
    await expect(
      runScript(missingId, {
        slice: { ...sliceModel(m, missingId.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
        values: {},
        scriptHash: "missing-ctrl",
      }),
    ).rejects.toThrow("missing-sw");
  });
});
