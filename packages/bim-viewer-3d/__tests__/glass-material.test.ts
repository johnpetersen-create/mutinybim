/**
 * @jest-environment node
 *
 * An element or its type names the material of its glass beside its frame's, and the drawn body, the 3D view's solids and
 * the exported scene (GLB, stills) all take it. Before, a window's pane always had one built-in look and `material.id`
 * changed only its frame.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, MATERIAL_GLAZING_ID_KEY as GLASS, type ClassSolidPart } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { element, twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { classBodySolids } from "../src/native-geometry";

installFirstPartyAddOns();

const CLEAR = "architecture.clear_glazing";
const TINTED = "architecture.curtain_wall_glass";
const OAK = "architecture.wood_oak";
type Values = Record<string, string | number | boolean>;

function model(wall: Values = {}): Log {
  const m = twoLevels("glass-material");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 9000, y: 0 } }, values: wall });
  m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w", s: 2000, side: 1, size: { widthMm: 1200, heightMm: 1500 }, values: { "opening.sill_mm": 900 } });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "w", s: 6000, side: 1, size: { widthMm: 1000, heightMm: 2100 }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.glazed_leaf": true } });
  return m;
}
const parts = (m: Log, id: string): readonly ClassSolidPart[] => classSolidsOf(element(m.head, id), { elements: m.head.elements, floorMm: 0 }, activeClassRegistry()) ?? [];
const finishes = (m: Log, id: string) => {
  const of = (glass: boolean) => [...new Set(parts(m, id).filter((p) => (p.look === "glazing") === glass).map((p) => p.materialId))];
  return { glass: of(true), frame: of(false) };
};
const set = (m: Log, id: string, values: Record<string, string | null>) => m.ok({ type: "set_element_values", elementIds: [id], values });
/** The materials an exported scene gives an element, as the stills read them. */
const exportedMaterials = (m: Log, id: string) => {
  const scene = extractExportScene(m.head, { kind: "model" }, { detail: "fine", separatePartMaterials: true });
  const node = scene.nodes.find((n) => n.id === id)!;
  return (node.materialGroups ?? [{ materialIndex: node.materialIndex }]).map((g) => scene.materials[g.materialIndex]!);
};

describe("a glass material", () => {
  it.each(["win", "door"])("%s: its glass takes the one it names and its frame keeps its own", (id) => {
    const m = model();
    expect(finishes(m, id)).toEqual({ glass: [undefined], frame: [undefined] });
    set(m, id, { [GLASS]: CLEAR });
    expect(finishes(m, id)).toEqual({ glass: [CLEAR], frame: [undefined] });
    // The frame's material still leaves the glass alone.
    set(m, id, { "material.id": OAK });
    expect(finishes(m, id).glass).toEqual([CLEAR]);
    set(m, id, { [GLASS]: null });
    expect(finishes(m, id).glass).toEqual([undefined]);
  });

  it("with none named, the body is the same as before in every value", () => {
    const m = model();
    const before = JSON.stringify([parts(m, "win"), parts(m, "door")]);
    set(m, "win", { "material.id": OAK, "architecture.glazing_colour": "Bronze" });
    expect(JSON.stringify([parts(m, "win"), parts(m, "door")])).toBe(before);
  });

  it("comes from the type until the window names its own, and a change to the type redraws it", () => {
    const m = model();
    m.ok({ type: "create_element_type", typeId: "t", name: "Clear", forKinds: ["opening"], size: { widthMm: 1200, heightMm: 1500 }, values: { [GLASS]: CLEAR } });
    m.ok({ type: "set_element_type", elementIds: ["win"], typeId: "t" });
    expect(finishes(m, "win").glass).toEqual([CLEAR]);
    set(m, "t", { [GLASS]: TINTED });
    expect(finishes(m, "win").glass).toEqual([TINTED]);
    set(m, "win", { [GLASS]: CLEAR });
    expect(finishes(m, "win").glass).toEqual([CLEAR]);
  });

  it("reaches the 3D view's solids and the exported scene", () => {
    const m = model();
    const paneOf = () => classBodySolids(element(m.head, "win"), parts(m, "win")).find((s) => s.group === "glazing");
    expect(paneOf()?.materialId).toBeUndefined();
    const usual = exportedMaterials(m, "win").map((x) => x.id);
      set(m, "win", { [GLASS]: CLEAR });
    expect(paneOf()?.materialId).toBe(CLEAR);
    const named = exportedMaterials(m, "win");
    const glass = named.find((x) => !usual.includes(x.id));
    expect(glass?.id).toBe(`mat:${CLEAR}`);
    expect(glass?.baseColorFactor[3]).toBeCloseTo(0.32);
    // The frame's row is the one it had.
    expect(named.map((x) => x.id)).toContain(usual[0]);
  });

  it("a storefront's glass is its own panes' and its door's and window's, until one names another", () => {
    const m = model({ "architecture.wall_function": "CURTAIN", "material.id": TINTED });
    const bar = "architecture.bronze_mullion";
    expect(finishes(m, "w")).toEqual({ glass: [undefined], frame: [bar] });
    expect(finishes(m, "win")).toEqual({ glass: [undefined], frame: [bar] });
    set(m, "w", { [GLASS]: CLEAR });
    for (const id of ["w", "win", "door"]) expect(finishes(m, id)).toEqual({ glass: [CLEAR], frame: [bar] });
    set(m, "win", { [GLASS]: TINTED });
    expect(finishes(m, "win")).toEqual({ glass: [TINTED], frame: [bar] });
    // Its own frame material leaves the storefront's glass in it.
    set(m, "door", { "material.id": OAK });
    expect(finishes(m, "door")).toEqual({ glass: [CLEAR], frame: [undefined] });
  });

  it("can be a material saved in the model, which can't be deleted while a window uses it", () => {
    const m = model();
    m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.bronze_glass", name: "Bronze glass", category: "glazing", color: "#6b4a2f", opacity: 0.55 } });
    set(m, "win", { [GLASS]: "project.bronze_glass" });
    expect(finishes(m, "win").glass).toEqual(["project.bronze_glass"]);
    expect(exportedMaterials(m, "win").some((x) => x.id === "mat:project.bronze_glass" && x.baseColorFactor[3] === 0.55)).toBe(true);
    expect(m.refused({ type: "delete_catalog_entry", entryType: "material", name: "project.bronze_glass" })).toMatch(/used by/);
  });

  it.each(["window", "type"])("keeps a %s's glass valid through a catalog edit or rename", (target) => {
    const m = model();
    const base = { type: "material", id: "project.bronze_glass", name: "Bronze glass", color: "#6b4a2f" };
    const glass = { ...base, category: "glazing" };
    m.ok({ type: "save_catalog_entry", entry: glass });
    if (target === "type") {
      m.ok({ type: "create_element_type", typeId: "t", name: "Bronze", forKinds: ["opening"], values: { [GLASS]: base.id } });
      m.ok({ type: "set_element_type", elementIds: ["win"], typeId: "t" });
    } else set(m, "win", { [GLASS]: base.id });
    const renamed = "project.new_glass";
    const before = m.head.revision;
    for (const entry of [base, { ...base, category: "wood" }]) {
      expect(m.refused({ type: "save_catalog_entry", entry })).toMatch(/glazing/);
      expect(m.refused({ type: "save_catalog_entry", replaces: base.id, entry: { ...entry, id: renamed } })).toMatch(/glazing/);
    }
    expect(m.head.revision).toBe(before);
    expect(finishes(m, "win").glass).toEqual([base.id]);
    const paint = { ...glass, color: "#7c5f4a" };
    m.ok({ type: "save_catalog_entry", entry: paint });
    expect(finishes(m, "win").glass).toEqual([base.id]);
    m.ok({ type: "save_catalog_entry", replaces: base.id, entry: { ...paint, id: renamed } });
    expect(finishes(m, "win").glass).toEqual([renamed]);
  });

  it("refuses a material that isn't in the model or isn't glass, wherever it is written", () => {
    const m = model();
    const start = m.head;
    const values = (id: string) => ({ values: { [GLASS]: id } });
    const place = { type: "create_hosted", elementId: "x", kind: "opening", openingType: "window", hostId: "w", s: 4000, side: 1, size: { widthMm: 600, heightMm: 600 } };
    const wall = { type: "create_element", elementId: "y", kind: "wall", levelId: "L1", size: { thicknessMm: 100, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 3000, y: 4000 } } };
    const chain = { type: "create_elements", idPrefix: "z", kind: "wall", levelId: "L1", closed: false, size: { thicknessMm: 100, heightMm: 3000 }, points: [{ x: 0, y: 6000 }, { x: 3000, y: 6000 }] };
    for (const command of [{ type: "set_element_values", elementIds: ["win"] }, { type: "create_element_type", typeId: "t", name: "T", forKinds: ["opening"] }, place, wall, chain]) {
      expect(m.refused({ ...command, ...values("no.such_glass") })).toMatch(/^There is no material "no\.such_glass" to use as the glass\. Choose one of category "glazing": .*architecture\.clear_glazing/);
      expect(m.refused({ ...command, ...values(OAK) })).toMatch(/\(architecture\.wood_oak\) can't be the glass: its category is "[a-z_]+"\. Choose one of category "glazing"/);
      expect(m.refused({ ...command, ...values("#ffffff") })).toMatch(/can't be the glass: it has no category/);
    }
    expect(m.head).toBe(start);
  });
});
