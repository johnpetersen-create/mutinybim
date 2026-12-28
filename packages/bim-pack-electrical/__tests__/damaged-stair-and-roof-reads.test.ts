/**
 * @jest-environment node
 *
 * Lighting reads stairs and roofs the architecture add-on stored. A field of the wrong type counts as missing: it
 * neither stops the read nor puts a corner with no coordinate in the Radiance scene.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportRadianceScene, extractStairs3D } from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();

const COMMANDS: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 },
  { type: "create_element", elementId: "st", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4500, y: 0 } }, size: { widthMm: 1200 } },
  { type: "create_element", elementId: "rf", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }] }, size: { thicknessMm: 200 } },
];

/** A model with one stair and one roof, then `fields` written over one of them as a damaged file would hold them. */
function modelWith(id: "st" | "rf", fields: object): ModelState {
  let m: ModelState = { modelId: "damaged-reads", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  withUpgradePolicy(() => true, () => {
    for (const command of COMMANDS) {
      const res = executeCommand(m, command);
      if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
      m = res.model;
    }
  });
  const el = m.elements[id];
  if (!el) throw new Error(`no ${id}`);
  return { ...m, elements: { ...m.elements, [id]: Object.assign({}, el, fields) } };
}

describe("lighting reads of damaged stairs and roofs", () => {
  it("names a stair by its id when its stored name isn't text", () => {
    expect(extractStairs3D(modelWith("st", { name: "East stair" }))[0]?.name).toBe("East stair");
    expect(extractStairs3D(modelWith("st", { name: 7 }))[0]?.name).toBe("Stair (st)");
  });

  it("leaves a roof with a broken corner out of the Radiance scene", () => {
    expect(exportRadianceScene(modelWith("rf", {})).geometryRad).toContain("roof_rf");
    const { geometryRad } = exportRadianceScene(modelWith("rf", { outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000 }] }));
    expect(geometryRad).not.toMatch(/roof_rf|NaN|undefined/);
  });
});
