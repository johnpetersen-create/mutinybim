// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, planCommit, projectMaterialRecordId, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ROOM_FINISHES_SHEET, roomFinishesSheetSpec, roomFinishSchedule, type RoomFinishRow } from "../src";

beforeAll(() => installFirstPartyAddOns());

const at = (x: number, y: number) => ({ x: x * 1000, y: y * 1000 });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

/** A 5 x 4 m room, inside faces, 3 m walls in gypsum board. A slab 200 mm thick, its top at the floor. */
class Room {
  head: ModelState = { modelId: "finishes", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() {
    this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    const c = [at(-0.1, -0.1), at(5.1, -0.1), at(5.1, 4.1), at(-0.1, 4.1)];
    c.forEach((start, i) => this.ok({ type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1", placement: { kind: "line", start, end: c[(i + 1) % 4] }, size: { heightMm: 3000, thicknessMm: 200 }, values: { "material.id": "architecture.gypsum_partition" } }));
    this.slab("slab", rect(-1, -1, 6, 5), { "material.id": "architecture.concrete_slab" });
    this.ok({ type: "place_space_in_walls", spaceId: "r", levelId: "L1", seed: at(2, 2), number: "101", name: "OFFICE" });
  }
  slab(elementId: string, outline: object, values: object, offsetMm = 0): this {
    return this.ok({ type: "create_element", elementId, kind: "slab", levelId: "L1", placement: { kind: "area", outline }, baseOffsetMm: offsetMm, size: { thicknessMm: 200 }, values });
  }
  /** A rectangle, corner to corner in metres. */
  finish(elementId: string, [a, , b]: readonly { x: number; y: number }[], values?: object, label = "Sheet flooring"): this {
    if (!a || !b) throw new Error("two corners");
    return this.ok({ type: "create_element", elementId, kind: "component", category: "floor_finish", ...(label ? { label } : {}), levelId: "L1", placement: { kind: "point", position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }, size: { widthMm: b.x - a.x, depthMm: b.y - a.y }, ...(values ? { values } : {}) });
  }
  ceiling(ceilingId: string, outline: object, heightMm: number, material?: string, form?: string): this {
    this.ok({ type: "create_ceiling", ceilings: [{ ceilingId, levelId: "L1", outline, heightMm, ...(form ? { form } : {}) }] });
    return material ? this.ok({ type: "set_element_values", elementIds: [ceilingId], values: { "material.id": material } }) : this;
  }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-28T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
  read(): RoomFinishRow {
    const r = roomFinishSchedule(this.head, { levelId: "L1" });
    if ("refused" in r || !r.rooms[0]) throw new Error(JSON.stringify(r));
    return r.rooms[0];
  }
}
const said = (all: readonly { name: string | null; areaM2: number | null }[]) => all.map((f) => [f.name, f.areaM2 === null ? null : Math.round(f.areaM2 * 100) / 100]);

describe("roomFinishSchedule", () => {
  it("measures by hand: 20 m² of floor, half of it covered, 18 m of wall up to a 2.7 m ceiling and a 20 m² ceiling", () => {
    const row = new Room().finish("f", rect(0, 0, 2.5, 4), { "material.id": "architecture.terrazzo" }).ceiling("c", rect(0, 0, 5, 4), 2700, "architecture.act_ceiling").read();
    expect(row.areaM2).toBeCloseTo(20, 6);
    expect(said(row.floor)).toEqual([["Honed Terrazzo Floor", 10], ["Cast-in-Place Concrete", 10]]);
    // 18 m round, up to the ceiling at 2.7 m.
    expect(said(row.walls)).toEqual([["Gypsum Board", 48.6]]);
    expect(row.ceiling).toMatchObject([{ name: "Acoustic Ceiling Tile (2x4)", lowMm: 2700, highMm: 2700 }]);
    expect(row.ceiling[0]?.areaM2).toBeCloseTo(20, 6);
    expect(row.problems).toEqual([]);
  });

  it("counts overlapping finishes once, and only what lies in the room", () => {
    const row = new Room().finish("a", rect(-1, 0, 3, 4), { "material.id": "architecture.terrazzo" }).finish("b", rect(2, 0, 6, 4), { "material.id": "architecture.ceramic_tile" }).read();
    // a and b share 4 m². It goes to one of them, and the 20 m² still adds up.
    expect(row.floor.reduce((sum, f) => sum + (f.areaM2 ?? 0), 0)).toBeCloseTo(20, 6);
    expect(said(row.floor)).toEqual([["Honed Terrazzo Floor", 12], ["Ceramic Floor Tile", 8]]);
  });

  it("shows a cloud before the ceiling over it, and says what has no ceiling", () => {
    const row = new Room().ceiling("low", rect(0, 0, 2, 2), 2400, "architecture.ceramic_tile", "cloud").ceiling("c", rect(0, 0, 4, 4), 2700, "architecture.act_ceiling").read();
    expect(said(row.ceiling)).toEqual([["Acoustic Ceiling Tile (2x4)", 12], ["Ceramic Floor Tile", 4]]);
    expect(row.noCeilingM2).toBeCloseTo(4, 6);
    expect(row.problems.find((p) => p.problem === "ceiling_not_drawn")?.message).toBe("101 OFFICE: no ceiling is drawn over 20% of it.");
  });

  it("never passes a display default or a missing reference off as a finish", () => {
    const row = new Room().ceiling("c", rect(0, 0, 5, 4), 2700).ok({ type: "set_element_values", elementIds: ["slab"], values: { "material.id": null } }).read();
    expect(row.ceiling[0]?.name).toBeNull();
    expect(row.floor[0]?.name).toBeNull();
    expect(row.problems.map((p) => p.problem)).toEqual(["floor_not_stated", "ceiling_not_stated"]);
    const head = new Room().head;
    const slab = head.elements["slab"];
    const lost = roomFinishSchedule({ elements: { ...head.elements, slab: { ...slab, values: { "material.id": "gone.stone" } } as NonNullable<typeof slab> } }, { levelId: "L1" });
    expect(lost).toMatchObject({ rooms: [{ floor: [{ name: null }], problems: expect.arrayContaining([expect.objectContaining({ problem: "unknown_material", message: expect.stringContaining("gone.stone") })]) }] });
  });

  it("uses a floor finish's type name when it has no material, and leaves a high or low slab out", () => {
    // A component nobody named is called "Component", which says nothing.
    expect(said(new Room().finish("f", rect(0, 0, 5, 4)).read().floor)).toEqual([["Sheet flooring", 20]]);
    expect(said(new Room().finish("f", rect(0, 0, 5, 4), {}, "").read().floor)).toEqual([[null, 20]]);
    const row = new Room().slab("canopy", rect(0, 0, 5, 4), { "material.id": "architecture.ceramic_tile" }, 301).slab("pit", rect(0, 0, 5, 4), { "material.id": "architecture.ceramic_tile" }, -301).read();
    expect(said(row.floor)).toEqual([["Cast-in-Place Concrete", 20]]);
    expect(said(new Room().slab("curb", rect(0, 0, 1, 4), { "material.id": "architecture.ceramic_tile" }, 300).read().floor)).toEqual([["Cast-in-Place Concrete", 16], ["Ceramic Floor Tile", 4]]);
  });

  it("shows the raised surface above a finish and watches its project material", () => {
    const material = { type: "material", id: "project.stone", name: "Local stone", category: "stone", color: "#b9d7ef" };
    const room = new Room().ok({ type: "save_catalog_entry", entry: material })
      .finish("f", rect(0, 0, 5, 4))
      .slab("step", rect(0, 0, 1, 4), { "material.id": material.id }, 150);
    expect(said(room.read().floor)).toEqual([["Sheet flooring", 16], ["Local stone", 4]]);
    const block = roomFinishesSheetSpec(room.head, { subjectId: asElementId("L1") });
    if ("refused" in block) throw new Error(block.refused);
    expect(block.reads).toContain(projectMaterialRecordId(material.id));
  });

  it("prints as a block, watches what is drawn later, and refuses what it can't read", () => {
    const { head } = new Room().ceiling("c", rect(0, 0, 5, 4), 2700, "architecture.act_ceiling");
    const block = (options: Record<string, string | number | boolean>) => roomFinishesSheetSpec(head, { subjectId: asElementId("L1"), options });
    const spec = block({ areas: false, rooms: "101" });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.[0]?.rows[0]?.slice(0, 5)).toEqual(["101", "OFFICE", "Cast-in-Place Concrete", "Gypsum Board", "Acoustic Ceiling Tile (2x4)"]);
    expect(spec.reads).toEqual(expect.arrayContaining(["r", "w0", "slab", "c"]));
    const later = new Room().finish("f", rect(0, 0, 5, 4)).head.elements["f"];
    expect(later && ROOM_FINISHES_SHEET.additionalReads?.(head, { subjectId: asElementId("L1") })(later)).toBe(true);
    expect(block({ rooms: "101, 999" })).toEqual({ refused: "Level 1 has no room numbered 999." });
    expect(block({ colour: "red" })).toMatchObject({ refused: expect.stringContaining("colour") });
    expect(roomFinishSchedule(head, { levelId: "slab" })).toMatchObject({ refused: expect.stringContaining("not a level") });
  });
});
