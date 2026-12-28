// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { RED_OXIDE_STEEL, winterBlocks, winterSite } from "@permitzip/bim-first-party/seed";

/**
 * A steel frame on a winter site to walk round (`BIM_DEV_MODEL=winter-site`), for judging the look by.
 * It opens with the same walk twice: as `winterSite` dresses it, and plain.
 */
const YARD = { minX: -16_000, minY: -9000, maxX: 18_000, maxY: 24_000 } as const;
const TOP = 5400, SEAT = 4200, HALF = 125;
const steel = (typeName: string, list: readonly (readonly [number, number, number, number, number, number])[]) => winterBlocks(typeName, list.map((block) => [...block, RED_OXIDE_STEEL.id] as const), [RED_OXIDE_STEEL]);
const column = steel("Column", [[-250, -250, 0, 250, 250, 40], [-HALF, -HALF, 40, -HALF + 20, HALF, TOP], [HALF - 20, -HALF, 40, HALF, HALF, TOP], [-HALF + 20, -7, 40, HALF - 20, 7, TOP]]);
const beam = steel("Beam", [[-3050, -115, 0, 3050, 115, 20], [-3050, -7, 20, 3050, 7, 590], [-3050, -115, 590, 3050, 115, 610]]);

export function createWinterSiteDemoModel(modelId = "winter-site-demo"): ModelState {
  installFirstPartyAddOns();
  const grid = [[6000, 5600], [12_350, 5600], [12_350, 11_950], [6000, 11_950]] as const;
  const view = (viewId: string, name: string, eye = { x: -5500, y: -6500, z: 1700 }, target = { x: 4500, y: 6500, z: 2700 }): Command => ({
    type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
    camera: { eye, target, up: { x: 0, y: 0, z: 1 }, fovDeg: 65, orthoHeightMm: 9000 },
    cropBox: { center: { x: 1000, y: 7500, z: 40_000 }, halfSize: { x: 210_000, y: 210_000, z: 45_000 }, rotationDeg: 0 },
  });
  const apply = (from: ModelState, commands: readonly Command[]) => withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`[winter-site-demo] ${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (m.revision + 1) as Revision };
  }, from));
  const model = apply({ modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    view("view-winter-walk", "Winter site"), view("view-plain-walk", "Same site, plain"), view("view-winter-above", "From above", { x: -34_000, y: -44_000, z: 24_000 }, { x: 4000, y: 12_000, z: 0 }),
  ]);
  return apply(model, [
    ...winterSite(model, { id: "winter", levelId: "L1", yard: YARD, viewIds: ["view-winter-walk", "view-winter-above"], office: { x: -10_500, y: 18_500 } }),
    { type: "set_view_properties", viewId: "view-plain-walk", props: { visualStyle: "shaded_edges", detailLevel: "fine", groupDisplay: { "winter-ground": "show" } } },
    ...grid.map(([x, y], i): Command => ({ type: "place_part", partId: `column-${i + 1}`, typeId: "column-type", levelId: "L1", position: { x, y }, mark: `COLUMN-${i + 1}`, ...(i ? {} : { partType: column }) })),
    ...([[9175, 11_950, 0], [6000, 8775, 90], [12_350, 8775, 90]] as const).map(([x, y, rotationDeg], i): Command => ({ type: "place_part", partId: `beam-${i + 1}`, typeId: "beam-type", levelId: "L1", position: { x, y }, rotationDeg, offsetMm: SEAT, mark: `BEAM-${i + 1}`, ...(i ? {} : { partType: beam }) })),
  ]);
}
