/**
 * @jest-environment node
 *
 * A material whose colour is for display only (`displayColorOnly`, as an IFC import makes from its file's colours) is
 * no measured surface: a room bounded by it keeps the standard reflectances and doesn't say they came from materials,
 * the Radiance export doesn't tint by it, and it counts as glass only by its opacity, never by its name. A stated
 * `reflectance` still wins. Without the marker everything reads as before.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type MaterialDef, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_ROOM_REFLECTANCES, deriveSpaceReflectances, exportRadianceScene, isGlazingMaterial, materialReflectance, materialTransmittance } from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();

const OUTLINE = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }];

/** A room of four walls and a floor slab, all of one dark material saved with `extra`. */
function room(extra: Record<string, unknown>): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_catalog_entry", entry: { type: "material", id: "project.dark_board", name: "Dark board", color: "#4d4d4d", ...extra } } as unknown as Command,
    {
      type: "add_architecture",
      levelId: "L1",
      walls: OUTLINE.map((p, i) => ({ wallId: `w${i}`, start: p, end: OUTLINE[(i + 1) % 4]!, thicknessMm: 150, heightMm: 2700 })),
      rooms: [{ roomId: "r1", number: "101", name: "Office", outline: OUTLINE }],
      openings: [],
      casework: [],
    } as unknown as Command,
    { type: "create_element", elementId: "s1", kind: "slab", levelId: "L1", placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 200 } } as unknown as Command,
    { type: "set_element_values", elementIds: ["w0", "w1", "w2", "w3", "s1"], values: { "material.id": "project.dark_board" } },
  ];
  return withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "display-colour", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const c of commands) {
      const r = executeCommand(m, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      m = r.model;
    }
    return m;
  });
}

const reflectances = (m: ModelState) => deriveSpaceReflectances(m, OUTLINE, "L1", 0, 2700);

describe("a room whose walls and floor have a display colour only", () => {
  it("keeps the standard reflectances and doesn't say they came from materials", () => {
    const { ceiling, wall, floor } = DEFAULT_ROOM_REFLECTANCES;
    expect(reflectances(room({ displayColorOnly: true }))).toMatchObject({ ceiling, wall, floor, source: "default" });
  });

  it("without the marker the dark colour is read as before, and a stated reflectance always wins", () => {
    const measured = reflectances(room({}));
    expect(measured.source).toBe("materials");
    expect(measured.wall).toBeLessThan(0.1);
    expect(measured.floor).toBeLessThan(0.1);
    expect(reflectances(room({ displayColorOnly: true, reflectance: 0.3 }))).toMatchObject({ wall: 0.3, floor: 0.3, source: "materials" });
  });

  it("the Radiance export gives it a neutral grey, not the display colour", () => {
    const rad = (m: ModelState) => exportRadianceScene(m).materialsRad.split("\n\n").find((block) => block.includes("project.dark_board")) ?? "";
    const rgb = (block: string) => block.trim().split("\n").at(-1)?.split(" ").slice(1, 4);
    const [r, g, b] = rgb(rad(room({ displayColorOnly: true }))) ?? [];
    expect(r).toBeDefined();
    expect(new Set([r, g, b]).size).toBe(1);
  });
});

describe("glass, for a display colour", () => {
  const def = (name: string, extra: Partial<MaterialDef> = {}): MaterialDef => ({ id: "project.m", name, color: "#e8e4d8", displayColorOnly: true, ...extra });

  it("an opaque material named like glass is not glass", () => {
    const board = def("Glass wool board");
    expect(isGlazingMaterial(board)).toBe(false);
    expect(materialTransmittance(board)).toBe(0);
    expect(materialReflectance(board, 0.5)).toBe(0.5);
    // Without the marker the name still decides, as it always has.
    expect(isGlazingMaterial({ ...board, displayColorOnly: undefined })).toBe(true);
  });

  it("a see-through one is glass, passing the light its opacity leaves", () => {
    const pane = def("Pane", { opacity: 0.15 });
    expect(isGlazingMaterial(pane)).toBe(true);
    expect(materialTransmittance(pane)).toBe(0.85);
  });
});
