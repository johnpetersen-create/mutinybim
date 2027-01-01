/**
 * One made-up boring on a section, before and after proposed grade goes up a metre.
 * The contact stays at 97 m and its cover goes from 3 to 4 m.
 *
 * Synthetic values only. The proposed ground is a flat square from the civil add-on's own command.
 */
import { buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { boringReadout, GEOTECH_PACK, geotechKit, type BoringReadout } from "../src";

const SET = PackSet.create([CIVIL_PACK, GEOTECH_PACK]);

const place = geotechKit.placeBoring({
  id: "b1", levelId: "L1", position: { x: 10_000, y: 2_500 },
  log: {
    name: "B-1", tiltDeg: 0, collar: { elevation: 100, unit: "m", datum: "project" }, depthUnit: "m", totalDepth: 10,
    layers: [
      { top: 0, bottom: 3, description: "Made ground, loose silty sand with brick" },
      { top: 3, bottom: 5.5, description: "Firm grey clay", code: "CL" },
      { top: 7, bottom: 10, description: "Dense brown sand", code: "SP" },
    ],
    samples: [{ id: "S1", type: "split spoon", top: 1.5, bottom: 1.95, result: "4-6-9" }],
    water: [
      { depth: 2.1, date: "2026-03-02", method: "Open hole, during drilling" },
      { depth: 4.6, date: "2026-03-03", method: "Open hole, 24 h" },
    ],
    stopped: { reason: "target_depth" },
    source: { document: "Synthetic log B-1, made up for this example" },
  },
});

const grade = (elevationMm: number) => ({
  type: "civil.build_grading_surface", id: "gs", name: "Proposed ground", role: "proposed", linearUnit: "m", levelId: "L1", featureLineIds: [],
  spotPoints: ([[-10, -10], [40, -10], [40, 20], [-10, 20]] as const).map(([x, y]) => ({ xMm: x * 1000, yMm: y * 1000, elevationMm })),
});

function run(model: ModelState, command: object): ModelState {
  const done = executeCommand(model, commandSchema.parse(command));
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}

export interface GradeChange {
  readonly before: { readonly readout: BoringReadout; readonly svg: string };
  readonly after: { readonly readout: BoringReadout; readonly svg: string };
}

export function runGradeChange(): GradeChange {
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => {
    const empty: ModelState = { modelId: "geotech-grade-change", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric", packs: SET.pins() } };
    const site = [
      { type: "create_level", levelId: "L1", name: "Site datum", elevationMm: 100_000 },
      place,
      {
        type: "create_view", viewId: "section", name: "Section through B-1", viewType: "section", crop: { min: { x: 0, y: 88_000 }, max: { x: 24_000, y: 103_000 } },
        props: { scale: 100, section: { start: { x: 0, y: 0 }, end: { x: 24_000, y: 0 }, depthMm: 5_000, direction: 1 } },
      },
      grade(100_000),
    ].reduce(run, empty);
    const show = (model: ModelState) => {
      const readout = boringReadout(model.elements, "b1");
      if (!readout) throw new Error("The boring is gone.");
      return { readout, svg: sceneToSvg(buildViewScene(model, "section").scene) };
    };
    return { before: show(site), after: show(run(site, grade(101_000))) };
  }));
}
