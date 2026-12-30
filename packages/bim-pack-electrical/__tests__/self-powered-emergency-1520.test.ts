// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, EffectGraph, effectReads, EffectRun, type ModelState, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import {
  ELECTRICAL_EFFECTS,
  ELECTRICAL_LAMPS,
  ELECTRICAL_PHOTOMETRICS_PARAMETER_SET,
  EMERGENCY_MODES,
  emergencyModeOnEnable,
  evaluateEgressPhotometrics,
  modeledSupplyPaths,
  outageFrom,
  resolveLuminairePhotometrics,
  standbyReport,
} from "../src";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const LEG = "electrical.switch_leg";
const SWITCH_TYPE: PartTypeDefinition = { ...loadType("Switch, single pole", "electrical_device", 1), familyName: "Switch, single pole" };
const BASE_LIGHT = loadType("Portable Light Tower", "lighting_fixture", 1);
const TOWER_TYPE: PartTypeDefinition = {
  ...BASE_LIGHT,
  typeParams: [
    ...BASE_LIGHT.typeParams,
    { name: "lumens", label: "Lumens", kind: "number", default: 10_000 },
    { name: "watts", label: "Watts", kind: "number", default: 100 },
  ],
  typeValues: { ...BASE_LIGHT.typeValues, lumens: 10_000, watts: 100 },
};

describe("self_powered emergency lighting mode (#1520)", () => {
  it("exposes self_powered in EMERGENCY_MODES and the photometrics parameter choices", () => {
    expect(EMERGENCY_MODES).toContain("self_powered");
    const param = ELECTRICAL_PHOTOMETRICS_PARAMETER_SET.parameters.find((p) => p.key === "electrical.emergency_mode");
    expect(param && "choices" in param ? param.choices : []).toContain("self_powered");
  });

  it("delivers full output with zero 90-min derate and no service link required", () => {
    const b = new Building();
    b.ok({
      type: "place_part",
      partId: "tower",
      typeId: "type-tower",
      partType: TOWER_TYPE,
      levelId: "lvl-1",
      position: { x: 2000, y: 2000 },
      offsetMm: 2743,
      mark: "LT-1",
      values: { "electrical.photometric_profile": "troffer_2x4_led", "electrical.emergency_mode": "self_powered", "electrical.egress_fixture": true },
    });
    b.ok({
      type: "place_part",
      partId: "batt",
      typeId: "type-tower",
      levelId: "lvl-1",
      position: { x: 5000, y: 2000 },
      offsetMm: 2743,
      mark: "EM-1",
      values: { "electrical.photometric_profile": "troffer_2x4_led", "electrical.emergency_mode": "battery_pack", "electrical.egress_fixture": true },
    });

    const tower = b.head.elements.tower as PartInstance;
    const batt = b.head.elements.batt as PartInstance;
    const towerPhoto = resolveLuminairePhotometrics(b.head, tower, TOWER_TYPE);
    const battPhoto = resolveLuminairePhotometrics(b.head, batt, TOWER_TYPE);

    expect(towerPhoto.isEmergency).toBe(true);
    expect(towerPhoto.emergencyMode).toBe("self_powered");
    expect(towerPhoto.emergencyScale).toBe(1.0);
    expect(towerPhoto.endOfDischargeFactor).toBe(1.0);
    expect(towerPhoto.emergencyRating.source).toBe("declared");
    expect(emergencyModeOnEnable(b.head.elements, tower, TOWER_TYPE)).toBe("self_powered");

    // Contrast against battery_pack: capped at default 1400 lm (< 1.0 of 10,000 lm) and 0.6 end-of-discharge derate.
    expect(battPhoto.emergencyScale).toBeLessThan(0.2);
    expect(battPhoto.endOfDischargeFactor).toBe(0.6);

    // 3D lamp emitter stays at 100% output in both initial blackout and 90-min blackout.
    const lamps = ELECTRICAL_LAMPS.read(tower, b.head.elements) ?? [];
    expect(lamps).toHaveLength(1);
    expect(lamps[0]).toMatchObject({
      activeInNormal: true,
      activeInBlackout: true,
      blackoutScale: 1.0,
      blackout90MinScale: 1.0,
    });
  });

  it("illuminates an egress corridor at full output with no derate and passes when rated", () => {
    const b = new Building();
    b.ok({
      type: "place_part",
      partId: "tower",
      typeId: "type-tower",
      partType: TOWER_TYPE,
      levelId: "lvl-1",
      position: { x: 3000, y: 1200 },
      offsetMm: 2743,
      mark: "LT-1",
      values: {
        "electrical.photometric_profile": "troffer_2x4_led",
        "electrical.emergency_mode": "self_powered",
        "electrical.emergency_ballast_factor": 1.0,
        "electrical.emergency_runtime_min": 120,
        "electrical.emergency_end_factor": 1.0,
        "electrical.egress_fixture": true,
      },
    });
    const model: ModelState = {
      ...b.head,
      elements: {
        ...b.head.elements,
        corr: {
          id: asElementId("corr"),
          version: 1,
          authoredRev: {},
          partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
          kind: "room",
          number: "100",
          name: "Main Corridor",
          areaSqM: 14.4,
          outline: [
            { x: 0, y: 0 },
            { x: 6000, y: 0 },
            { x: 6000, y: 2400 },
            { x: 0, y: 2400 },
          ],
        },
      },
    };
    const res = evaluateEgressPhotometrics(model, { level: "lvl-1", gridSpacingFt: 2, workplaneHeightIn: 0 });
    const path = res.paths.find((p) => p.pathId === "corr");
    expect(path).toBeDefined();
    expect(path?.avgFc).toBeGreaterThan(1.0);
    expect(path?.avgFc90Min).toBeCloseTo(path?.avgFc ?? 0, 2);
    expect(path?.minFc90Min).toBeCloseTo(path?.minFc ?? 0, 2);
    expect(path?.pass).toBe(true);
    expect(path?.evidence.status).toBe("pass");
  });

  it("has no breaker control, ignores room switch legs, and is controlled only by its own switch", () => {
    const b = new Building();
    b.place("mdp", "switchboard", { panel_name: "MDP" }, "mdp");
    b.place("h1", "panel480", { panel_name: "H1" }, "h1", { x: 2000, y: 0 });
    b.ok({ type: "create_service_link", linkId: "f-h1", sourceId: "mdp", positions: [1, 3, 5], members: [{ elementId: "h1" }] });
    b.ok({ type: "place_part", partId: "sw1", typeId: "type-sw", partType: SWITCH_TYPE, levelId: "lvl-1", position: { x: 3000, y: 0 }, mark: "S-1", values: { voltage: 277, [LEG]: "a" } });
    b.place("lt-norm", "light", { voltage: 277, load_va: 40, [LEG]: "a" }, "lt-norm", { x: 4000, y: 0 });
    b.ok({
      type: "place_part",
      partId: "tower-free",
      typeId: "type-tower",
      partType: TOWER_TYPE,
      levelId: "lvl-1",
      position: { x: 5000, y: 0 },
      mark: "LT-1",
      values: { "electrical.emergency_mode": "self_powered", [LEG]: "a" },
    });
    b.ok({
      type: "place_part",
      partId: "tower-linked",
      typeId: "type-tower",
      levelId: "lvl-1",
      position: { x: 6000, y: 0 },
      mark: "LT-2",
      values: { voltage: 277, "electrical.emergency_mode": "self_powered" },
    });
    b.ok({
      type: "create_service_link",
      linkId: "c-1",
      sourceId: "h1",
      positions: [1],
      members: [{ elementId: "sw1" }, { elementId: "lt-norm" }, { elementId: "tower-linked" }],
    });

    const graph = new EffectGraph(effectReads(ELECTRICAL_EFFECTS, b.head.elements));
    const run = new EffectRun(graph);
    const turn = (elementId: string, on: boolean, position?: number) => {
      const handle = graph.handle(elementId, position);
      if (!handle) throw new Error(`no handle on ${elementId}`);
      run.put(handle.node, on);
    };

    // Both self-powered towers expose their own Switch handle.
    expect(graph.handlesOf("tower-free").map((h) => h.name)).toEqual(["Switch"]);
    expect(graph.handlesOf("tower-linked").map((h) => h.name)).toEqual(["Switch"]);

    // Opening the building breaker turns off lt-norm, but neither self-powered tower loses power.
    turn("h1", false, 1);
    expect(run.isRunning("lt-norm")).toBe(false);
    expect(run.isRunning("tower-free")).toBe(true);
    expect(run.isRunning("tower-linked")).toBe(true);
    expect(run.isSupplied("tower-free")).toBe(true);
    expect(run.isSupplied("tower-linked")).toBe(true);

    // Flipping the room wall switch does not control tower-free even when switch_leg matches.
    turn("h1", true, 1);
    turn("sw1", false);
    expect(run.isRunning("lt-norm")).toBe(false);
    expect(run.isRunning("tower-free")).toBe(true);

    // Only the tower's own switch controls it, without reporting "No power".
    turn("tower-free", false);
    expect(run.isRunning("tower-free")).toBe(false);
    expect(run.without("tower-free")).toBeNull();
    expect(run.isRunning("tower-linked")).toBe(true);
    turn("tower-free", true);
    expect(run.isRunning("tower-free")).toBe(true);

    // Standby, outage, and supply-path all agree: self-powered needs no building circuit and stays held on outage.
    const standby = standbyReport(b.head.elements, null);
    expect(standby.lifeSafety.selfPowered).toBe(2);
    expect(standby.lifeSafety.findings).toEqual([]);

    const outage = outageFrom(b.head.elements, { linkId: asElementId("c-1") });
    expect(outage?.lost.map((p) => p.id)).toContain("lt-norm");
    expect(outage?.lost.map((p) => p.id)).not.toContain("tower-linked");
    expect(outage?.held).toContainEqual(expect.objectContaining({ id: "tower-linked", note: expect.stringMatching(/self-powered/i) }));

    const paths = modeledSupplyPaths(b.head, { sourceId: "h1", loadIds: ["tower-free", "tower-linked"] }, { complete: true, holdsAll: () => true });
    expect("rows" in paths && paths.rows).toEqual([
      { loadId: "tower-free", status: "unassessed", stoppedAt: "tower-free", reason: "unsupported_standby" },
      { loadId: "tower-linked", status: "unassessed", stoppedAt: "tower-linked", reason: "unsupported_standby" },
    ]);
  });
});
