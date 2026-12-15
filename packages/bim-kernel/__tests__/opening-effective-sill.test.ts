/** @jest-environment node */
import { OPENING_SILL_KEY, hostVoidsOf } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

const HEIGHT = 2700;

function wall() {
  const m = twoLevels("opening-effective-sill");
  m.ok({
    type: "create_element", elementId: "w", kind: "wall", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    size: { thicknessMm: 200, heightMm: HEIGHT },
  });
  return m;
}

function openingType(m: Log, id: string, sillMm: number | undefined, heightMm?: number) {
  m.ok({
    type: "create_element_type", typeId: id, forKinds: ["opening"], name: id,
    ...(sillMm === undefined ? {} : { values: { [OPENING_SILL_KEY]: sillMm } }),
    ...(heightMm === undefined ? {} : { size: { heightMm } }),
  });
}

function create(heightMm: number, typeId?: string, sill?: number | string, openingType = "window") {
  return {
    type: "create_hosted", elementId: "op", kind: "opening", openingType, hostId: "w",
    s: 3000, side: 1, mark: "W1", size: { widthMm: 900, heightMm },
    ...(typeId === undefined ? {} : { typeId }),
    ...(sill === undefined ? {} : { values: { [OPENING_SILL_KEY]: sill } }),
  };
}

function edit(sill: number | string | null) {
  return { type: "set_element_values", elementIds: ["op"], values: { [OPENING_SILL_KEY]: sill } };
}

function retype(typeId: string | null) {
  return { type: "set_element_type", elementIds: ["op"], typeId };
}

function expectOverHead(m: Log, command: Parameters<Log["refused"]>[0]) {
  const before = m.head;
  expect(m.refused(command)).toMatch(/puts its head at .*above the top of .*Lower the sill or make the window(?: W1)? shorter/);
  expect(m.head).toBe(before);
}

function voidRange(m: Log) {
  const ys = hostVoidsOf(m.head.elements, "w").find((v) => v.elementId === "op")?.profile.map((p) => p.y);
  if (!ys) throw new Error("Opening did not cut the host");
  return [Math.min(...ys), Math.max(...ys)];
}

describe("opening mutations fit the same effective sill as the host void", () => {
  for (const [source, typedSill, sill] of [["default", undefined, 900], ["inherited", 1100, 1100]] as const) {
    it(`create refuses a head over the wall using the ${source} sill and accepts a fitting head`, () => {
      const m = wall();
      openingType(m, "window-type", typedSill);
      expectOverHead(m, create(HEIGHT - sill + 25, "window-type"));
      m.ok(create(HEIGHT - sill, "window-type"));
      expect(voidRange(m)).toEqual([sill, HEIGHT]);
    });

    it(`clearing an explicit sill refuses an over-wall ${source} sill and keeps the old void`, () => {
      const m = wall();
      openingType(m, "window-type", typedSill);
      const height = HEIGHT - sill + 25;
      m.ok(create(height, "window-type", 400));
      expectOverHead(m, edit(null));
      expect(voidRange(m)).toEqual([400, 400 + height]);
    });

    it(`resizing refuses an over-wall ${source} sill and adopts the next type when it exactly fits`, () => {
      const m = wall();
      m.ok(create(1100));
      openingType(m, "too-tall", typedSill, HEIGHT - sill + 25);
      openingType(m, "fits", typedSill, HEIGHT - sill);
      expectOverHead(m, retype("too-tall"));
      expect(voidRange(m)).toEqual([900, 2000]);
      m.ok(retype("fits"));
      expect(voidRange(m)).toEqual([sill, HEIGHT]);
    });
  }

  it("refuses a higher sill on a new type even when neither dimension changes", () => {
    const m = wall();
    m.ok(create(1700));
    openingType(m, "high", 1100);
    expectOverHead(m, retype("high"));
    expect(voidRange(m)).toEqual([900, 2600]);
    m.ok(edit(400));
    m.ok(retype("high"));
    expect(voidRange(m)).toEqual([400, 2100]);
  });

  it("refuses to clear a type when the default sill no longer fits", () => {
    const m = wall();
    openingType(m, "low", 400);
    m.ok(create(1900, "low"));
    expectOverHead(m, retype(null));
    expect(voidRange(m)).toEqual([400, 2300]);
  });

  it("checks a type-only edit against inheriting windows but ignores overridden sills", () => {
    const m = wall();
    openingType(m, "low", 400);
    m.ok(create(1900, "low"));
    const changeType = { ...edit(900), elementIds: ["low"] };
    expectOverHead(m, changeType);
    expect(voidRange(m)).toEqual([400, 2300]);
    m.ok(edit(500));
    m.ok(changeType);
    expect(voidRange(m)).toEqual([500, 2400]);
  });

  const bulkClearOrders = [["op", "window-type"], ["window-type", "op"]];
  it.each(bulkClearOrders)("clears %s and %s using the final default sill", (first, second) => {
    const m = wall();
    openingType(m, "window-type", 1100);
    m.ok(create(1700, "window-type", 400));
    m.ok({ ...edit(null), elementIds: [first, second] });
    expect(m.head.elements.op).not.toHaveProperty("values");
    expect(m.head.elements["window-type"]).not.toHaveProperty("values");
    expect(voidRange(m)).toEqual([900, 2600]);
  });

  it.each(bulkClearOrders)("refuses to clear %s and %s if the final default fails wall fit", (first, second) => {
    const noType = wall();
    noType.ok(create(1900, undefined, 400));
    const defaultRefusal = noType.refused(edit(null));
    expect(defaultRefusal).toMatch(/above the top of/);
    const m = wall();
    openingType(m, "window-type", 1100);
    m.ok(create(1900, "window-type", 400));
    const before = m.head;
    expect(m.refused({ ...edit(null), elementIds: [first, second] })).toBe(defaultRefusal);
    expect(m.head).toBe(before);
    expect(m.head.elements.op).toMatchObject({ values: { [OPENING_SILL_KEY]: 400 } });
    expect(m.head.elements["window-type"]).toMatchObject({ values: { [OPENING_SILL_KEY]: 1100 } });
    expect(voidRange(m)).toEqual([400, 2300]);
  });

  it("clearing a fitting explicit sill reveals its type value, instead of storing a second override", () => {
    const m = wall();
    openingType(m, "window-type", 1100);
    m.ok(create(1200, "window-type", 400));
    expect(voidRange(m)).toEqual([400, 1600]);
    m.ok(edit(null));
    expect(voidRange(m)).toEqual([1100, 2300]);
    expect(m.head.elements.op?.kind === "opening" && m.head.elements.op.values?.[OPENING_SILL_KEY]).toBeUndefined();
  });

  it("keeps explicit bad-sill messages and the zero door default", () => {
    const m = wall();
    expect(m.refused(create(1200, undefined, "400"))).toBe("The window's sill height is a length in mm");
    expect(m.refused(create(1200, undefined, -10))).toMatch(/can't be below the bottom of wall w; give 0 or more/);
    m.ok(create(HEIGHT, undefined, undefined, "door"));
    expect(voidRange(m)).toEqual([0, HEIGHT]);
    expect(m.refused(edit("400"))).toBe("The door W1's sill height is a length in mm");
    expect(m.refused(edit(-10))).toMatch(/can't be below the bottom of Wall w; give 0 or more/);
  });
});
