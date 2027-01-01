// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One heater, two taps and a return. Worked by hand: hot pipe rises 1,500 mm from the heater, then runs 40 ft along x.
 * Tap 1's branch leaves 20 ft along, goes 6 ft over and drops 2,100 mm: 12.89 ft of 1/2 in. pipe from the main, and
 * 24.92 ft more from the heater. The return leaves at 35 ft, past both taps.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, pipeDims, planCommit, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { hotWaterLoopSpec, pipeSystemReportOf, reviewHotWaterLoop, type HotWaterLoopReview } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const TOP = 3000;
const ft = (v: number) => measure("length", v, "ft");
type PipeSize = Extract<RunSize, { shape: "pipe" }>;
const pipe = (inches: number): PipeSize => ({ shape: "pipe", nominalMm: inches * 25.4, material: "copper" });
const HOT = { id: "sys-hot", kind: "domestic_hot_water", name: "Hot" };
const BACK = { id: "sys-back", kind: "domestic_hot_water_return", name: "Return" };
const COLD = { id: "sys-cold", kind: "domestic_cold_water", name: "Cold" };
const DROP_FT = (TOP - 900) / FT;
const RISE_FT = 1500 / FT;

function type(name: string, connectors: readonly (readonly [string, string, readonly [number, number, number], readonly [number, number, number], "in" | "out"])[], height = 900): PartTypeDefinition {
  return {
    familyName: name, typeName: "Test", category: "mechanical_equipment", description: "Drawn for this test.",
    typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
    connectors: connectors.map(([id, systemKind, position, direction, flowDirection]) => ({ id, label: id, domain: "pipe", systemKind, position, direction, shape: "round", diameter: 19.05, flowDirection })),
    geometry: [{ kind: "box", center: [0, 0, height / 2], size: [300, 300, height] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }],
    source: { kind: "builtin", libraryVersion: "test" },
  } as unknown as PartTypeDefinition;
}
const HEATER = type("Water heater", [["hw", "domestic_hot_water", [0, 0, 1500], [0, 0, 1], "out"], ["hwr", "domestic_hot_water_return", [0, -150, 500], [0, -1, 0], "in"], ["cw", COLD.kind, [0, -150, 900], [0, -1, 0], "in"]], 1500);
const TAP = type("Tap", [["hw", "domestic_hot_water", [0, 0, 900], [0, 0, 1], "in"]]);

class House {
  head: ModelState = { modelId: "loop", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() {
    this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    this.place("WH-1", HEATER, 0, 0);
    this.ok({ type: "route_run", idPrefix: "main", levelId: "L1", domain: "pipe", size: pipe(0.75), system: HOT, elevationMm: TOP, from: { kind: "part", partId: "WH-1", connectorId: "hw" }, points: [{ x: 0, y: 0, elevationMm: TOP }, { x: 40 * FT, y: 0, elevationMm: TOP }] });
    for (const [mark, x] of [["TAP-1", 20], ["TAP-2", 30]] as const) {
      this.place(mark, TAP, x * FT, 6 * FT);
      this.ok({ type: "route_run", idPrefix: mark, levelId: "L1", domain: "pipe", size: pipe(0.5), system: HOT, elevationMm: TOP, from: { kind: "run_branch", segmentId: "main-s2" }, points: [{ x: x * FT, y: 0, elevationMm: TOP }, { x: x * FT, y: 6 * FT, elevationMm: TOP }], to: { kind: "part", partId: mark, connectorId: "hw" } });
    }
  }
  place(partId: string, partType: PartTypeDefinition, x: number, y: number): this {
    return this.ok({ type: "place_part", partId, typeId: `test-${partType.familyName}`, partType, levelId: "L1", position: { x, y }, mark: partId });
  }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-27T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
  back(all = true): this {
    const out = [{ x: 35 * FT, y: 0, elevationMm: TOP }, { x: 35 * FT, y: -4 * FT, elevationMm: TOP }];
    return this.ok({
      type: "route_run", idPrefix: "back", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP, from: { kind: "run_branch", segmentId: "main-s2" },
      points: all ? [...out, { x: 0, y: -4 * FT, elevationMm: TOP }, { x: 0, y: -4 * FT, elevationMm: 500 }] : out,
      ...(all ? { to: { kind: "part", partId: "WH-1", connectorId: "hwr" } } : {}),
    });
  }
}
function review(h: House, more: Record<string, unknown> = {}): HotWaterLoopReview {
  const out = reviewHotWaterLoop(h.head, { heater: "WH-1", ...more });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const found = (h: House, more?: Record<string, unknown>) => review(h, more).problems.map((p) => p.problem);
const limit = (feet: number) => ({ maxLength: ft(feet), source: "Example limit" });
const lengths = (r: HotWaterLoopReview) => Object.fromEntries(r.outlets.map((o) => [o.mark, measureIn(o.length, "ft")]));

describe("plumbing.review_hot_water_loop", () => {
  it("measures each outlet from the heater while nothing moves", () => {
    const r = review(new House());
    expect(r.notChecked).toContain("Balance between return branches and balancing valve settings.");
    expect(r).toMatchObject({ loop: "none", returnBranches: 0, problems: [] });
    expect(r.outlets.map((o) => [o.mark, o.from, o.status])).toEqual([["TAP-2", "heater", "no_limit"], ["TAP-1", "heater", "no_limit"]]);
    expect(lengths(r)["TAP-1"]).toBeCloseTo(RISE_FT + 20 + 6 + DROP_FT, 2);
    expect(lengths(r)["TAP-2"]).toBeCloseTo(RISE_FT + 30 + 6 + DROP_FT, 2);
    const area = (inches: number) => Math.PI * (pipeDims(pipe(inches)).idMm / 2) ** 2;
    expect(measureIn(r.outlets[1]!.volume, "L")).toBeCloseTo(((RISE_FT + 20) * area(0.75) + (6 + DROP_FT) * area(0.5)) * FT * 1e-6, 3);
    expect(found(new House(), limit(38))).toEqual(["no_return", "too_far"]);
    expect(found(new House(), limit(60))).toEqual([]);
  });

  it("measures from where each branch leaves the loop once the return is back", () => {
    const r = review(new House().back());
    expect(r).toMatchObject({ loop: "complete", returnBranches: 1, pumps: [], checkValves: [] });
    expect(r.outlets.every((o) => o.from === "loop")).toBe(true);
    expect(lengths(r)["TAP-1"]).toBeCloseTo(6 + DROP_FT, 2);
    expect(lengths(r)["TAP-2"]).toBeCloseTo(6 + DROP_FT, 2);
    // Out: the rise and 35 ft. Back: 4 + 35 ft, down 2,500 mm, and 4 ft less the 150 mm to the heater's side.
    expect(measureIn(r.loopLength, "ft")).toBeCloseTo(RISE_FT + 35 + 4 + 35 + 2500 / FT + 4 - 150 / FT, 1);
    expect(r.problems.map((p) => p.problem)).toEqual(["no_pump", "no_check_valve"]);
  });

  it("leaves a ten-foot dead spur and its check valve out of the return, but watches it for changes", () => {
    const h = new House().back();
    h.ok({ type: "route_run", idPrefix: "spur", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP,
      from: { kind: "run_branch", segmentId: "back-s2" },
      points: [{ x: 20 * FT, y: -4 * FT, elevationMm: TOP }, { x: 20 * FT, y: -14 * FT, elevationMm: TOP }] });
    h.ok({ type: "place_run_accessory", accessoryId: "spur-check", segmentId: "spur-s1", atMm: 4 * FT, family: "pipe.valve.check" });
    const r = review(h);
    expect(measureIn(r.loopLength, "mm")).toBeCloseTo(27624.4, 1);
    expect(r.checkValves).toEqual([]);
    expect(found(h)).toContain("no_check_valve");
    const block = hotWaterLoopSpec(h.head, { subjectId: asElementId("WH-1"), options: {} });
    if ("refused" in block) throw new Error(block.refused);
    expect(block.reads).toEqual(expect.arrayContaining(["spur-s1", "spur-check"]));
  });

  it("counts a shared return trunk and the moving part of the supply once", () => {
    const h = new House().back();
    h.ok({ type: "route_run", idPrefix: "second", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP,
      from: { kind: "run_branch", segmentId: "main-s2" }, to: { kind: "run_branch", segmentId: "back-s2" },
      points: [{ x: 25 * FT, y: 0, elevationMm: TOP }, { x: 25 * FT, y: -4 * FT, elevationMm: TOP }] });
    const r = review(h);
    expect(r.returnBranches).toBe(2);
    expect(measureIn(r.loopLength, "mm")).toBeCloseTo(27624.4 + 4 * FT, 1);
  });

  function withDevice(pump: PartTypeDefinition): House {
    const h = new House();
    h.ok({ type: "place_part", partId: "RP-1", typeId: "test-loop-device", partType: pump, levelId: "L1", position: { x: 10 * FT, y: -4 * FT }, offsetMm: TOP, rotationDeg: 180, mark: "RP-1" });
    h.ok({ type: "route_run", idPrefix: "a", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP, from: { kind: "run_branch", segmentId: "main-s2" }, points: [{ x: 35 * FT, y: 0, elevationMm: TOP }, { x: 35 * FT, y: -4 * FT, elevationMm: TOP }], to: { kind: "part", partId: "RP-1", connectorId: "in" } });
    expect(review(h)).toMatchObject({ loop: "open", problems: [{ problem: "return_open" }] });
    h.ok({ type: "route_run", idPrefix: "b", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP, from: { kind: "part", partId: "RP-1", connectorId: "out" }, points: [{ x: 0, y: -4 * FT, elevationMm: TOP }, { x: 0, y: -4 * FT, elevationMm: 500 }], to: { kind: "part", partId: "WH-1", connectorId: "hwr" } });
    return h;
  }

  const inline = (name: string) => type(name, [
    ["in", BACK.kind, [-150, 0, 0], [-1, 0, 0], "in"],
    ["out", BACK.kind, [150, 0, 0], [1, 0, 0], "out"],
  ]);

  it.each(["Check valve", "Strainer"])("keeps a two-port %s out of the circulating pump count", (name) => {
    const check = name === "Check valve";
    const h = withDevice({
      ...inline(name),
      category: "pipe_accessory",
      typeParams: [{ name: "check_valve", label: "Check valve", kind: "boolean" }],
      typeValues: { check_valve: check },
    });
    expect(review(h)).toMatchObject({ loop: "complete", pumps: [], checkValves: check ? ["RP-1"] : [] });
    expect(found(h)).toEqual(check ? ["no_pump"] : ["no_pump", "no_check_valve"]);
    const block = hotWaterLoopSpec(h.head, { subjectId: asElementId("WH-1"), options: {} });
    if ("refused" in block) throw Error(block.refused);
    expect(block.sections?.[0]?.rows).toContainEqual(["Circulating pump", "none"]);
    expect(pipeSystemReportOf(h.head.elements, BACK.id)).toMatchObject({ kind: "water", dhwr: { pump: null } });
  });

  it("recognizes a return pump by its rated duty even with an uninformative name", () => {
    const h = withDevice({
      ...inline("Device"),
      typeParams: [{ name: "rated_gpm", label: "Flow", kind: "number", unit: "none" }, { name: "rated_head_ft", label: "Head", kind: "number", unit: "none" }],
      typeValues: { rated_gpm: 2, rated_head_ft: 20 },
    });
    expect(review(h).pumps).toEqual(["RP-1"]);
  });

  it.each(["prv", "closed_system", "check_valve"])("requires an explicit check on the inline device (%s)", (flag) => {
    const pump = builtinPartType("builtin:plumbing-recirc-pump@1")!.definition;
    const h = withDevice({ ...pump,
      typeParams: [...pump.typeParams, { name: flag, label: flag, kind: "boolean" }],
      typeValues: { ...pump.typeValues, [flag]: true },
    });
    expect(review(h).pumps).toEqual(["RP-1"]);
    expect(review(h).checkValves).toEqual(flag === "check_valve" ? ["RP-1"] : []);
    expect(found(h).includes("no_check_valve")).toBe(flag !== "check_valve");
  });

  it("finds the pump, wherever it is on the loop, and the check valve on the return", () => {
    const h = withDevice(builtinPartType("builtin:plumbing-recirc-pump@1")!.definition);
    expect(review(h)).toMatchObject({ loop: "complete", pumps: ["RP-1"], problems: [{ problem: "no_check_valve" }] });
    h.ok({ type: "place_run_accessory", accessoryId: "CV-1", segmentId: "b-s1", atMm: 4 * FT, family: "pipe.valve.check" });
    expect(review(h)).toMatchObject({ checkValves: ["CV-1"], problems: [] });
  });

  function returnCheck(control?: "reversed" | "mixing" | "disconnected" | "unmarked"): House {
    const h = new House();
    const valve = type("Inline device", [
      ["in", BACK.kind, [150, 0, 0], [1, 0, 0], control === "reversed" ? "out" : "in"],
      ["out", COLD.kind, [-150, 0, 0], [-1, 0, 0], control === "reversed" ? "in" : "out"],
    ]);
    const extra = type("Mixer port", [["mixed", HOT.kind, [0, 0, 900], [0, 0, 1], "out"]]);
    const device: PartTypeDefinition = { ...valve, category: "pipe_accessory",
      connectors: control === "mixing" ? [...valve.connectors, ...extra.connectors] : valve.connectors,
      typeParams: [{ name: "check_valve", label: "Check valve", kind: "boolean" }],
      typeValues: { check_valve: control !== "unmarked" },
    };
    h.ok({ type: "place_part", partId: "CV-1", typeId: "test-cv", partType: device, levelId: "L1", position: { x: 5 * FT, y: -4 * FT }, offsetMm: TOP, mark: "CV-1" });
    h.ok({ type: "place_part", partId: "RP-1", typeId: "test-rp", partType: builtinPartType("builtin:plumbing-recirc-pump@1")!.definition, levelId: "L1", position: { x: 10 * FT, y: -4 * FT }, offsetMm: TOP, rotationDeg: 180, mark: "RP-1" });
    const run = { type: "route_run", levelId: "L1", domain: "pipe", size: pipe(0.75), system: BACK, elevationMm: TOP };
    h.ok({ ...run, idPrefix: "a", from: { kind: "run_branch", segmentId: "main-s2" }, points: [{ x: 35 * FT, y: 0 }, { x: 35 * FT, y: -4 * FT }], to: { kind: "part", partId: "RP-1", connectorId: "in" } });
    h.ok({ ...run, idPrefix: "b", from: { kind: "part", partId: "RP-1", connectorId: "out" }, points: [], to: { kind: "part", partId: "CV-1", connectorId: "in" } });
    expect(review(h).loop).toBe("open");
    return h.ok({ ...run, idPrefix: "tie", system: COLD, from: { kind: "part", partId: "CV-1", connectorId: "out" },
      points: [{ x: 0, y: -4 * FT, elevationMm: TOP }, { x: 0, y: -4 * FT, elevationMm: 900 }],
      ...(control === "disconnected" ? {} : { to: { kind: "part", partId: "WH-1", connectorId: "cw" } }),
    });
  }

  it("follows a two-port return check into the heater cold feed in the read and printed block", () => {
    const h = returnCheck();
    const result = review(h);
    expect(result).toMatchObject({ loop: "complete", returnBranches: 1, pumps: ["RP-1"], checkValves: ["CV-1"], problems: [] });
    expect(lengths(result)["TAP-1"]).toBeCloseTo(6 + DROP_FT, 2);
    const block = hotWaterLoopSpec(h.head, { subjectId: asElementId("WH-1"), options: {} });
    if ("refused" in block) throw new Error(block.refused);
    expect(block.reads).toEqual(expect.arrayContaining(["CV-1", "tie-s1", "tie-s3"]));
  });

  it.each(["reversed", "mixing", "disconnected", "unmarked"] as const)("does not invent a cold feed path (%s)", (control) => {
    expect(review(returnCheck(control))).toMatchObject({ loop: "open", problems: [{ problem: "return_open" }] });
  });

  it("finds a return that stops short, and holds outlets to a limit just under and just over", () => {
    expect(found(new House().back(false))).toEqual(["return_open"]);
    expect(review(new House().back(false)).outlets[0]?.from).toBe("heater");
    const h = new House().back();
    expect(found(h, limit(6 + DROP_FT + 0.01))).toEqual(["no_pump", "no_check_valve"]);
    expect(review(h, limit(6 + DROP_FT - 0.01)).problems.at(-1)).toMatchObject({ problem: "too_far", elementIds: expect.arrayContaining(["TAP-1", "TAP-2"]) });
    expect(found(h, { maxVolume: measure("volume", 0.01, "gal"), source: "x" })).toContain("too_far");
  });

  it("prints as a block, in either unit system, and refuses what it can't read", () => {
    const h = new House().back();
    const block = (options: Record<string, string | number | boolean>, m = h.head) => hotWaterLoopSpec(m, { subjectId: asElementId("WH-1"), options });
    const spec = block({ maxLengthFt: 10, source: "Example" });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Return", "Pipe to each outlet", "To sort out"]);
    expect(spec.reads).toEqual(expect.arrayContaining(["WH-1", "TAP-1", "sys-hot", "sys-back", "main-s2", "back-s2"]));
    const metric = block({}, { ...h.head, settings: { ...h.head.settings, unitSystem: "metric" } as ModelState["settings"] });
    expect(JSON.stringify(metric)).toMatch(/\d L"/);
    expect(block({ maxLengthFt: 10 })).toMatchObject({ refused: expect.stringContaining("source") });
    expect(block({ feet: 10 })).toMatchObject({ refused: expect.stringContaining("feet is not an option") });
    expect(reviewHotWaterLoop(h.head, { heater: "TAP-1" })).toEqual({ refused: "TAP-1 is not a water heater in this read." });
    expect(reviewHotWaterLoop(h.head, { heater: "WH-1" }, { holdsAll: (k: string) => k !== "load_point" } as never)).toMatchObject({ refused: expect.stringContaining("reads.kinds") });
  });
});
