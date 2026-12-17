/**
 * @jest-environment node
 *
 * A ceiling keeps its own thickness (`thicknessMm`), up from its underside (`heightMm`). Absent, it is drawn
 * 20 mm thick, as every ceiling was before, so existing models don't change. `create_ceiling` and `edit_ceiling`
 * take it; a named type's `size.thicknessMm` is copied in when no thickness is sent; `null` clears it. The mesh
 * export (and the clash checks that read it) draws it that thick.
 *
 * Fails on main: the commands refuse `thicknessMm`, and the mesh export draws every ceiling 20 mm thick.
 */
import { asElementId, ceilingHeightAt, ceilingThicknessMm, isCeiling, storedCeilingThicknessMm, type Ceiling, type ModelState } from "../src";
import { extractExportScene } from "../src/formats";
import { twoLevels, type Log } from "./a13a-fixtures";
import { summaryOf } from "./c7c-fixtures";

const ROOM = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];

const ceilingOf = (m: Log | ModelState, id: string): Ceiling => {
  const el = ("head" in m ? m.head : m).elements[id];
  if (!isCeiling(el)) throw new Error(`${id} is not a ceiling`);
  return el;
};

/** The mesh export's vertical extent for one element, mm above project zero. */
function exportedZ(m: ModelState, id: string): readonly [number, number] {
  const scene = extractExportScene(m, { kind: "elements", ids: [asElementId(id)] }, { centerAtOrigin: false });
  if (!scene.boundsMm) throw new Error(`${id} exported nothing`);
  return [scene.boundsMm.min[2], scene.boundsMm.max[2]];
}

function drawn(): Log {
  const m = twoLevels("ceiling-thickness");
  m.ok({
    type: "create_ceiling",
    ceilings: [
      { ceilingId: "tile", levelId: "L2", outline: ROOM, heightMm: 2700, thicknessMm: 52 },
      { ceilingId: "old", levelId: "L1", outline: ROOM, heightMm: 2400 },
    ],
  });
  return m;
}

describe("a ceiling's own thickness", () => {
  it("is stored up from the underside, and the underside a room reads stays where it is", () => {
    const m = drawn();
    expect(ceilingOf(m, "tile")).toMatchObject({ heightMm: 2700, thicknessMm: 52 });
    expect(ceilingHeightAt(m.head.elements, asElementId("L2"), { x: 2000, y: 1500 })?.heightMm).toBe(2700);
  });

  it("a ceiling with none is drawn 20 mm thick, as before, and stores nothing new", () => {
    const old = ceilingOf(drawn(), "old");
    expect("thicknessMm" in old).toBe(false);
    expect(ceilingThicknessMm(old)).toBe(20);
  });

  it("reads a broken stored value as none", () => {
    for (const bad of [0, -5, Number.NaN, Infinity, 2500, "52" as unknown as number]) {
      const c = { thicknessMm: bad };
      expect(storedCeilingThicknessMm(c)).toBeNull();
      expect(ceilingThicknessMm(c)).toBe(20);
    }
  });

  it("is exported (and clash-checked) that thick, from the underside up, on its own level", () => {
    const m = drawn();
    expect(exportedZ(m.head, "tile")).toEqual([4000 + 2700, 4000 + 2752]);
    expect(exportedZ(m.head, "old")).toEqual([2400, 2420]);
  });

  it("is said in the summary", () => {
    const m = twoLevels("summary");
    const [line] = summaryOf(m.head, { type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "L1", outline: ROOM, heightMm: 2700, thicknessMm: 52 }] }, undefined);
    expect(line).toMatch(/thick/);
  });

  it("refuses a thickness of 0, less, over 2 m, or one that rounds to 0", () => {
    const m = twoLevels("refused");
    const make = (thicknessMm: number) => ({ type: "create_ceiling" as const, ceilings: [{ ceilingId: "c", levelId: "L1", outline: ROOM, heightMm: 2700, thicknessMm }] });
    for (const t of [0, -10, 2001]) m.refused(make(t));
    expect(m.refused(make(0.04))).toMatch(/rounds to 0/);
    m.ok(make(0.06));
    expect(ceilingOf(m, "c").thicknessMm).toBe(0.1);
  });

  it("edit_ceiling sets it, keeps it, and null takes it away; the underside stays put each time", () => {
    const m = drawn();
    m.ok({ type: "edit_ceiling", ceilingId: "old", thicknessMm: 32 });
    expect(ceilingOf(m, "old")).toMatchObject({ heightMm: 2400, thicknessMm: 32 });
    m.ok({ type: "edit_ceiling", ceilingId: "old", heightMm: 2500 });
    expect(ceilingOf(m, "old")).toMatchObject({ heightMm: 2500, thicknessMm: 32 });
    m.ok({ type: "edit_ceiling", ceilingId: "old", thicknessMm: null });
    expect("thicknessMm" in ceilingOf(m, "old")).toBe(false);
    expect(exportedZ(m.head, "old")).toEqual([2500, 2520]);
  });

  it("takes a named type's thickness when none is sent, and keeps its own over the type's", () => {
    const m = twoLevels("typed");
    m.ok({ type: "create_element_type", typeId: "gwb2", name: "Two layers of board", forKinds: ["ceiling"], size: { thicknessMm: 32 } });
    m.ok({ type: "create_element_type", typeId: "act", name: "Acoustic tile", forKinds: ["ceiling"] });
    m.ok({
      type: "create_ceiling",
      ceilings: [
        { ceilingId: "a", levelId: "L1", outline: ROOM, heightMm: 2700, typeId: "gwb2" },
        { ceilingId: "b", levelId: "L1", outline: ROOM, heightMm: 2700, typeId: "gwb2", thicknessMm: 16 },
        { ceilingId: "c", levelId: "L1", outline: ROOM, heightMm: 2700, typeId: "act" },
      ],
    });
    expect(ceilingOf(m, "a").thicknessMm).toBe(32);
    expect(ceilingOf(m, "b").thicknessMm).toBe(16);
    expect("thicknessMm" in ceilingOf(m, "c")).toBe(false);
    // Retyped to a type with a thickness: it takes it. To one without: it keeps its own.
    m.ok({ type: "edit_ceiling", ceilingId: "c", typeId: "gwb2" });
    expect(ceilingOf(m, "c").thicknessMm).toBe(32);
    m.ok({ type: "edit_ceiling", ceilingId: "c", typeId: "act" });
    expect(ceilingOf(m, "c").thicknessMm).toBe(32);
  });

  it("travels with a copy to another level", () => {
    const m = drawn();
    m.ok({ type: "copy_to_levels", ids: ["tile"], targets: [{ levelId: "L1", idMap: { tile: "tile-l1" } }] });
    expect(ceilingOf(m, "tile-l1")).toMatchObject({ levelId: "L1", heightMm: 2700, thicknessMm: 52 });
  });
});
