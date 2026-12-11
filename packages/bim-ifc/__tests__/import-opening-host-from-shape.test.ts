/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { hostVoidsOf, landImport, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { importIfc, readIfcSource } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * A door or window the file doesn't link to a wall (no IfcRelFillsElement → IfcOpeningElement → IfcRelVoidsElement
 * chain) is put in the one wall it sits inside: on its level, within the wall's body, and lined up with the wall.
 * Before this every such door and window stayed on the linked model as "the file doesn't say which wall it is in".
 * The model cuts the hole in the wall itself, so no opening element is needed. When no wall or more than one wall
 * holds it, it stays linked with the reason. Synthetic STEP only.
 */

beforeAll(() => installFirstPartyAddOns());

const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

/** A straight wall from `start` at `angleDeg` from +x, its footprint centred on its axis. */
function wall(f: IfcText, storey: string, name: string, start: readonly [number, number], length: number, thickness: number, height: number, angleDeg = 0, z = 0): number {
  const a = (angleDeg * Math.PI) / 180;
  const shape = f.body([f.extrude(f.rect(length, thickness, [length / 2, 0]), height)]);
  return f.product(storey, "IFCWALL", name, [start[0], start[1], z], shape, ".STANDARD.", { axis: [Math.cos(a), Math.sin(a), 0] });
}

/**
 * A door or window with no link to any wall: a `width` × `depth` body `height` tall whose local x runs at
 * `angleDeg` from +x, centred on `at` (plan) and starting `z` above its storey.
 */
function loose(f: IfcText, storey: string, kind: "door" | "window", mark: string, at: readonly [number, number], z: number, width: number, height: number, angleDeg = 0, depth = 60): number {
  const a = (angleDeg * Math.PI) / 180;
  const shape = f.body([f.extrude(f.rect(width, depth), height)]);
  return f.product(storey, kind === "door" ? "IFCDOOR" : "IFCWINDOW", mark, [at[0], at[1], z], shape, `${num(height)},${num(width)}`, { tag: mark, axis: [Math.cos(a), Math.sin(a), 0] });
}

function plan(text: string, model: ModelState = hostModel()) {
  const opts = { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Hosts", disciplines: ["architecture"] };
  const planned = importIfc(text, opts);
  const nameOf = new Map(readIfcSource(text, opts).products.map((p) => [p.sourceId, p.name ?? ""]));
  const byName = new Map<string, BimElement>();
  for (const [sourceId, id] of planned.converted) {
    const r = planned.records.find((x) => x.id === id);
    if (r) byName.set(nameOf.get(sourceId) ?? "", r);
  }
  const landed = landImport(model, planned.records);
  expect(landed.dropped).toEqual([]);
  const linked = planned.report.classes.flatMap((c) => c.linked.map((l) => ({ label: c.label, ...l })));
  return { planned, byName, landed: landed.model, notes: planned.report.notes, linked };
}

function get(byName: ReadonlyMap<string, BimElement>, name: string): BimElement {
  const r = byName.get(name);
  if (!r) throw new Error(`${name} didn't convert`);
  return r;
}

const INFERRED = /^2 doors or windows: the file doesn't say which wall each is in, so it was put in the one wall it sits inside; check them$/;

describe("a door or window the file doesn't link to a wall", () => {
  it("goes in the one wall it sits inside, straight or turned, and the model cuts its hole there", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wall(f, "Level 1", "Straight", [0, 0], 6000, 200, 3000);
    wall(f, "Level 1", "Turned", [0, 4000], 5000, 300, 3000, 30);
    loose(f, "Level 1", "door", "D1", [1500, 0], 0, 900, 2100);
    // 2500 along the turned wall, 40 mm off its axis (inside its 300 mm body).
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    loose(f, "Level 1", "window", "W1", [2500 * c - 40 * s, 4000 + 2500 * s + 40 * c], 900, 1200, 1200, 30);
    const { byName, landed, notes, linked } = plan(f.text());
    const straight = get(byName, "Straight");
    const turned = get(byName, "Turned");
    const door = get(byName, "D1");
    const window = get(byName, "W1");
    expect(door).toMatchObject({ kind: "opening", openingType: "door", hostId: straight.id, offset: 1500, width: 900, height: 2100 });
    expect(window).toMatchObject({ kind: "opening", openingType: "window", hostId: turned.id, offset: 2500, width: 1200, height: 1200 });
    // The hole is the model's own, from the hosted door and window: the file has no opening element to read.
    expect(hostVoidsOf(landed.elements, straight.id).map((v) => v.elementId)).toEqual([door.id]);
    expect(hostVoidsOf(landed.elements, turned.id).map((v) => v.elementId)).toEqual([window.id]);
    expect(notes).toEqual([expect.stringMatching(INFERRED)]);
    expect(linked).toEqual([]);
  });

  it("stays linked when it is inside no wall: standing free, turned across the wall, or on another level", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 3000);
    wall(f, "Level 1", "Wall", [0, 0], 6000, 200, 3000);
    loose(f, "Level 1", "door", "Free", [3000, 2000], 0, 900, 2100);
    loose(f, "Level 1", "door", "Across", [1500, 0], 0, 900, 2100, 90);
    loose(f, "Level 2", "window", "Upstairs", [4500, 0], 900, 1200, 1200);
    const { byName, linked } = plan(f.text(), hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3000 }]));
    expect(byName.has("Free") || byName.has("Across") || byName.has("Upstairs")).toBe(false);
    const reason = "the file doesn't say which wall it is in, and it isn't inside a wall on its level, lined up with it";
    expect(linked).toEqual([{ label: "Doors", reason, count: 2 }, { label: "Windows", reason, count: 1 }]);
  });

  it("stays linked when more than one wall holds it, so which one isn't clear", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wall(f, "Level 1", "Block", [0, 0], 6000, 300, 3000);
    wall(f, "Level 1", "Lining", [0, 50], 6000, 100, 3000);
    loose(f, "Level 1", "door", "D", [2000, 50], 0, 900, 2100);
    const { byName, linked } = plan(f.text());
    expect(byName.has("D")).toBe(false);
    expect(linked).toEqual([{ label: expect.any(String), reason: "the file doesn't say which wall it is in, and it is inside 2 walls, so which one isn't clear", count: 1 }]);
  });

  it("isn't put in a wall it would take the whole length of (a window frame drawn as a wall)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wall(f, "Level 1", "Frame", [0, 0], 1200, 120, 1200, 0, 900);
    loose(f, "Level 1", "window", "Sub-frame", [600, 0], 900, 1200, 1200);
    const { byName, linked } = plan(f.text());
    expect(byName.has("Frame")).toBe(true);
    expect(byName.has("Sub-frame")).toBe(false);
    expect(linked).toEqual([{ label: "Windows", reason: "the file doesn't say which wall it is in, and it isn't inside a wall on its level, lined up with it", count: 1 }]);
  });

  it("names the wall's own reason when the one wall it sits inside stays on the linked model", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // An L-shaped wall: not one straight piece, so it stays linked.
    const shape = f.body([f.extrude(f.polygon([[0, -100], [6000, -100], [6000, 3000], [5800, 3000], [5800, 100], [0, 100]]), 3000)]);
    f.product("Level 1", "IFCWALL", "Corner", [0, 0, 0], shape, ".STANDARD.");
    loose(f, "Level 1", "door", "D", [2000, 0], 0, 900, 2100);
    const { byName, linked } = plan(f.text());
    expect(byName.has("D")).toBe(false);
    expect(linked).toContainEqual({ label: expect.any(String), reason: "the wall it is in stays on the linked model", count: 1 });
  });

  it("a door the file does link keeps the file's wall, even when it also sits inside another", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const w = f.wall("Level 1", "Linked", [0, 0], 6000, 200, 3000);
    f.door("Level 1", w, [0, 0], 1500, 900, 2100, "D-L");
    loose(f, "Level 1", "window", "W", [4000, 0], 900, 1200, 1200);
    const { byName, notes } = plan(f.text());
    expect(get(byName, "Door")).toMatchObject({ hostId: get(byName, "Linked").id, offset: 1500 });
    expect(get(byName, "W")).toMatchObject({ hostId: get(byName, "Linked").id, offset: 4000 });
    expect(notes).toEqual([expect.stringMatching(/^1 door or window: the file doesn't say which wall it is in, so it was put in the one wall it sits inside; check it$/)]);
  });

  it("finds each door's own wall among 60 parallel walls a metre apart", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    for (let i = 0; i < 60; i++) {
      wall(f, "Level 1", `W${i}`, [0, i * 1000], 6000, 200, 3000);
      loose(f, "Level 1", "door", `D${i}`, [1000 + (i % 4) * 1000, i * 1000], 0, 900, 2100);
    }
    const { byName, linked } = plan(f.text());
    expect(linked).toEqual([]);
    for (let i = 0; i < 60; i++) expect(get(byName, `D${i}`)).toMatchObject({ hostId: get(byName, `W${i}`).id, offset: 1000 + (i % 4) * 1000 });
  });

  it("does not resolve an ambiguous opening differently across a plan-grid boundary", () => {
    const makeCase = (dy: number) => {
      const f = IfcText.start();
      f.storey("Level 1", 0);
      // The door centre is 11 mm beyond A's face (inside the 25 mm fit tolerance),
      // and is inside B. Only the +0 copy crosses the search cell boundary at y=2000.
      wall(f, "Level 1", "A", [0, 1899 + dy], 6000, 200, 3000);
      wall(f, "Level 1", "B", [0, 2050 + dy], 6000, 200, 3000);
      loose(f, "Level 1", "door", "Door", [1500, 2010 + dy], 0, 900, 2100);
      return plan(f.text());
    };
    const sameCell = makeCase(-20);
    const crossesCell = makeCase(0);
    expect(sameCell.linked).toEqual([{ label: "Doors", reason: expect.stringContaining("inside 2 walls"), count: 1 }]);
    expect(sameCell.byName.has("Door")).toBe(false);
    expect(crossesCell.linked).toEqual(sameCell.linked);
    expect(crossesCell.byName.has("Door")).toBe(false);
  });
});
