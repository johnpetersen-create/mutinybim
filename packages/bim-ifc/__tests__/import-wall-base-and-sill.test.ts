/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { OPENING_SILL_KEY, hostVoidsOf, landImport, wallBaseAtMm, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * Heights on import: a wall whose bottom isn't on its level keeps that as its base offset, and a door or window
 * keeps its height in the wall as its sill, measured from the base of the wall it is in. Before this the wall rule
 * wrote no base offset and the opening rule no sill, so a raised wall landed on its level and every window at the
 * default sill, from another tool's file and from MutinyBIM's own export alike. Synthetic STEP only.
 */

beforeAll(() => installFirstPartyAddOns());

const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

/** A straight wall along +x from `start`, its bottom `z` above its storey. */
function wallAt(f: IfcText, storey: string, name: string, start: readonly [number, number], length: number, thickness: number, height: number, z = 0): number {
  const shape = f.body([f.extrude(f.rect(length, thickness, [length / 2, 0]), height)]);
  return f.product(storey, "IFCWALL", name, [start[0], start[1], z], shape, ".STANDARD.");
}

/** A door or window `width` × `height` whose body and hole start `z` above `storey`, centred at `x` on a wall along +x at y = `y`. */
function filler(f: IfcText, storey: string, wall: number, kind: "door" | "window", mark: string, x: number, z: number, width: number, height: number, y = 0): number {
  const at = [x, y, z] as const;
  const pos = f.place(f.storeyPlacements.get(storey) ?? null, f.axis3(at));
  const hole = f.body([f.extrude(f.rect(width, 400), height)]);
  const voidElement = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Opening',$,$,#${pos},#${hole},$,.OPENING.`);
  f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${voidElement}`);
  const shape = f.body([f.extrude(f.rect(width, 50), height)]);
  const source = f.product(storey, kind === "door" ? "IFCDOOR" : "IFCWINDOW", mark, at, shape, `${num(height)},${num(width)}`, { tag: mark });
  f.add("IFCRELFILLSELEMENT", `${f.guid()},$,$,$,#${voidElement},#${source}`);
  return source;
}

function plan(text: string, model: ModelState = hostModel()) {
  const opts = { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Heights", disciplines: ["architecture"] };
  const planned = importIfc(text, opts);
  const nameOf = new Map(readIfcSource(text, opts).products.map((p) => [p.sourceId, p.name ?? ""]));
  const byName = new Map<string, BimElement>();
  for (const [sourceId, id] of planned.converted) {
    const r = planned.records.find((x) => x.id === id);
    if (r) byName.set(nameOf.get(sourceId) ?? "", r);
  }
  const landed = landImport(model, planned.records);
  expect(landed.dropped).toEqual([]);
  return { planned, byName, landed: landed.model, notes: planned.report.notes };
}

function get(byName: ReadonlyMap<string, BimElement>, name: string): BimElement {
  const r = byName.get(name);
  if (!r) throw new Error(`${name} didn't convert`);
  return r;
}

/** Where the model draws an opening's hole: bottom and top above the project zero, mm. */
function drawnHole(model: ModelState, opening: BimElement): { bottom: number; top: number } {
  if (opening.kind !== "opening") throw new Error("not an opening");
  const host = model.elements[opening.hostId];
  if (!host || host.kind !== "wall") throw new Error("no host wall");
  const v = hostVoidsOf(model.elements, host.id).find((x) => x.elementId === opening.id);
  if (!v) throw new Error("no hole");
  const levelId = host.placement && "levelId" in host.placement ? host.placement.levelId : Object.values(model.elements).find((l) => l.kind === "level" && l.name === host.partition?.level)?.id;
  const level = levelId ? model.elements[levelId] : undefined;
  if (!level || level.kind !== "level") throw new Error("no host level");
  const base = level.elevationMm + wallBaseAtMm(host, opening.offset);
  const ys = v.profile.map((q) => q.y);
  return { bottom: Math.round((base + Math.min(...ys)) * 10) / 10, top: Math.round((base + Math.max(...ys)) * 10) / 10 };
}

describe("a wall's base on import", () => {
  it("a raised wall and a lowered wall keep their bottoms as base offsets; one on its level gets no placement", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallAt(f, "Level 1", "Raised", [0, 0], 6000, 200, 2400, 600);
    wallAt(f, "Level 1", "Lowered", [0, 3000], 6000, 200, 3300, -300);
    wallAt(f, "Level 1", "On level", [0, 6000], 6000, 200, 3000);
    const { byName, notes } = plan(f.text());
    expect(get(byName, "Raised")).toMatchObject({ kind: "wall", height: 2400, placement: { kind: "line", levelId: "L1", startOffsetMm: 600, endOffsetMm: 600, lateral: "center", vertical: "bottom", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    expect(get(byName, "Lowered")).toMatchObject({ kind: "wall", height: 3300, placement: { kind: "line", startOffsetMm: -300, endOffsetMm: -300 } });
    expect(get(byName, "On level")).not.toHaveProperty("placement");
    expect(notes).toEqual([]);
  });

  it("a storey matched by name at another height than the model's level keeps the file's heights, and the report says so once", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 3150);
    wallAt(f, "Level 2", "Upper A", [0, 0], 6000, 200, 3000);
    wallAt(f, "Level 2", "Upper B", [0, 3000], 6000, 200, 3000);
    wallAt(f, "Level 1", "Lower", [0, 6000], 6000, 200, 3000);
    const model = hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3000 }]);
    const { byName, notes } = plan(f.text(), model);
    expect(get(byName, "Upper A")).toMatchObject({ kind: "wall", placement: { kind: "line", levelId: "L2", startOffsetMm: 150, endOffsetMm: 150 } });
    expect(get(byName, "Lower")).not.toHaveProperty("placement");
    expect(notes).toEqual([`Level "Level 2" is at 9'-10 1/8" here but 10'-4" in the file, so everything on it came in 0'-5 7/8" above the level, where the file has it; check the level's height`]);
  });

  it("a storey height that rounds (3054.35 mm) puts no 0.1 mm offset on its walls and no 0.1 mm sill on its doors", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 3054.35);
    const w = wallAt(f, "Level 2", "Upstairs", [0, 0], 6000, 200, 3000);
    filler(f, "Level 2", w, "door", "D-2", 1500, 0, 900, 2100);
    filler(f, "Level 2", w, "window", "W-2", 4000, 900, 1200, 1200);
    const { byName, landed, notes } = plan(f.text());
    const wall = get(byName, "Upstairs");
    expect(wall).not.toHaveProperty("placement");
    const door = get(byName, "D-2");
    expect(door.kind === "opening" && door.values?.[OPENING_SILL_KEY]).toBeFalsy();
    // The window is at the default sill give or take the level's rounding: drawn within 0.1 mm of the file.
    expect(Math.abs(drawnHole(landed, get(byName, "W-2")).bottom - (3054.35 + 900))).toBeLessThanOrEqual(0.1);
    expect(drawnHole(landed, door).bottom).toBe(3054.4);
    expect(notes).toEqual([]);
  });
});

describe("a door's or window's sill on import", () => {
  it("windows keep the file's sills (100, 925.5, 1751) and a door stays on its wall's base, all drawn where the file has them", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const w = wallAt(f, "Level 1", "Wall", [0, 0], 12_000, 200, 3000);
    filler(f, "Level 1", w, "window", "W-100", 1500, 100, 800, 760);
    filler(f, "Level 1", w, "window", "W-925", 3500, 925.5, 800, 760);
    filler(f, "Level 1", w, "window", "W-1751", 5500, 1751, 800, 760);
    filler(f, "Level 1", w, "window", "W-900", 7500, 900, 800, 1200);
    filler(f, "Level 1", w, "door", "D", 10_000, 0, 900, 2100);
    const { byName, landed, notes } = plan(f.text());
    const sill = (name: string) => {
      const r = get(byName, name);
      return r.kind === "opening" ? r.values?.[OPENING_SILL_KEY] : undefined;
    };
    expect(sill("W-100")).toBe(100);
    expect(sill("W-925")).toBe(925.5);
    expect(sill("W-1751")).toBe(1751);
    // At the default already: the record is the one written before, with no sill.
    expect(sill("W-900")).toBeUndefined();
    expect(sill("D")).toBeUndefined();
    expect(drawnHole(landed, get(byName, "W-100"))).toEqual({ bottom: 100, top: 860 });
    expect(drawnHole(landed, get(byName, "W-925"))).toEqual({ bottom: 925.5, top: 1685.5 });
    expect(drawnHole(landed, get(byName, "W-1751"))).toEqual({ bottom: 1751, top: 2511 });
    expect(drawnHole(landed, get(byName, "D"))).toEqual({ bottom: 0, top: 2100 });
    expect(notes).toEqual([]);
  });

  it("the sill is measured from a raised wall's base, so the door and window in it stay where the file has them", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const w = wallAt(f, "Level 1", "Kerb wall", [0, 0], 6000, 200, 3000, 300);
    filler(f, "Level 1", w, "door", "D", 1500, 300, 900, 2100);
    filler(f, "Level 1", w, "window", "W", 4000, 1200, 1200, 1200);
    const { byName, landed } = plan(f.text());
    const door = get(byName, "D");
    expect(door.kind === "opening" && door.values?.[OPENING_SILL_KEY]).toBeFalsy();
    expect(drawnHole(landed, door)).toEqual({ bottom: 300, top: 2400 });
    expect(drawnHole(landed, get(byName, "W"))).toEqual({ bottom: 1200, top: 2400 });
  });

  it("a door whose body starts 20 mm below its wall's base converts, sits on the base, and the report says so", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const w = wallAt(f, "Level 1", "Wall", [0, 0], 6000, 200, 3000);
    filler(f, "Level 1", w, "door", "D-T", 1500, -20, 900, 2120);
    filler(f, "Level 1", w, "window", "W-L", 4000, -20, 900, 1000);
    const { byName, landed, notes } = plan(f.text());
    const door = get(byName, "D-T");
    expect(door.kind === "opening" && door.values?.[OPENING_SILL_KEY]).toBeFalsy();
    expect(drawnHole(landed, door).bottom).toBe(0);
    const window = get(byName, "W-L");
    expect(window.kind === "opening" && window.values?.[OPENING_SILL_KEY]).toBe(0);
    expect(drawnHole(landed, window).bottom).toBe(0);
    expect(notes).toEqual([
      expect.stringMatching(/^D-T: it starts .+ below the bottom of the wall it is in, so it was brought in standing on the wall's base$/),
      expect.stringMatching(/^W-L: it starts .+ below the bottom of the wall it is in, so it was brought in standing on the wall's base$/),
    ]);
  });

  it("a door on another storey than its wall measures its sill from that wall's base, and stays on its own storey's level", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 3100);
    // A wall of the lower storey that starts 2612 mm up and runs to 6000, with a door standing on the upper floor.
    const w = wallAt(f, "Level 1", "Tall partition", [0, 0], 6000, 120, 3388, 2612);
    filler(f, "Level 2", w, "door", "D-UP", 1500, 0, 900, 2032);
    const { byName, landed, notes } = plan(f.text());
    expect(get(byName, "Tall partition")).toMatchObject({ partition: { level: "Level 1" }, placement: { startOffsetMm: 2612 } });
    const door = get(byName, "D-UP");
    expect(door).toMatchObject({ kind: "opening", partition: { level: "Level 2" }, values: { [OPENING_SILL_KEY]: 488 } });
    expect(drawnHole(landed, door)).toEqual({ bottom: 3100, top: 5132 });
    expect(notes).toEqual([]);
  });

  it("that door comes back on the upper floor after MutinyBIM's own export: its storey's height isn't added twice", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.storey("Level 2", 3100);
    const w = wallAt(f, "Level 1", "Tall partition", [0, 0], 6000, 120, 3388, 2612);
    filler(f, "Level 2", w, "door", "D-UP", 1500, 0, 900, 2032);
    const levels = [{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3100 }];
    const { landed } = plan(f.text(), hostModel(levels));
    const { text } = exportIfc({ model: landed, project: { id: "heights", name: "Heights" }, timeStamp: "2026-12-08T00:00:00" });
    const again = plan(text, hostModel(levels));
    expect(drawnHole(again.landed, get(again.byName, "D-UP"))).toEqual({ bottom: 3100, top: 5132 });
  });

  it("MutinyBIM's own export of a raised wall and a window with a non-default sill comes back the same", () => {
    const m = new Log({ modelId: "heights", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: hostModel().settings });
    m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m.ok({ type: "create_element", elementId: "w-raised", levelId: "L1", kind: "wall", baseOffsetMm: 1000, size: { thicknessMm: 200, heightMm: 2400 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_element", elementId: "w-floor", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } } });
    m.ok({ type: "create_hosted", elementId: "win-hi", kind: "opening", openingType: "window", mark: "W1", hostId: "w-raised", s: 3000, side: 1, size: { widthMm: 1200, heightMm: 1000 }, values: { [OPENING_SILL_KEY]: 300 } });
    m.ok({ type: "create_hosted", elementId: "win-lo", kind: "opening", openingType: "window", mark: "W2", hostId: "w-floor", s: 3000, side: 1, size: { widthMm: 1200, heightMm: 1000 }, values: { [OPENING_SILL_KEY]: 1500 } });
    const { text } = exportIfc({ model: m.head, project: { id: "heights", name: "Heights" }, timeStamp: "2026-12-08T00:00:00" });
    const back = importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture"] });
    const landed = landImport(hostModel(), back.records);
    expect(landed.dropped).toEqual([]);
    const walls = back.records.filter((r) => r.kind === "wall");
    const raised = walls.find((r) => r.kind === "wall" && r.start.y === 0);
    expect(raised).toMatchObject({ height: 2400, placement: { startOffsetMm: 1000, endOffsetMm: 1000 } });
    const openings = new Map(back.records.flatMap((r) => (r.kind === "opening" ? [[r.mark, r] as const] : [])));
    expect(openings.get("W1")?.values?.[OPENING_SILL_KEY]).toBe(300);
    expect(openings.get("W2")?.values?.[OPENING_SILL_KEY]).toBe(1500);
    const w1 = openings.get("W1");
    if (!w1) throw new Error("W1 didn't come back");
    expect(drawnHole(landed.model, w1)).toEqual({ bottom: 1300, top: 2300 });
    expect(back.report.notes).toEqual([]);
  });
});
