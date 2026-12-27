/** @jest-environment node */
import type { RunSegment } from "@permitzip/bim-kernel";
import { Model, SUPPLY, config, engineFor } from "./fixtures";

const hard = { config: config(), onlyRules: ["clash-hard"] };
const pairs = (f: readonly { elementIds: readonly string[] }[]) => f.map((x) => [...x.elementIds].sort().join("+")).sort();

it.each([[150], [250], [350]])("refreshes the far leg of a swept elbow when its riser turns (pipe at x=%i)", (x) => {
  const m = new Model();
  m.ok({
    type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", system: SUPPLY,
    size: { shape: "rect", width: 400, height: 100 }, elevationMm: 1000,
    points: [{ x: 0, y: -3000 }, { x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 4000 }, { x: 3000, y: 0, elevationMm: 4000 }],
  });
  m.ok({
    type: "route_run", idPrefix: "p", levelId: "lvl-1", domain: "pipe", system: { id: "cw", kind: "domestic_cold_water", name: "CW" },
    size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 3000, points: [{ x, y: 0 }, { x, y: 0, elevationMm: 5000 }],
  });
  const runs = Object.values(m.head.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("d"));
  const riser = runs.find((r) => Math.abs(r.end.z - r.start.z) > 100);
  const upper = runs.find((r) => Math.abs(r.end.x - r.start.x) > 100);
  if (!riser || !upper) throw new Error("the route has no riser or upper leg");
  const engine = engineFor(m.head);
  engine.check(hard);
  const prev = m.head;
  const ids = m.ok({ type: "disconnect_run", elementId: riser.id, port: riser.start.z < riser.end.z ? "start" : "end" });
  const scope = engine.withTypedInstances(ids, prev, m.head);
  engine.advance(m.head, ids);
  const warm = pairs(engine.check(hard));
  const fresh = pairs(engineFor(m.head).check(hard));
  expect(scope).toContain(upper.id);
  expect(fresh).toEqual([[upper.id, "p-s1"].sort().join("+")]);
  expect(warm).toEqual(fresh);
});
