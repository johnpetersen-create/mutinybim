/**
 * @jest-environment node
 *
 * The trap arm length a script reads (#283) is the one the trap-arm checks use. IPC 2021 Table 909.1: a 1-1/2 in. trap
 * is at most 6 ft from its vent. The drain falls 1/4 in. per ft, so 5 ft of it falls 1-1/4 in.
 */
import type { Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measureIn } from "@permitzip/bim-units";
import { checkVentLayout, reviewTrapArms, type TrapArm, type TrapArmReview } from "../src";
import { FT, PVC, SAN, VENT, VentBuilding, fixtureType } from "./issue-1128-fixtures";

beforeAll(() => installFirstPartyAddOns());
const SINK = fixtureType("Kitchen Sink", { dfu: 2, wasteIn: 1.5 });
const SINK_VENTED = fixtureType("Bar Sink", { dfu: 2, wasteIn: 1.5, vent: true, ventZMm: 0, rimMm: 300 });
const WC = fixtureType("Water Closet", { dfu: 4, wasteIn: 3 });
const review = (b: VentBuilding, input: unknown = {}): TrapArmReview => {
  const r = reviewTrapArms(b.head, input);
  if ("refused" in r) throw new Error(r.refused);
  return r;
};
const one = (b: VentBuilding, id = "s1"): TrapArm => review(b, { fixtures: [id] }).fixtures[0] as TrapArm;

/** A fixture 3 ft up, an 18 in. tailpiece, then a drain at 1/4 in. per ft by default with a vent rising off it at `ventFt`. */
function scene(ventFt: number | null, o: { type?: typeof SINK; typeId?: string; sizeIn?: number; dropFt?: number; slopeInPerFt?: number } = {}): VentBuilding {
  const b = new VentBuilding();
  const size = PVC(o.sizeIn ?? 1.5);
  const drop = (o.dropFt ?? 1.5) * FT;
  b.place("s1", o.typeId ?? "pt-sink", o.type ?? SINK, { x: 0, y: 0 }, 3 * FT);
  b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size, elevationMm: 3 * FT - drop, slopeInPerFt: o.slopeInPerFt ?? 0.25, system: SAN, from: { kind: "part", partId: "s1", connectorId: "waste" }, points: [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }] });
  if (ventFt !== null) b.ok({ type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size, elevationMm: 3 * FT, system: VENT, from: { kind: "run_branch", segmentId: "d-s2", face: "top" }, points: [{ x: ventFt * FT, y: 0 }, { x: ventFt * FT, y: 0, elevationMm: 8 * FT }] });
  return b;
}

it("measures trap to vent along the drain, with units and the pipes it used", () => {
  const arm = one(scene(5));
  expect(arm).toMatchObject({ mark: "S1", ventedBy: "dry", measuredFrom: "drain_pipe", status: "within", why: null, problems: [] });
  expect(measureIn(arm.length!, "ft")).toBeCloseTo(5, 1);
  expect(measureIn(arm.fall!, "in")).toBeCloseTo(1.25, 1);
  expect(measureIn(arm.limit!, "ft")).toBeCloseTo(6, 2);
  expect(measureIn(arm.trapSize!, "in")).toBeCloseTo(1.5, 6);
  expect(arm.pipeIds).toContain("d-s2");
});

it("reports excessive fall even when the vent is within the length limit (IPC 909.2)", () => {
  const b = scene(5, { slopeInPerFt: 0.5 });
  const arm = one(b);
  expect(measureIn(arm.length!, "ft")).toBeCloseTo(5, 1);
  expect(measureIn(arm.limit!, "ft")).toBeCloseTo(6, 2);
  expect(measureIn(arm.trapSize!, "in")).toBeCloseTo(1.5, 6);
  expect(measureIn(arm.fall!, "in")).toBeCloseTo(2.5, 1);
  expect(arm.problems).toMatchObject([{ rule: "trap-arm-fall", severity: "error", message: expect.stringContaining("IPC 909.2") }]);
  expect(arm.status).toBe("excessive_fall");

  // The project can change the fall limit independently of the length table.
  b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { venting: { trapArmMaxFallDiameters: 2 } } } } as Command);
  expect(one(b)).toMatchObject({ status: "within", problems: [] });
});

it("agrees with the trap arm check on a long one, in the check's own words", () => {
  const b = scene(9);
  const arm = one(b);
  expect(arm.status).toBe("too_long");
  const said = checkVentLayout(b.head).filter((f) => f.anchorId === "s1" && f.rule.startsWith("trap-arm")).map((f) => f.message);
  expect(arm.problems.map((p) => p.message)).toEqual(said);
  expect(said.join(" ")).toMatch(/allows 6 ft/);
});

it("uses the project's own table, and says so when the size has no row", () => {
  const b = scene(5);
  const table = (rows: Record<string, number>) => b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { venting: { trapToVentMaxFtByTrapIn: rows } } } } as Command);
  table({ "1.5": 4 });
  expect(one(b).status).toBe("too_long");
  table({ "2": 8 });
  expect(one(b)).toMatchObject({ status: "not_known", limit: null, why: expect.stringContaining("no row") });
});

it("says a drain that drops before its vent does so, whatever its length", () => {
  // 1002.1 allows 24 in. of tailpiece; 2 ft 10 in. is past it.
  expect(one(scene(2, { dropFt: 34 / 12 })).status).toBe("drops_before_vent");
});

describe("what can't be measured is never within", () => {
  it("no drain pipe", () => {
    const b = new VentBuilding();
    b.place("s1", "pt-sink", SINK, { x: 0, y: 0 }, 3 * FT);
    expect(one(b)).toMatchObject({ status: "not_known", length: null, why: "No drain pipe is on it." });
  });
  it("no vent", () => {
    expect(one(scene(null))).toMatchObject({ status: "not_known", length: null, ventedBy: null, why: expect.stringContaining("No vent was found") });
  });
  it("a vent at the fixture's own connector", () => {
    const b = scene(null, { type: SINK_VENTED, typeId: "pt-bar" });
    b.ok({ type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 8 * FT, system: VENT, from: { kind: "part", partId: "s1", connectorId: "v" }, points: [{ x: 0, y: 0, elevationMm: 8 * FT }] });
    expect(one(b)).toMatchObject({ status: "not_known", ventedBy: "own", measuredFrom: "vent_pipe", fall: null });
  });
});

it("gives a water closet its length and no limit", () => {
  expect(one(scene(5, { type: WC, typeId: "pt-wc", sizeIn: 3 }))).toMatchObject({ status: "no_limit", limit: null, why: expect.stringContaining("siphons itself") });
});

it("refuses what it can't read", () => {
  const b = scene(5);
  expect(reviewTrapArms(b.head, { fixtures: ["d-s2"] })).toEqual({ refused: expect.stringContaining("d-s2 is not a plumbing fixture") });
  expect(reviewTrapArms(b.head, { fixture: "s1" })).toHaveProperty("refused");
  expect(reviewTrapArms(b.head, {}, { holdsAll: (k) => k !== "run_fitting" && k !== "service_catalog" })).toEqual({ refused: expect.stringMatching(/run_fitting, service_catalog/) });
});
