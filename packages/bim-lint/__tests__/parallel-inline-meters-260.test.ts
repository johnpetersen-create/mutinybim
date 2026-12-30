/**
 * @jest-environment node
 *
 * #260: meters are inline parts, not source outlets, so two of them feeding one header passed without a word while
 * every stored flow was counted from one meter, chosen by id.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { pipeComponent, recomputeDerived, supplySourceNodes, validateModel, withUpgradePolicy, type LibraryEntry } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model } from "./fixtures";
import { lib } from "../../bim-kernel/__tests__/k15-fixtures";

installFirstPartyAddOns();

const rule = "parallel-supply-flow";
type Service = "water" | "gas";
const SYSTEM = {
  water: { id: "cw", kind: "domestic_cold_water", name: "Cold water" },
  gas: { id: "gas", kind: "natural_gas", name: "Natural gas" },
} as const;

const p = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const port = (partId: string, connectorId: string) => ({ kind: "part" as const, partId, connectorId });
const findings = (m: Model) => engineFor(m.head).check({ config: config() }).filter((f) => f.rule === rule);

/** Meters `first` and `second` face each other across a header, each fed by its own open service pipe; two fixtures draw from the middle. */
function twoMeters(service: Service, first: string, second: string, stubs: readonly string[] = ["s1", "s2"]) {
  const m = new Model();
  const meter = lib(`builtin:plumbing-${service}-meter@1`);
  const pipe = {
    type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, system: SYSTEM[service],
    size: service === "water" ? { shape: "pipe" as const, nominalMm: 2 * IN, material: "copper" as const } : { shape: "pipe" as const, nominalMm: 1.25 * IN, material: "black_steel" as const },
  };
  const put = (partId: string, entry: LibraryEntry, x: number, y: number, rotationDeg = 0, offsetMm = 0) =>
    m.ok({ type: "place_part", partId, typeId: entry.id, partType: entry.definition, levelId: "lvl-1", position: p(x, y), rotationDeg, offsetMm, mark: partId.toUpperCase() });
  withUpgradePolicy(() => true, () => {
    put(first, meter, 10, 0, 0, 7 * FT);
    put(second, meter, 50, 0, 180, 7 * FT);
    m.ok({ ...pipe, idPrefix: stubs[0] as string, from: port(first, "in"), points: [p(2, 0)] });
    if (stubs[1]) m.ok({ ...pipe, idPrefix: stubs[1], from: port(second, "in"), points: [p(58, 0)] });
    m.ok({ ...pipe, idPrefix: "hdr", from: port(first, "out"), points: [], to: port(second, "out") });
    m.ok({ ...pipe, idPrefix: "main", from: { kind: "run_branch", segmentId: "hdr-s1" }, points: [p(30, 0), p(30, 20)], capEnd: true });
    const load = service === "water" ? "cw" : "g";
    put("fa", lib(service === "water" ? "builtin:plumbing-lavatory@1" : "builtin:plumbing-gas-range@1"), 36, 8);
    put("fb", lib(service === "water" ? "builtin:plumbing-lavatory@1" : "builtin:plumbing-gas-fryer@1"), 36, 14);
    m.ok({ type: "connect_into", idPrefix: "tap", into: "main-s1", from: [{ elementId: "fa", port: load }, { elementId: "fb", port: load }] });
  });
  return m;
}

const sources = (m: Model) => supplySourceNodes(m.head.elements, pipeComponent(m.head.elements, "main-s1"), SYSTEM.water.kind);

const waterPipe = {
  type: "route_run", levelId: "lvl-1", domain: "pipe", system: SYSTEM.water,
  size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" },
} as const;

function thirdMeter(m: Model, x: number, y: number, rotationDeg: number) {
  const meter = lib("builtin:plumbing-water-meter@1");
  m.ok({ type: "place_part", partId: "mc", typeId: meter.id, partType: meter.definition,
    levelId: "lvl-1", position: p(x, y), rotationDeg, offsetMm: 7 * FT, mark: "MC" });
}

describe("two inline meters on one header", () => {
  it.each([
    ["water", "ma", "mb", ["s1", "s2"]], ["water", "mb", "ma", ["s2", "s1"]],
    ["gas", "ma", "mb", ["s1", "s2"]], ["gas", "mb", "ma", ["s2", "s1"]],
  ] as const)("asks for the %s split with %s on the left and %s on the right", (service, first, second, stubs) => {
    const m = twoMeters(service, first, second, stubs);
    const before = m.head;
    expect(validateModel(m.head)).toEqual([]);
    const found = findings(m);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "warning", elementIds: expect.arrayContaining(["ma", "mb"]), message: expect.stringMatching(/2 sources.*Verify the split/i) });
    // The check reads only: no flow is divided or moved.
    expect(m.head).toBe(before);
    expect(recomputeDerived(m.head).changedIds).toEqual([]);
  });

  it("still asks while one service pipe isn't drawn", () => {
    expect(findings(twoMeters("water", "ma", "mb", ["s1"]))).toHaveLength(1);
  });

  it("stays quiet once one meter is cut off the header", () => {
    const m = twoMeters("water", "ma", "mb");
    m.ok({ type: "disconnect_run", elementId: "mb", port: "out" });
    expect(findings(m)).toEqual([]);
  });

  it("does not count a downstream meter in series, even when its id sorts first", () => {
    const m = twoMeters("water", "ma", "mb", ["s1"]);
    withUpgradePolicy(() => true, () => {
      thirdMeter(m, 68, 0, 180);
      m.ok({ ...waterPipe, idPrefix: "series", from: port("mc", "out"), points: [], to: port("mb", "in") });
    });
    expect(validateModel(m.head)).toEqual([]);
    expect(sources(m)).toEqual(["ma#in", "mc#in"]);
    expect(findings(m)).toHaveLength(1);
    m.ok({ type: "disconnect_run", elementId: "ma", port: "out" });
    expect(sources(m)).toEqual(["mc#in"]);
    expect(findings(m)).toEqual([]);
  });

  it("counts a shared metered service once and still sees an independent supply", () => {
    const m = twoMeters("water", "ma", "mb", ["s1"]);
    // Bring the second meter's inlet back to the first one's service pipe, round the outside.
    const stub = m.head.elements["s1-s1"];
    if (stub?.kind !== "run_segment") throw new Error("Missing service pipe");
    const tee = { x: (stub.start.x + stub.end.x) / 2, y: (stub.start.y + stub.end.y) / 2 };
    withUpgradePolicy(() => true, () => m.ok({ ...waterPipe, idPrefix: "by",
      from: port("mb", "in"), points: [p(58, 0), p(58, -20), { x: tee.x, y: -20 * FT }, tee], to: { kind: "run_branch", segmentId: "s1-s1" } }));
    expect(findings(m)).toEqual([]);
    expect(sources(m)).toEqual(["ma#in"]);
    withUpgradePolicy(() => true, () => {
      thirdMeter(m, 20, 4, 0);
      m.ok({ ...waterPipe, idPrefix: "extra", from: port("mc", "out"), points: [p(30, 4)], to: { kind: "run_branch", segmentId: "main-s1" } });
    });
    expect(validateModel(m.head)).toEqual([]);
    expect(findings(m)).toEqual([expect.objectContaining({ message: expect.stringContaining("2 sources") })]);
    expect(sources(m)).toEqual(["ma#in", "mc#in"]);
    expect(recomputeDerived(m.head).changedIds).toEqual([]);
  });
});
