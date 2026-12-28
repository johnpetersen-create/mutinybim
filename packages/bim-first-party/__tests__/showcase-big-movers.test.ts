// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase G-454: four big machines on one floor. Each machine has a test of its own. This one asks whether they have
 * room beside each other, whether the numbers on the sheet are right, and whether the sheet still prints.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { asElementId, asRevision, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, setPartMeshProvider, sheetProof, withUpgradePolicy, type Command, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { BIG_MOVER_COUNTERWEIGHT_BRIDGE } from "../src/seed/big-mover-counterweight-bridge";
import { GANTRY_CRANE } from "../src/seed/big-mover-gantry-crane";
import { HANGAR_DOOR } from "../src/seed/big-mover-hangar-door";
import { BIG_MOVER_JIB_CRANE } from "../src/seed/big-mover-jib-crane";
import { bigMoverNumbers, SHOWCASE_BIG_MOVERS, showcaseBigMoversSheet } from "../src/seed/showcase-big-movers";
import { SHOWCASE_BIG_MOVERS as FROM_SEED } from "../src/seed";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const { machines, floorMm, start, origin } = SHOWCASE_BIG_MOVERS;
const RAD = Math.PI / 180;
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
/** Everywhere a machine can reach, on the sheet's own floor. The jib crane's is a circle, kept apart below. */
const reach: Readonly<Record<"door" | "bridge" | "gantry", Box>> = {
  door: [machines.door.at.x + HANGAR_DOOR.footprint.x[0], machines.door.at.y + HANGAR_DOOR.footprint.y[0], machines.door.at.x + HANGAR_DOOR.footprint.x[1], machines.door.at.y + HANGAR_DOOR.footprint.y[1]],
  bridge: [machines.bridge.at.x + BIG_MOVER_COUNTERWEIGHT_BRIDGE.footprint.min[0], machines.bridge.at.y + BIG_MOVER_COUNTERWEIGHT_BRIDGE.footprint.min[1], machines.bridge.at.x + BIG_MOVER_COUNTERWEIGHT_BRIDGE.footprint.max[0], machines.bridge.at.y + BIG_MOVER_COUNTERWEIGHT_BRIDGE.footprint.max[1]],
  gantry: [machines.gantry.at.x + GANTRY_CRANE.footprint.x[0], machines.gantry.at.y + GANTRY_CRANE.footprint.y[0], machines.gantry.at.x + GANTRY_CRANE.footprint.x[1], machines.gantry.at.y + GANTRY_CRANE.footprint.y[1]],
};
const jib = { ...machines.jib.at, r: BIG_MOVER_JIB_CRANE.footprint.clearRadiusMm };

let model: ModelState;
const after = (from: ModelState, command: Command): ModelState => {
  const result = withUpgradePolicy(() => true, () => executeCommand(from, command));
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
};
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  const empty: ModelState = { modelId: "g454", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...showcaseBigMoversSheet()].reduce(after, empty);
}, 60_000);
afterAll(() => setPartMeshProvider(null));

it("prints numbers that arithmetic agrees with", () => {
  const { clearWayMm, weightTravelMm, loadMovesMm, hookReachMm } = bigMoverNumbers();
  expect(clearWayMm).toBeCloseTo(2 * (1260 + 6300 - 1259), 6);
  // The rope from a pin 6,000 out to a sheave of radius 350, 1,000 behind the hinge and 8,000 over it, then round to its back.
  const rope = (deg: number) => {
    const [y, z] = [6000 * Math.cos(deg * RAD) + 1000, 6000 * Math.sin(deg * RAD) - 8000], straight = Math.sqrt(y * y + z * z - 350 * 350);
    return { straight, round: 350 * (Math.PI - Math.atan2(z, y) - Math.atan2(straight, 350)) };
  };
  const [down, up] = [rope(0), rope(70)];
  expect([down.straight, up.straight, down.round - up.round].map((n) => Math.round(n * 10) / 10)).toEqual([10_624.4, 3843.3, 47.4]);
  expect(weightTravelMm).toBeCloseTo(down.straight - up.straight + down.round - up.round, 3);
  expect([loadMovesMm.trolley, loadMovesMm.travel, loadMovesMm.raise]).toEqual([2 * 4300, 2 * 4000, 3600]);
  expect(hookReachMm).toBeCloseTo(900 + 10_000 * 0.5 + 280, 6);
});

it("gives each machine room to do all it can, on the floor and clear of the others", () => {
  const boxes = Object.entries(reach);
  for (const [name, [x0, y0, x1, y1]] of boxes) {
    expect([name, x0 > 0, y0 > 0, x1 < floorMm.x, y1 < floorMm.y]).toEqual([name, true, true, true, true]);
    // Nearest point of the box to the middle of the jib's circle.
    const [x, y] = [Math.min(Math.max(jib.x, x0), x1), Math.min(Math.max(jib.y, y0), y1)];
    expect([name, Math.hypot(x - jib.x, y - jib.y) > jib.r]).toEqual([name, true]);
    // A walk starts in the open.
    expect(start.x > x0 - 1000 && start.x < x1 + 1000 && start.y > y0 - 1000 && start.y < y1 + 1000).toBe(false);
  }
  for (const [a, [ax0, ay0, ax1, ay1]] of boxes) for (const [b, [bx0, by0, bx1, by1]] of boxes) {
    if (a < b) expect([a, b, ax1 < bx0 || bx1 < ax0 || ay1 < by0 || by1 < ay0]).toEqual([a, b, true]);
  }
  expect(jib.x - jib.r > 0 && jib.y - jib.r > 0 && jib.y + jib.r < floorMm.y).toBe(true);
});

it("keeps every machine whole in the view people walk in, wherever they work it", () => {
  const view = model.elements[asElementId(SHOWCASE_BIG_MOVERS.view)];
  const box = view?.kind === "view" ? view.props?.cropBox3d : undefined;
  if (!box) throw new Error("the walk view has a box");
  // The jib crane's wheels stop at the floor's edge, and its jib reaches past it.
  for (const [x, y] of [[0, 0], [floorMm.x, floorMm.y]] as const) {
    expect(Math.abs(origin.x + x - box.center.x) + jib.r).toBeLessThan(box.halfSize.x);
    expect(Math.abs(origin.y + y - box.center.y) + jib.r).toBeLessThan(box.halfSize.y);
  }
  expect(box.center.z + box.halfSize.z).toBeGreaterThan(BIG_MOVER_JIB_CRANE.footprint.heightMm);
  expect(box.center.z - box.halfSize.z).toBeLessThan(-150);
});

it("keeps everything on the sheet inside its drawing area", () => {
  expect(sheetProof(model, SHOWCASE_BIG_MOVERS.sheet, { projectName: "Showcase" }).findings).toEqual([]);
});

it("prints in under 2 MB, with no machine all bolts, and leaves those to the view people walk in", () => {
  const drawn = (from: ModelState, view: string) => buildViewScene(from, view).scene.primitives.filter((p: Primitive) => p.kind === "line" || p.kind === "fill").length;
  expect(sceneToSvg(buildSheetSceneFor(model, SHOWCASE_BIG_MOVERS.sheet, { projectName: "Showcase" })).length).toBeLessThan(2_000_000);
  // As many as showcase-site-vehicles lets one machine add.
  for (const { id, mark } of Object.values(machines)) {
    const without = after(model, { type: "delete_elements", ids: [id] } as Command);
    for (const view of ["view-g454-printed", "view-g454-plan"]) expect([mark, view, drawn(model, view) - drawn(without, view) < 4000]).toEqual([mark, view, true]);
  }
}, 60_000);

it("stays out of the building's own schedules", () => {
  const groups = Object.values(model.elements).filter((el) => el.kind === "part" || el.kind === "slab").map((el) => ("groupId" in el ? el.groupId : undefined));
  expect(groups).toHaveLength(5); // One floor and four machines, without external barriers.
  expect(groups.every((id) => isShowcaseStudyGroup(id))).toBe(true);
  expect(FROM_SEED).toBe(SHOWCASE_BIG_MOVERS);
});
