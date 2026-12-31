// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { runInNewContext } from "node:vm";
import { copyPlainData, isPlainData } from "../src/plain-data";

const invalid = (): never => { throw new Error("invalid data"); };

it("accepts plain records and arrays across realms, including an own __proto__ key", () => {
  const input: unknown = runInNewContext('({ ["__proto__"]: 7, row: [null, true, 12, "x"] })');
  expect(isPlainData(input)).toBe(true);
  const out = copyPlainData(input, invalid);
  expect(out).toEqual(input);
  expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  expect(Object.hasOwn(out as object, "__proto__")).toBe(true);
  expect(isPlainData(Object.create(null))).toBe(true);
});

it("refuses hidden or dynamic claims and cycles without calling hooks", () => {
  let calls = 0;
  const access = () => { calls++; return ["floor"]; };
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const hidden = Object.defineProperty({}, "restsOn", { value: ["floor"] });
  const inherited = Object.create(hidden) as unknown;
  const trap = new Proxy({}, { ownKeys() { throw new Error("unreadable"); } });
  const named = Object.assign(["floor"], { extra: 1 });
  for (const input of [undefined, NaN, Infinity, new Date(), new Set(), cycle, Array(2), named, hidden, inherited, trap,
    { get restsOn() { return access(); } }, { toJSON: access }, { toJSON: null }, { [Symbol("hidden")]: 1 }]) {
    expect(isPlainData(input)).toBe(false);
    expect(() => copyPlainData(input, invalid)).toThrow("invalid data");
  }
  expect(calls).toBe(0);
});

it("charges both copies of a shared record and copies values before later mutation", () => {
  const row = { id: "abc" }, input = [row, row];
  const limits = { entries: 5, characters: 10, depth: 2 };
  expect(isPlainData(input, limits)).toBe(true);
  const out = copyPlainData(input, invalid, limits);
  row.id = "changed";
  expect(out).toEqual([{ id: "abc" }, { id: "abc" }]);
  expect(out[0]).not.toBe(out[1]);
  for (const less of [{ depth: 1 }, { entries: 4 }, { characters: 9 }]) {
    expect(isPlainData(out, { ...limits, ...less })).toBe(false);
    expect(() => copyPlainData(out, invalid, { ...limits, ...less })).toThrow("invalid data");
  }
});

it("omits only the selected own undefined root field when explicitly requested", () => {
  const input = Object.freeze({ name: "cart", optional: undefined });
  expect(() => copyPlainData(input, invalid)).toThrow("invalid data");
  const copy = copyPlainData(input, invalid, undefined, "optional");
  expect(copy).toEqual({ name: "cart" });
  expect(Object.hasOwn(copy, "optional")).toBe(false);
  expect(Object.hasOwn(input, "optional")).toBe(true);
  const read = jest.fn(() => undefined);
  for (const item of [
    { optional: undefined, another: undefined },
    { optional: { optional: undefined } },
    { optional: [undefined] },
    Object.defineProperty({ optional: undefined }, "optional", { enumerable: false }),
    { get optional() { return read(); } },
  ]) expect(() => copyPlainData(item, invalid, undefined, "optional")).toThrow("invalid data");
  expect(read).not.toHaveBeenCalled();
});

it("omits declared fields only at the selected path and on the copied variant", () => {
  const policy = { optional: ["rows"], fields: { rows: { items: { optional: ["width"], when: ["kind", "line"] } } } } as const;
  const row = { width: undefined, kind: "line" };
  expect(copyPlainData({ rows: [row] }, invalid, undefined, policy)).toEqual({ rows: [{ kind: "line" }] });
  expect(copyPlainData({ rows: undefined }, invalid, undefined, policy)).toEqual({});
  const getter = jest.fn(() => "line");
  for (const rows of [[undefined], [{ ...row, kind: "point" }], [{ inner: row }], [{ ...row, get kind() { return getter(); } }]]) {
    expect(() => copyPlainData({ rows }, invalid, undefined, policy)).toThrow("invalid data");
  }
  expect(getter).not.toHaveBeenCalled();
  expect(isPlainData({ rows: [row] })).toBe(false);
});
