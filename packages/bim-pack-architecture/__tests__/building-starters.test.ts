/**
 * @jest-environment node
 *
 * The starter trace (#2264): each stamp compared with the element as it is now,
 * at the exact boundary, with stamps it can't read reported rather than dropped.
 */
import type { BimElement } from "@permitzip/bim-kernel";
import {
  encodeStarterStamp, readStarterStamp, readStarterTrace, STARTER_SAME_WITHIN_MM, STARTER_TRACE_KEY, starterRuleProblems, starterValueBasis, type StarterStamp,
} from "../src";

const stamp = (fields: StarterStamp["fields"], starter = "warehouse_bay"): string => encodeStarterStamp({ v: 1, starter, fields });
const wall = (id: string, heightMm: number, values: Record<string, unknown> = {}): BimElement =>
  ({ id, kind: "wall", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 200, height: heightMm, values }) as unknown as BimElement;
const tall = (id: string, nowMm: number) => wall(id, nowMm, { [STARTER_TRACE_KEY]: stamp([{ field: "height", key: "bay.clear_height", from: "rule", source: "firm", value: 3000 }]) });

describe("readStarterTrace", () => {
  it("keeps a firm rule named given distinct from a person and reads additional stamp metadata", () => {
    const stored = { v: 1, starter: "sample", extra: true, fields: [{ field: "height", key: "given", from: "rule", source: "firm", value: 3000, newer: 7 }] };
    const a = wall("a", 3000, { [STARTER_TRACE_KEY]: JSON.stringify(stored) });
    expect(readStarterStamp(a)).toMatchObject(stored);
    expect(readStarterTrace({ a }).rows).toEqual([expect.objectContaining({ key: "given", from: "rule", source: "firm", asWritten: 1 })]);
  });

  it("counts a height within 0.5 mm of the value written as written, and 0.6 mm off as changed", () => {
    expect(STARTER_SAME_WITHIN_MM).toBe(0.5);
    const read = readStarterTrace({ a: tall("a", 3000), b: tall("b", 3000.5), c: tall("c", 2999.5), d: tall("d", 3000.6), e: tall("e", 2999.4) });
    expect(Object.fromEntries(read.entries.map((e) => [e.elementId, e.status]))).toEqual({ a: "as_written", b: "as_written", c: "as_written", d: "changed", e: "changed" });
    expect(read.rows).toEqual([expect.objectContaining({ key: "bay.clear_height", source: "firm", set: 5, asWritten: 3, changed: 2, unreadable: 0, fields: ["wall.height"] })]);
    expect(read.totals).toEqual({ elements: 5, fields: 5, asWritten: 3, changed: 2, unreadable: 0 });
  });

  it("reports a field the element no longer has, and stamps it can't read, by element", () => {
    const later = JSON.stringify({ v: 2, starter: "warehouse_bay", fields: [] });
    const read = readStarterTrace({
      a: wall("a", 3000, { [STARTER_TRACE_KEY]: stamp([{ field: "use", key: "office.use", from: "rule", source: "code", cite: "Table 1", value: "office_space" }]) }),
      b: wall("b", 3000, { [STARTER_TRACE_KEY]: "{" }),
      c: wall("c", 3000, { [STARTER_TRACE_KEY]: later }),
      d: wall("d", 3000, { [STARTER_TRACE_KEY]: 7 }),
      e: wall("e", 3000, { [STARTER_TRACE_KEY]: JSON.stringify({ v: 1, starter: "warehouse_bay", fields: [{ field: "height", key: "bay.clear_height", from: "rule", value: 3000 }] }) }),
      f: wall("f", 3000),
    });
    expect(read.entries.map((e) => [e.elementId, e.status, e.now])).toEqual([["a", "unreadable", null]]);
    expect(read.problems).toEqual([
      { elementId: "b", problem: "its starter trace isn't valid JSON" },
      { elementId: "c", problem: "its starter trace is version 2, which this release doesn't read" },
      { elementId: "d", problem: "its starter trace isn't text" },
      { elementId: "e", problem: "its starter trace can't be read (bay.clear_height came from a rule with no source)" },
    ]);
    expect(read.totals.unreadable).toBe(1);
  });

  it("keeps one starter's stamps, and refuses an empty starter name rather than read it as all", () => {
    const els = { a: tall("a", 3000), b: wall("b", 3000, { [STARTER_TRACE_KEY]: stamp([{ field: "height", key: "h", from: "given", value: 3000 }], "classroom") }) };
    expect(readStarterTrace(els, { starter: "classroom" }).entries.map((e) => [e.elementId, e.from, e.source])).toEqual([["b", "given", "given"]]);
    expect(readStarterTrace(els).totals.elements).toBe(2);
    expect(() => readStarterTrace(els, { starter: "" })).toThrow(/isn't a starter name/);
  });
});

describe("stamps and rules", () => {
  it("won't store a stamp that wouldn't read back", () => {
    expect(() => stamp([{ field: "height", key: "h", from: "rule", value: 1 }])).toThrow(/no source/);
    expect(() => stamp([{ field: "use", key: "u", from: "rule", source: "code", value: "office_space" }])).toThrow(/no citation/);
    expect(() => stamp([{ field: "height", key: "h", from: "given", value: 1 }, { field: "height", key: "h", from: "given", value: 2 }])).toThrow(/traces height twice/);
    expect(() => stamp([{ field: "use", key: "u", from: "given", value: 3 }])).toThrow(/use takes words/);
    expect(readStarterStamp(tall("a", 1))).toMatchObject({ v: 1, starter: "warehouse_bay" });
    expect(readStarterStamp(wall("a", 1))).toBeNull();
  });

  it("names every problem in a rule table", () => {
    expect(starterRuleProblems([])).toEqual(["A starter needs at least one rule."]);
    expect(starterRuleProblems([{ id: "bay.width", value: 1, kind: "length" }])).toEqual([expect.stringMatching(/^bay\.width has no source/)]);
    expect(starterRuleProblems([{ id: "office.use", value: "office_space", kind: "text", source: "code" }])).toEqual([expect.stringMatching(/needs the citation/)]);
    expect(starterRuleProblems([{ id: "a", value: -1, kind: "length", source: "firm" }])).toEqual([expect.stringMatching(/more than zero/)]);
    expect(starterRuleProblems([{ id: "a", value: 1, kind: "length", source: "firm" }, { id: "a", value: 1, kind: "length", source: "firm" }])).toEqual(["a is in the table twice."]);
  });

  it("gives each value the basis it would carry", () => {
    expect(starterValueBasis({ from: "given", key: "bay.width" })).toEqual({ maturity: "selected", source: { kind: "person", ref: "bay.width" } });
    expect(starterValueBasis({ from: "rule", source: "code", cite: "Table 1", key: "office.use" })).toEqual({ maturity: "rule_of_thumb", source: { kind: "code", ref: "Table 1" } });
    expect(starterValueBasis({ from: "rule", source: "firm", key: "bay.width" }).maturity).toBe("rule_of_thumb");
    expect(starterValueBasis({ from: "rule", source: "rule_of_thumb", key: "dock.door_width" }).maturity).toBe("assumed");
  });
});
