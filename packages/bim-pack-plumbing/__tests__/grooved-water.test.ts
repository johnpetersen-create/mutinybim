// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision, commandSchema, connectorEndTypeTable, DEFAULT_SETTINGS, pipeDims, pipeJointEndType, pipeSpec,
  planCommit, validateModel, withUpgradePolicy, type ModelState,
} from "@permitzip/bim-kernel";

const spec = "plumbing_gas.steel_sch40_grooved";
const grooved = "plumbing_gas.grooved";
const base: ModelState = { modelId: "water-pipe", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
let seq = 0;
function plan(model: ModelState, command: unknown, missing?: string) {
  return withUpgradePolicy(feature => feature !== missing, () => planCommit(model, [], {
    idempotencyKey: `water-pipe-${++seq}-test`, baseRevision: model.revision,
    actor: { id: "designer", name: "Designer", kind: "human" }, command: commandSchema.parse(command),
  }, () => "2026-12-01T00:00:00.000Z"));
}
function route(kind: string, options: { material?: string; spec?: string; nominalMm?: number } = {}, missing?: string) {
  const level = plan(base, { type: "create_level", levelId: "level", name: "Level", elevationMm: 0 });
  if (!level.ok) throw new Error(level.error.message);
  return plan(level.model, {
    type: "route_run", domain: "pipe", idPrefix: "pipe", levelId: "level", elevationMm: 3000,
    size: { shape: "pipe", nominalMm: 4 * 25.4, material: "steel", spec, ...options },
    system: { id: "system", kind, name: "System" },
    points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }],
  }, missing);
}

beforeAll(() => installFirstPartyAddOns());

it.each(["hydronic_supply", "chilled_water_return", "domestic_cold_water"])("routes a grooved elbow only on request (%s)", kind => {
  const result = route(kind);
  if (!result.ok) throw new Error(result.error.message);
  const records = Object.values(result.model.elements);
  const elbow = records.find(e => e.kind === "run_fitting");
  expect(elbow?.params).toEqual(expect.objectContaining({ end_type: grooved }));
  expect(elbow?.params?.joint).toBeUndefined();
  const pipe = records.find(e => e.kind === "run_segment");
  if (pipe?.size.shape !== "pipe") throw new Error("Expected a pipe");
  expect(pipe.size.spec).toBe(spec);
  expect(pipeDims(pipe.size)).toEqual(pipeDims({ ...pipe.size, spec: "sch40" }));
  expect(validateModel(result.model)).toEqual([]);
});

it("keeps water and gas defaults threaded and never joins a threaded end directly to a groove", () => {
  expect(pipeSpec("steel")?.endTypes).toEqual(["plumbing_gas.threaded"]);
  expect(pipeSpec("steel", spec)?.services).toEqual(["water"]);
  expect(connectorEndTypeTable().join(grooved, grooved).kind).toBe("direct");
  expect(connectorEndTypeTable().join(grooved, "plumbing_gas.threaded").kind).toBe("mismatch");
  for (const kind of ["hydronic_return", "natural_gas"]) {
    const result = route(kind, { spec: "sch40" });
    if (!result.ok) throw new Error(result.error.message);
    const elbow = Object.values(result.model.elements).find(e => e.kind === "run_fitting");
    expect(pipeJointEndType(elbow?.params)).toBe("plumbing_gas.threaded");
  }
});

it.each(["natural_gas", "sanitary", "refrigerant"])("refuses grooved water pipe on %s", kind => {
  const result = route(kind);
  expect(result.ok ? "accepted" : result.error.message).toMatch(/grooved.*water/i);
});

it("refuses the wrong material, unlisted sizes and peers without open specs", () => {
  expect(route("hydronic_return", { material: "copper" }).ok).toBe(false);
  expect(route("hydronic_return", { nominalMm: 25.4 }).ok).toBe(false);
  expect(route("hydronic_return", {}, "pipes:open_specs").ok).toBe(false);
  expect(route("hydronic_return", {}, "pipes:addon_products").ok).toBe(false);
});

it.each([
  [grooved, spec, true], [grooved, "sch40", false], ["plumbing_gas.threaded", spec, false],
] as const)("checks a direct connection from %s to %s", (endType, product, fits) => {
  const level = plan(base, { type: "create_level", levelId: "level", name: "Level", elevationMm: 0 });
  if (!level.ok) throw new Error(level.error.message);
  const kind = "chilled_water_supply";
  const unit = plan(level.model, {
    type: "place_part", partId: "unit", typeId: "equipment", levelId: "level", mark: "U",
    position: { x: 0, y: 0 }, offsetMm: 3000,
    partType: {
      familyName: "Water unit", typeName: "A", category: "mechanical_equipment",
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1.0.0" },
      geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }],
      connectors: [{ id: "out", label: "Outlet", domain: "pipe", systemKind: kind, endType,
        position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 101.6 }],
    },
  });
  if (!unit.ok) throw new Error(unit.error.message);
  const result = plan(unit.model, {
    type: "route_run", domain: "pipe", idPrefix: "p", levelId: "level", elevationMm: 3000,
    size: { shape: "pipe", nominalMm: 101.6, material: "steel", spec: product },
    system: { id: "sys", kind, name: "Chilled water" }, from: { kind: "part", partId: "unit", connectorId: "out" },
    points: [{ x: 150, y: 0 }, { x: 6000, y: 0 }],
  });
  expect(result.ok ? "connected" : result.error.message).toMatch(fits ? /^connected$/ : /grooved/i);
});
