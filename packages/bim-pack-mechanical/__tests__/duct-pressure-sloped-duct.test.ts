// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Pressure through a duct at a slope no list holds. The leaning leg counts its true length, not its length in plan,
 * and its elbows take the angle they turn. Every expected number is worked by hand, not read back from the engine.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, builtinPartType, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { systemPressure } from "../src";

const FT = 304.8;
const D = 8 * 25.4;
const SLOPE = (20 * Math.PI) / 180;
const SD = builtinPartType("builtin:supply-diffuser-24@1");
installFirstPartyAddOns();

let n = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `sl-${++n}-key`, baseRevision: model.revision, actor: { id: "sam", name: "Sam", kind: "human" }, command }, () => "2026-12-29T00:00:00.000Z"));
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

it("counts a 20 degree leg's true length and its 20 degree elbows", () => {
  if (!SD) throw new Error("starter library");
  const low = 9 * FT;
  const high = low + 4 * FT * Math.tan(SLOPE);
  const system = { id: "sa", kind: "supply_air", name: "Supply" } as const;
  const round = { type: "route_run", levelId: "L", domain: "duct", size: { shape: "round", diameter: D }, system, insulation: null } as const;
  let m: ModelState = { modelId: "slope", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "place_part", partId: "sd", typeId: SD.id, partType: SD.definition, levelId: "L", position: { x: 16 * FT, y: 0 }, offsetMm: 8 * FT, mark: "SD-1" });
  m = commit(m, { ...round, idPrefix: "d", elevationMm: low, riseStyle: "vertices", points: [{ x: 0, y: 0, elevationMm: low }, { x: 3 * FT, y: 0, elevationMm: low }, { x: 7 * FT, y: 0, elevationMm: high }, { x: 10 * FT, y: 0, elevationMm: high }] });
  m = commit(m, { ...round, idPrefix: "e", elevationMm: high, points: [], from: { kind: "run_end", elementId: "d-s3", port: "end" }, to: { kind: "part", partId: "sd", connectorId: "neck" } });
  const r = systemPressure(m, "sa");
  const leg = r?.elements["d-s2"];
  const elbow = r?.elements["d-f1"];
  if (leg?.kind !== "segment" || elbow?.kind !== "fitting") throw new Error("no leg or elbow");
  // 150 cfm in 8 in. round: 0.07079 m3/s over 0.03243 m2 is 2.183 m/s, a velocity pressure of 2.869 Pa in standard air.
  expect(leg.flowCfm).toBe(150);
  // 4 ft / cos 20 is 1297.4 mm. Each r/D 1.5 elbow takes 304.8 x tan 10 = 53.7 mm of it, which leaves 1190 mm of straight duct.
  expect(leg.straightLengthMm).toBeCloseTo(1190, 0);
  // Colebrook at Re 29,500 and 0.09 mm: f = 0.0247. 0.0247 x 1.190 / 0.2032 x 2.869 = 0.415 Pa.
  expect(leg.lossPa).toBeCloseTo(0.415, 2);
  // A 5-piece elbow's 0.24 at 90 degrees times 0.31 for 20 degrees is 0.0744. Times 2.869 is 0.2135 Pa.
  expect(elbow.lossPa).toBeCloseTo(0.2135, 3);
});
