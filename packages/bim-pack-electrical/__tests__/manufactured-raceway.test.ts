/** @jest-environment node */
import {
  canonicalJson, connectorAccepts, DEFAULT_SETTINGS, partConnector, planCommit, resolveConnectors, resolveField,
  withUpgradePolicy, type Changeset, type Command, type ModelState, type RunSize,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import {
  CONNECTED_LOAD_ONLY, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, electricalCheck, powerPickable, racewayProductDefinition, uncircuitedLoads, type RacewayProduct,
} from "@permitzip/bim-pack-electrical";

// Synthetic fixtures exercise the drawing and routing contract. These are not catalog records.
const sample = {
  maker: "Synthetic", catalog: "test", source: "Synthetic test drawing, revision A, page 2",
  conduitType: "emt", tradeInches: 0.75, outsideDiameterMm: 23.42, internalAreaMm2: 343,
} as const;
type Body = Exclude<RacewayProduct, { kind: "sweep" }>;
function body(kind: Body["kind"], ...faces: Body["hubs"][number]["face"][]): Body {
  return {
    ...sample, kind, widthMm: 48, lengthMm: 160, depthMm: 55,
    hubs: faces.map((face) => ({ face, offsetMm: [0, 0], diameterMm: 30, projectionMm: 20 })),
  };
}
const sweep = { ...sample, kind: "sweep", radiusMm: 157, angleDeg: 90, inletStraightMm: 30, outletStraightMm: 50 } as const;
const size: RunSize = { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" };

it("offers the same validated body and sweep to scripts without reading or editing a model", () => {
  const read = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.raceway_product");
  expect(read).toBeDefined();
  const model: ModelState = { modelId: "products", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const ll = body("LL", "top", "left");
  for (const record of [ll, sweep]) {
    expect(read?.run(model, record)).toEqual(racewayProductDefinition(record));
  }
  expect(read?.run(model, { ...sweep, source: "" })).toMatchObject({ refused: expect.any(String) });
  expect(read?.run(model, { ...sweep, radiusMm: 9 })).toEqual({ refused: expect.stringContaining("radius") });
  expect(read?.run(model, { ...ll, extraHub: true })).toMatchObject({ refused: expect.any(String) });
  expect(read?.run(model, body("LL", "top", "right"))).toEqual({ refused: expect.stringContaining("left") });
  expect(model.elements).toEqual({});
});

it("preserves the view facing the cover, hub offsets, material and separate pull point documentation", () => {
  for (const [record, port] of [
    [body("LL", "top", "left"), [-44, 0, 0]],
    [body("LR", "top", "right"), [44, 0, 0]],
    [body("LB", "top", "back"), [0, 0, -47.5]],
    [body("C", "top", "bottom"), [0, -100, 0]],
    [body("T", "top", "bottom", "left"), [0, -100, 0]],
  ] as const) {
    record.hubs[0]!.offsetMm = [2, 4];
    const definition = racewayProductDefinition(record);
    const ports = resolveConnectors(definition, {});
    expect(ports).toHaveLength(record.kind === "T" ? 3 : 2);
    expect(ports[0]?.position).toEqual([2, 100, 4]);
    expect(ports[1]?.position).toEqual(port);
    expect(ports[0]?.values?.["electrical.pull_point_source"]).toBeUndefined();
    expect(connectorAccepts(ports[0]!, size)).toBe(true);
    expect(connectorAccepts(ports[0]!, { ...size, conduitType: "pvc" })).toBe(false);
  }
  const documented = racewayProductDefinition({ ...body("C", "top", "bottom"), pullPointSource: "Test access detail 12" });
  expect(documented.connectors[0]?.values?.["electrical.pull_point_source"]).toBe("Test access detail 12");
});

it("rejects an unverified shape, a bad fit and unsupported size without substituting nominal data", () => {
  for (const bad of [
    { ...sweep, source: " " }, { ...sweep, radiusMm: 9 }, { ...sweep, angleDeg: 105 },
    { ...sweep, tradeInches: 0.751 }, { ...sweep, tradeInches: 6 }, { ...sweep, conduitType: "ser" as const },
    { ...sweep, internalAreaMm2: 500 }, { ...sweep, outletStraightMm: -1 },
    body("LL", "top", "right"), body("LR", "right", "right"), body("T", "top", "bottom"),
    { ...body("LB", "top", "back"), widthMm: 20 },
  ]) expect(() => racewayProductDefinition(bad)).toThrow();
});

it("checks hub envelopes against standard diameters without treating an upper bound as a measured size", () => {
  const ll = body("LL", "top", "left");
  const small = {
    ...ll, outsideDiameterMm: 19.5, internalAreaMm2: 200,
    hubs: ll.hubs.map((hub) => ({ ...hub, diameterMm: hub.face === "left" ? 20 : 30 })),
  };
  // The supplied OD fits inside 20 mm, but the same 3/4-inch EMT drawn by the router cannot.
  expect(() => racewayProductDefinition(small)).toThrow(/left hub.*standard outside diameter for 3\/4" EMT/);
  const atDiameter = (diameterMm: number) => racewayProductDefinition({
    ...small, hubs: small.hubs.map((hub) => hub.face === "left" ? { ...hub, diameterMm } : hub),
  });
  expect(() => atDiameter(23.418)).toThrow(/left hub/);
  expect(() => atDiameter(23.419)).not.toThrow();
  expect(() => racewayProductDefinition({ ...small, conduitType: "fmc" })).not.toThrow();
  expect(() => racewayProductDefinition({ ...small, conduitType: "imc" })).not.toThrow();
  // A supplied diameter above the standard must still fit the actual hub.
  expect(() => racewayProductDefinition({ ...ll, outsideDiameterMm: 31 })).toThrow(/hub does not fit/);
});

it("connects a reversed sweep, refuses wrong material and size, reads quantities after reopen and undoes the joined run", () => {
  const set = PackSet.create(FIRST_PARTY_ADDONS);
  let model: ModelState = { modelId: "products", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const log: Changeset[] = [];
  let n = 0;
  function edit(command: Command, refusal?: RegExp) {
    const result = withPackSet(set, () => withUpgradePolicy(() => true, () => planCommit(model, [], {
      idempotencyKey: "p-" + ++n, baseRevision: model.revision, actor: { id: "eng", name: "Engineer", kind: "human" }, command,
    }, () => "2026-12-16T00:00:00Z", log)));
    if (refusal) {
      if (result.ok) throw new Error("Expected a refused edit");
      expect(result.error.message).toMatch(refusal);
      return;
    }
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
    log.push(result.changeset);
  }
  edit({ type: "create_level", levelId: "level", name: "Level 1", elevationMm: 0 });
  edit({ type: "save_part_types", types: [
    { typeId: "type-ll", definition: racewayProductDefinition(body("LL", "top", "left")) },
    { typeId: "type-bend", definition: racewayProductDefinition(sweep) },
  ] });
  edit({ type: "place_part", partId: "ll", typeId: "type-ll",
    levelId: "level", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "LL-1" });
  edit({ type: "place_part", partId: "bend", typeId: "type-bend",
    levelId: "level", position: { x: -1500, y: 0 }, rotationDeg: 180, offsetMm: 1000, mark: "SW-1" });
  const route: Extract<Command, { type: "route_run" }> = {
    type: "route_run", domain: "conduit", idPrefix: "wire", levelId: "level", system: { kind: "power", name: "Power", id: "power" },
    elevationMm: 1000, size, points: [], from: { kind: "part", partId: "ll", connectorId: "left" },
    to: { kind: "part", partId: "bend", connectorId: "inlet" },
  };
  edit({ ...route, size: { shape: "conduit", conduitType: "pvc", tradeSizeMm: 19.05 } }, /requires EMT/);
  edit({ ...route, size: { shape: "conduit", conduitType: "emt", tradeSizeMm: 25.4 } }, /size|transition|fit/);
  edit(route);
  edit({ type: "resize_stretch", segmentIds: ["wire-s1"], idPrefix: "resize",
    size: { shape: "conduit", conduitType: "pvc", tradeSizeMm: 19.05 } }, /requires EMT.*PVC/);
  const reopened: ModelState = JSON.parse(canonicalJson(model));
  const e = reopened.elements;
  const type = e["type-bend"], bend = e.bend, ll = e.ll;
  if (type?.kind !== "part_type" || bend?.kind !== "part" || ll?.kind !== "part") throw new Error("Missing placed product");
  expect(partConnector(bend, type, "outlet")?.position).toEqual({ x: -1687, y: -207, z: 1000 });
  expect(powerPickable(e, bend)).toBe(false);
  expect(powerPickable(e, ll)).toBe(false);
  expect(uncircuitedLoads(reopened)).toEqual([]);
  const checks = electricalCheck(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), reopened);
  expect(checks.some((item) => item.kind === "uncircuited")).toBe(false);
  expect(bend.links?.inlet?.elementId).toBeDefined();
  expect(bend.links?.inlet?.elementId).toBe(ll.links?.left?.elementId);
  expect(type.definition.source).toEqual({ kind: "cut_sheet", fileName: sweep.source });
  expect(resolveField(e, "bend", "param.internal_area").value).toBe(343);
  expect(resolveField(e, "ll", "param.outside_diameter").value).toBe(23.42);
  edit({ type: "undo", revision: reopened.revision });
  expect(Object.values(model.elements).filter((v) => v.kind === "run_segment")).toHaveLength(0);
  expect(model.elements.ll?.kind === "part" && model.elements.ll.links?.left).toBeUndefined();
});
