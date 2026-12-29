/**
 * @jest-environment node
 *
 * The least fall of a drain, by the adopted code (#279). IPC Table 704.1 (2018, 2021 and 2024 editions):
 * 2-1/2 in. and smaller 1/4 in. per ft, 3 to 6 in. 1/8, 8 in. and larger 1/16. Section 704.1 asks for 1/4
 * ahead of a grease interceptor at any size. A 3 in. sanitary run at 1/8 was refused: the built-in default
 * put it in the 1/4 band.
 *
 * 1/8 in. per ft over 10 ft is 1.25 in. (31.75 mm) of fall.
 */
import { catalogElementId, executeCommand, validateModel, slopeInPerFt, withUpgradePolicy, type Command, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { drainSlopeEditionDefaults } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class Building extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const pvc = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const GREASE = { id: "sys-gw", kind: "grease_waste" as const, name: "Grease waste" };

/** A project with these code rules (none: the IPC 2021 defaults). */
function project(codeRules?: Record<string, unknown>): Building {
  const b = new Building();
  if (codeRules) b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: codeRules as never } });
  return b;
}
const run = (inches: number, slope?: number, system: typeof SAN | typeof GREASE = SAN) => ({
  type: "route_run" as const, idPrefix: "d", levelId: "lvl-1", domain: "pipe" as const, size: pvc(inches), elevationMm: -2 * FT, system,
  points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }], ...(slope !== undefined ? { slopeInPerFt: slope } : {}),
});
const segment = (m: ModelState) => {
  const s = m.elements["d-s1"];
  if (s?.kind !== "run_segment") throw new Error("no segment");
  return s;
};
const slopeMessages = (m: ModelState) => validateModel(m).map((i) => i.message).filter((t) => /drains? needs? at least|flatter/.test(t));

describe("drain slope by IPC Table 704.1", () => {
  // [size, below, at, above], in. per ft
  it.each([
    [2, 0.1875, 0.25, 0.375],
    [3, 0.0625, 0.125, 0.25],
    [4, 0.0625, 0.125, 0.25],
  ])('%s" sanitary: refused at %s, drawn and clear at %s and %s in. per ft', (inches, below, at, above) => {
    expect(project().try(run(inches, below))).toMatch(/is flatter than the/);
    for (const slope of [at, above]) {
      const m = project().ok(run(inches, slope));
      expect(slopeInPerFt(segment(m))).toBeCloseTo(slope, 4);
      expect(slopeMessages(m)).toEqual([]);
    }
  });

  it("a 3\" run given no slope is still drawn at 1/4 (2.5 in. in 10 ft), then flattens to 1/8 (1.25 in.) when asked", () => {
    const b = project();
    const fall = (m: ModelState) => Math.abs(segment(m).start.z - segment(m).end.z);
    expect(fall(b.ok(run(3)))).toBeCloseTo(2.5 * IN, 2);
    expect(fall(b.ok({ type: "set_slope", segmentId: "d-s1", inPerFt: 0.125 }))).toBeCloseTo(1.25 * IN, 2);
  });
});

describe("rules stricter than the table hold", () => {
  it("704.1: grease waste ahead of the interceptor needs 1/4 at 3\" and 4\"", () => {
    for (const inches of [3, 4]) {
      expect(project().try(run(inches, 0.125, GREASE))).toMatch(/flatter than the 1\/4" per ft Grease waste needs/);
      expect(slopeInPerFt(segment(project().ok(run(inches, undefined, GREASE))))).toBeCloseTo(0.25, 4);
    }
  });

  it("the project's own minimum slopes govern drawing, re-pitching and the default fall", () => {
    const rules = { drainage: { minSlopes: [{ maxNominalIn: 4, inPerFt: 0.25 }, { maxNominalIn: 1000, inPerFt: 0.125 }] } };
    expect(slopeInPerFt(segment(project(rules).ok(run(4))))).toBeCloseTo(0.25, 4);
    expect(project(rules).try(run(3, 0.125))).toMatch(/flatter than the 1\/4" per ft Sanitary needs for 3" pipe/);
    const b = project(rules);
    expect(slopeInPerFt(segment(b.ok(run(3))))).toBeCloseTo(0.25, 4);
    expect(b.try({ type: "set_slope", segmentId: "d-s1", inPerFt: 0.125 })).toMatch(/flatter than the 1\/4" per ft/);
  });

  it("tracks the project rule on routing and re-pitching, but skips it for a system with its own rule", () => {
    const b = project({ codeBasis: "IPC 2021" });
    const key = catalogElementId("plumbing_settings", "Project");
    const reads = (command: Command) => {
      const result = executeCommand(b.head, command);
      if (!result.ok) throw new Error(result.error.message);
      return result.readSet;
    };
    const version = b.head.elements[key]!.version;
    expect(reads(run(3))[key]).toBe(version);
    b.ok(run(3));
    const change = { type: "set_slope", segmentId: "d-s1", inPerFt: 0.125 } as const;
    expect(reads(change)[key]).toBe(version);
    b.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: 0.125 }] } } });
    const after = reads(change);
    expect(after["sys-san"]).toBe(b.head.elements["sys-san"]!.version);
    expect(after[key]).toBeUndefined();
  });

  it("a 3\" drain drawn at 1/8 is reported once the project adopts 1/4", () => {
    const b = project();
    b.ok(run(3, 0.125));
    const m = b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { drainage: { minSlopes: [{ maxNominalIn: 1000, inPerFt: 0.25 }] } } as never } });
    expect(slopeMessages(m).join()).toMatch(/1\/4" per ft/);
  });

  it("a project under the UPC keeps 3\" at 1/4 (708.1)", () => {
    expect(drainSlopeEditionDefaults("UPC 2021")[0]).toEqual({ maxNominalIn: 3, inPerFt: 0.25 });
    expect(project({ codeBasis: "UPC 2021" }).try(run(3, 0.125))).toMatch(/flatter than the 1\/4" per ft/);
    expect(slopeInPerFt(segment(project({ codeBasis: "UPC 2021" }).ok(run(4, 0.125))))).toBeCloseTo(0.125, 4);
  });

  it("a system's own slopes still win, steeper or flatter", () => {
    const b = project();
    b.ok(run(3, 0.25));
    b.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: 0.25 }] } } });
    expect(b.try({ type: "set_slope", segmentId: "d-s1", inPerFt: 0.125 })).toMatch(/flatter than the 1\/4" per ft/);
    b.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: 0.0625 }] } } });
    expect(slopeInPerFt(segment(b.ok({ type: "set_slope", segmentId: "d-s1", inPerFt: 0.0625 })))).toBeCloseTo(0.0625, 4);
  });
});

describe("dragging a short 3-inch drain under the adopted slope rule", () => {
  const key = catalogElementId("plumbing_settings", "Project");
  const extend = (b: Building, span: number, y = 0) => {
    const result = executeCommand(b.head, { type: "drag_run", elementId: "d-s1", grip: "end", delta: { x: 3 * span, y, z: 0 } });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.readSet["sys-san"]).toBe(b.head.elements["sys-san"]!.version);
    const pipe = segment(result.model);
    expect(pipe.start).toEqual({ ...segment(b.head).start, y });
    expect(pipe.end.y).toBe(y);
    return { fall: pipe.start.z - pipe.end.z, projectVersion: result.readSet[key] };
  };

  it.each([
    { codeBasis: "IPC 2021", span: 2005, slope: 0.125, expected: 83.542, sideways: 0 },
    { codeBasis: "IPC 2021", span: 2002, slope: undefined, expected: 166.833, sideways: 0 },
    { codeBasis: "UPC 2021", span: 2002, slope: 0.25, expected: 166.833, sideways: 50 },
  ])("recovers $codeBasis grade over $span mm before extending fourfold", ({ codeBasis, span, slope, expected, sideways }) => {
    const b = project({ codeBasis });
    b.ok({ ...run(3, slope), points: [{ x: 0, y: 0 }, { x: span, y: 0 }] });
    const result = extend(b, span, sideways);
    expect(result.fall).toBeCloseTo(expected, 5);
    expect(result.projectVersion).toBe(b.head.elements[key]!.version);
  });

  it("leaves a different, deliberately steeper grade alone", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok({ ...run(3, 0.1875), points: [{ x: 0, y: 0 }, { x: 2048, y: 0 }] });
    expect(extend(b, 2048).fall).toBeCloseTo(128, 5);
  });

  it("ignores the project rule when the system has its own slopes", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok({ ...run(3, 0.125), points: [{ x: 0, y: 0 }, { x: 2005, y: 0 }] });
    b.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: 0.125 }] } } });
    expect(extend(b, 2005).projectVersion).toBeUndefined();
  });
});
