/** @jest-environment node */
import { IndexState } from "../src/index-state";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";

// A 20 in wide duct runs along Y. Drop a wrapped pipe past its east face.
// The catalogue has 1 in copper (1.125 in OD), but no 1 in DWV PVC.
function findings(material: "pvc" | "copper", centreIn: number, first: boolean) {
  const m = new Model();
  const duct = () => m.duct("supply", SUPPLY, [[0, 0], [0, 15]], 6);
  if (first) duct();
  const xy = { x: centreIn * IN, y: 5 * FT };
  withUpgradePolicy(() => true, () => m.ok({
    type: "route_run", idPrefix: "drop", levelId: "lvl-1", domain: "pipe",
    system: { id: "sys-drain", kind: "condensate", name: "Drain" },
    size: { shape: "pipe", nominalMm: IN, material },
    insulation: { kind: "wrap", thicknessMm: 0.5 * IN },
    elevationMm: 9 * FT, points: [xy, { ...xy, elevationMm: 2 * FT }],
  }));
  if (!first) duct();
  return engineFor(m.head, []).check({ config: config() }).filter(f => f.rule.startsWith("clash-"));
}

it.each([false, true])("labels a nominal pipe diameter on either side of a wrapped clash (duct first %s)", first => {
  expect(findings("pvc", 11.5, first)).toMatchObject([{
    rule: "clash-soft", severity: "warning", elementIds: expect.arrayContaining(["drop-s1", "supply-s1"]),
    message: expect.stringMatching(/^Approximate \(nominal pipe diameter\).*0\.5"/),
  }]);
  expect(findings("pvc", 10.5, first)).toMatchObject([{
    rule: "clash-hard", severity: "error", message: expect.stringMatching(/^Approximate \(nominal pipe diameter\)/),
  }]);
});

it("keeps the actual jacket clearance for a listed pipe without the fallback label", () => {
  const [f] = findings("copper", 11.5, true);
  expect(f?.message).toContain('0.438"');
  expect(f?.message).not.toContain("Approximate");
});

function copperRiser() {
  const m = new Model();
  const pipe = {
    type: "route_run", levelId: "lvl-1", domain: "pipe", insulation: null,
    system: { id: "water", kind: "domestic_cold_water", name: "Water" },
  } as const;
  const size = (inches: number) => ({ shape: "pipe", nominalMm: inches * IN, material: "copper" } as const);
  withUpgradePolicy(() => true, () => {
    m.ok({ ...pipe, idPrefix: "up", elevationMm: 0, size: size(2), points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 8 * FT }] });
    m.ok({ ...pipe, idPrefix: "arm", elevationMm: 4 * FT, size: size(1.5), from: { kind: "run_branch", segmentId: "up-s1" },
      points: [{ x: 0, y: 0 }, { x: 4 * FT, y: 0 }] });
  });
  const host = m.head.elements["up-s1"];
  if (host?.kind !== "run_segment") throw Error("Missing riser");
  const id = host.branches[0];
  const fitting = id && m.head.elements[id];
  if (!id || !fitting || fitting.kind !== "run_fitting") throw Error("Missing tee");
  expect(fitting.ports[0]?.position).toEqual(fitting.position);
  return { m, host, id, larger: { ...host, size: size(3) } };
}

it("refreshes the tee and its branch cutback on a host-only change", () => {
  const { m, host, id, larger } = copperRiser();
  const before = m.head.elements;
  const after = { ...before, [host.id]: larger };
  const state = new IndexState(before);
  state.buildAll();
  const extent = (idx: IndexState) => {
    const tee = idx.body(id);
    const branch = idx.body("arm-s1");
    if (!tee || !branch) throw Error("Expected both the tee and the branch");
    return {
      hub: Math.max(...tee.pieces().flatMap(piece => piece.points.map(p => -p.x))),
      cut: Math.min(...branch.pieces().flatMap(piece => piece.points.map(p => p.x))),
    };
  };
  const small = extent(state);
  const rebuilt = new IndexState(after);
  rebuilt.buildAll();
  const big = extent(rebuilt);
  expect(big.hub).toBeGreaterThan(small.hub);
  expect(big.cut).toBeGreaterThan(small.cut);
  state.apply(after, [host.id]);
  expect(extent(state)).toEqual(big);
  expect(state.withBodyDependents([host.id], before, after)).toEqual(expect.arrayContaining([id, "arm-s1"]));
  state.apply(before, [host.id]);
  expect(extent(state)).toEqual(small);
});
