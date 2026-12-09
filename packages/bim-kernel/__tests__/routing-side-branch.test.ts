/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, validateModel, type Command, type ModelState, type Vec2 } from "../src";

type RouteRun = Extract<Command, { type: "route_run" }>;

const duct = {
  domain: "duct",
  size: { shape: "rect", width: 350, height: 250 },
  system: { id: "supply", kind: "supply_air" },
} as const;
const pipe = {
  domain: "pipe",
  size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
  system: { id: "water", kind: "domestic_cold_water" },
} as const;

function commit(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function trunk(spec: Pick<RouteRun, "domain" | "size" | "system"> = duct, end: Vec2 = { x: 6000, y: 0 }) {
  const empty: ModelState = { modelId: "side-branch", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const route = { ...spec, type: "route_run", idPrefix: "trunk", levelId: "L1", elevationMm: 3000 } as const;
  const model = commit(level, { ...route, points: [{ x: 0, y: 0 }, end] });
  const endpoint = { kind: "run_branch", segmentId: "trunk-s1" } as const;
  function branch(points: readonly [Vec2, Vec2], arrival = false): RouteRun {
    return { ...route, idPrefix: "branch", points: [...points], ...(arrival ? { to: endpoint } : { from: endpoint }) };
  }
  return { model, branch };
}

function expectOffTrunk(model: ModelState, command: RouteRun): void {
  expect(executeCommand(model, command)).toMatchObject({
    ok: false,
    error: { code: "unsupported_geometry", message: /^Move the branch point onto .+ in plan$/, elementIds: ["trunk-s1"] },
  });
}

describe("side branches on level runs (#638)", () => {
  it.each([0, 175.5])("accepts a rectangular duct branch at %s mm across and places its tap", (y) => {
    const { model, branch } = trunk();
    const after = commit(model, branch([{ x: 3000, y }, { x: 3000, y: 3000 }]));
    expect(after.elements["branch-f1"]).toMatchObject({
      kind: "run_fitting",
      fittingType: "tap",
      host: { segmentId: "trunk-s1", s: 3000, side: 1 },
    });
    expect(validateModel(after)).toEqual([]);
  });

  it.each([175.501, 1000])("refuses a rectangular duct branch at %s mm across", (y) => {
    const { model, branch } = trunk();
    expectOffTrunk(model, branch([{ x: 3000, y }, { x: 3000, y: 3000 }]));
  });

  it("refuses a route arriving off the trunk through its to endpoint", () => {
    const { model, branch } = trunk();
    expectOffTrunk(model, branch([{ x: 3000, y: -3000 }, { x: 3000, y: -1000 }], true));
  });

  it("measures across a diagonal round duct using half its diameter", () => {
    const { model, branch } = trunk({ ...duct, size: { shape: "round", diameter: 300 } }, { x: 4000, y: 4000 });
    const out = { x: 500, y: 3500 };
    const after = commit(model, branch([{ x: 1900, y: 2100 }, out]));
    expect(Object.values(after.elements)).toContainEqual(expect.objectContaining({
      fittingType: "tap",
      host: { segmentId: "trunk-s1", s: 2828.427, side: 1 },
    }));
    expectOffTrunk(model, branch([{ x: 1893, y: 2107 }, out]));
  });

  it("requires a level single-line pipe branch to be on the centreline within tolerance", () => {
    const { model, branch } = trunk(pipe);
    const out = { x: 3000, y: 3000 };
    const after = commit(model, branch([{ x: 3000, y: 0 }, out]));
    expect(after.elements["branch-f1"]).toMatchObject({
      fittingType: "tee",
      host: { segmentId: "trunk-s1", s: 3000, side: 1 },
    });
    expect(validateModel(after)).toEqual([]);
    expectOffTrunk(model, branch([{ x: 3000, y: 0.501 }, out]));
  });

  it.each([
    { label: "duct", spec: duct, x: -1000 },
    { label: "duct", spec: duct, x: 7000 },
    { label: "pipe", spec: pipe, x: -1000 },
    { label: "pipe", spec: pipe, x: 7000 },
  ])("refuses a side branch on the $label axis beyond the segment at $x mm", ({ spec, x }) => {
    const { model, branch } = trunk(spec);
    const result = executeCommand(model, branch([{ x, y: 0 }, { x, y: 3000 }]));
    expect(result).toMatchObject({ ok: false, error: { code: "outside_host", elementIds: expect.arrayContaining(["trunk-s1"]) } });
  });
});
