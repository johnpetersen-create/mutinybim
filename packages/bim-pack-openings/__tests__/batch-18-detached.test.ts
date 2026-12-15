/** @jest-environment node */
// Batch 18 (#437 review, Medium): what a script gets back is its own. Editing any nested value a script call returns
// can't change a later call, for every entry point. Made-up doors only.
import type { ModelState } from "@permitzip/bim-kernel";
import { DOOR_SCHEDULE, openings } from "../src";
import { apply, emptyModel, level, openingsSet } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("b18-detached"), [level]);
const model: ModelState = apply(set, base, openings.showcaseCommands({ levelId: "L1", elements: base.elements }));
const STAIR = { doorType: "DT-HM-FR-60-SYS", frameType: "FT-HM-FR-60-SYS", hardwareSet: "HW-AC-STC46-98-9975-PANIC", securityType: "SEC-NONE", fire: "yes", fireRating: "60 min", egress: "yes" } as const;

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let pass = 0;
/**
 * Writes over every string and number it can reach, and adds a key to every object and an item to every array. Each
 * call writes values of its own, so a value an earlier call already scribbled still changes.
 */
function scribble(v: unknown): void {
  pass += 1;
  write(v, `SCRIBBLED-${pass}`, -pass, new Set());
}

function write(v: unknown, text: string, n: number, seen: Set<unknown>): void {
  if (v === null || typeof v !== "object" || seen.has(v)) return;
  seen.add(v);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    const x = o[k];
    try {
      if (typeof x === "string") o[k] = text;
      else if (typeof x === "number") o[k] = n;
      else write(x, text, n, seen);
    } catch {
      // A frozen value refuses the write; that's detached too.
    }
  }
  try {
    if (Array.isArray(v)) v.push(text);
    else o.scribbled = text;
  } catch {
    // as above
  }
}

describe("script reads return detached values", () => {
  it("check: editing a result's component rows doesn't change the next check", () => {
    const before = copy(openings.check(STAIR));
    expect(before.lines.length).toBeGreaterThan(0);
    scribble(openings.check(STAIR));
    expect(openings.check(STAIR)).toEqual(before);
  });

  it("checkDoor: editing its result changes neither a later check nor the model", () => {
    const model0 = JSON.stringify(model);
    const door = copy(openings.checkDoor(model, "op-door-1"));
    const check = copy(openings.check(STAIR));
    scribble(openings.checkDoor(model, "op-door-1"));
    expect(openings.checkDoor(model, "op-door-1")).toEqual(door);
    expect(openings.check(STAIR)).toEqual(check);
    expect(JSON.stringify(model)).toBe(model0);
  });

  it("readPart: editing a reading doesn't change the next one", () => {
    const before = copy(openings.readPart("L9080P 06A"));
    scribble(openings.readPart("L9080P 06A"));
    expect(openings.readPart("L9080P 06A")).toEqual(before);
  });

  it("records: editing a record (details included) changes neither the next lookup nor a check", () => {
    const before = copy(openings.records("WT-HM-EXT-NORMAL"));
    const check = copy(openings.check({ weatheringSet: "WT-HM-EXT-NORMAL", weathering: "yes" }));
    expect(before[0]!.record.details).toBeDefined();
    scribble(openings.records("WT-HM-EXT-NORMAL"));
    expect(openings.records("WT-HM-EXT-NORMAL")).toEqual(before);
    expect(openings.check({ weatheringSet: "WT-HM-EXT-NORMAL", weathering: "yes" })).toEqual(check);
  });

  it("accessGaps (idea #371): editing its result changes neither a later call nor the model", () => {
    const model0 = JSON.stringify(model);
    const levels = [{ name: "Staff", doors: ["op-door-1"] }];
    const before = copy(openings.accessGaps(model, levels));
    expect(before.unnamed.length).toBeGreaterThan(0);
    scribble(openings.accessGaps(model, levels));
    expect(openings.accessGaps(model, levels)).toEqual(before);
    expect(JSON.stringify(model)).toBe(model0);
  });

  it("showcaseCommands: editing the schedule definition or a citation changes neither the next commands nor DOOR_SCHEDULE", () => {
    const opts = { levelId: "L1", elements: {} };
    const before = copy(openings.showcaseCommands(opts));
    const schedule = copy(DOOR_SCHEDULE.item.definition);
    scribble(openings.showcaseCommands(opts));
    expect(openings.showcaseCommands(opts)).toEqual(before);
    expect(DOOR_SCHEDULE.item.definition).toEqual(schedule);
  });
});
