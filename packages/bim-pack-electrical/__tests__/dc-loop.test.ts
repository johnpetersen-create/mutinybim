/** @jest-environment node */
import {
  asElementId, canonicalJson, collectBranchElements, completeSum, partConnector, readModelSnapshot,
  PARTS_UNIT_CODES_FEATURE, SERVICES_REGISTRY_FEATURE, segmentAxisLengthMm, withUpgradePolicy, type ModelState,
} from "@permitzip/bim-kernel";
import { fromSI, toSI } from "@permitzip/bim-units";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const dc = "electrical.battery_dc";
const route = {
  type: "route_run", levelId: "lvl-1", domain: "conduit", elevationMm: 300,
  system: { id: "dc", kind: dc, name: "24 V DC" },
  size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" },
} as const;

function fixture() {
  const b = new Building();
  const partType = loadType("DC terminal pair", "electrical_equipment", 2);
  partType.connectors = ["plus", "minus"].map((id) => ({
    id, label: id, domain: "electrical", systemKind: dc, shape: "none",
    position: [0, id === "plus" ? 100 : -100, 300], direction: [0, id === "plus" ? 1 : -1, 0], voltage: { param: "voltage" },
  }));
  partType.instanceParams.push(
    { name: "current_a", label: "Current", kind: "number", unit: "a" },
    { name: "resistance", label: "Conductor resistance per length", kind: "number", unit: "ohm/km" },
  );
  b.ok({
    type: "place_part", partId: "source", typeId: "dc-pair", partType, levelId: "lvl-1",
    position: { x: 0, y: 0 }, values: { voltage: 24, resistance: fromSI(0.05, "ohm/km") },
  });
  b.ok({
    type: "place_part", partId: "load", typeId: "dc-pair", levelId: "lvl-1",
    position: { x: 6000, y: 0 }, values: { voltage: 24, current_a: 0.4 },
  });
  b.ok({
    ...route, idPrefix: "outward", from: { kind: "part", partId: "source", connectorId: "plus" },
    to: { kind: "part", partId: "load", connectorId: "plus" }, points: [{ x: 0, y: 3100 }, { x: 6000, y: 3100 }],
  });
  b.ok({
    ...route, idPrefix: "return", from: { kind: "part", partId: "load", connectorId: "minus" },
    to: { kind: "part", partId: "source", connectorId: "minus" }, points: [{ x: 6000, y: -1100 }, { x: 0, y: -1100 }],
  });
  // Same system, neither end attached. A system-wide sum would count this too.
  b.ok({ ...route, idPrefix: "spare", points: [{ x: 9000, y: 0 }, { x: 9000, y: 18000 }] });
  return b;
}

function leg({ elements }: ModelState, from: string, to: string, connectorId: string) {
  const start = elements[from];
  const seed = start?.kind === "part" && start.links?.[connectorId] ? from : to;
  const branch = collectBranchElements(elements, { partId: asElementId(seed), connectorId });
  const missing = [from, to].filter((id) => !branch.freedParts.some((p) => p.partId === id && p.connectorId === connectorId));
  // One synthetic conductor follows each run's authored axes through the bend
  // vertices. This measures the route, not cut stock or a bend allowance.
  const mm = completeSum(branch.segmentIds.map((id) => {
    const s = elements[id];
    return s?.kind === "run_segment" ? segmentAxisLengthMm(s) : null;
  }));
  return {
    ids: branch.segmentIds, fittings: branch.fittingIds, endpoints: branch.freedParts,
    missing: missing.map((id) => id + "." + connectorId),
    metres: missing.length || branch.freedParts.length !== 2 || mm === null ? null : toSI(mm, "mm"),
  };
}

function measure(model: ModelState) {
  const outward = leg(model, "source", "load", "plus");
  const back = leg(model, "load", "source", "minus");
  const lengthM = completeSum([outward.metres, back.metres]);
  const outwardIds = new Set(outward.ids);
  if (lengthM === null || back.ids.some((id) => outwardIds.has(id))) {
    return { status: "Not proven", missing: [...outward.missing, ...back.missing], loadV: null, dropV: null };
  }
  const { source, load } = model.elements;
  if (source?.kind !== "part" || load?.kind !== "part") throw new Error("Missing DC equipment");
  const type = model.elements[source.typeId];
  if (type?.kind !== "part_type") throw new Error("Missing DC type");
  const supplyV = partConnector(source, type, "plus")?.connector.voltage;
  const currentA = load.values.current_a;
  const resistance = source.values.resistance;
  if (supplyV === undefined || typeof currentA !== "number" || typeof resistance !== "number") throw new Error("Missing DC declarations");
  const dropV = currentA * (lengthM * toSI(resistance, "ohm/km"));
  return { outward, back, dropV, loadV: supplyV - dropV };
}

test("a 24 V DC loop follows the connected leads through a return edit, deletion and reopen", () => {
  withUpgradePolicy((feature) => feature === SERVICES_REGISTRY_FEATURE || feature === PARTS_UNIT_CODES_FEATURE, () => {
    const b = fixture();
    function check(expected: object) {
      expect(measure(b.head)).toEqual(expected);
      const snapshot = canonicalJson(b.head);
      b.head = readModelSnapshot(snapshot, "24 V DC loop");
      expect(canonicalJson(b.head)).toBe(snapshot);
      b.valid();
      expect(measure(b.head)).toEqual(expected);
      const spare = b.el("spare-s1");
      expect(spare).toMatchObject({ kind: "run_segment", systemId: "dc" });
      if (spare.kind === "run_segment") {
        expect(spare.links).toEqual({});
        expect(segmentAxisLengthMm(spare)).toBe(18000);
      }
    }

    const outward = {
      ids: ["outward-s1", "outward-s2", "outward-s3"], fittings: ["outward-f1", "outward-f2"], metres: 12, missing: [],
      endpoints: [{ partId: "source", connectorId: "plus" }, { partId: "load", connectorId: "plus" }],
    };
    const back = {
      ids: ["return-s1", "return-s2", "return-s3"], fittings: ["return-f1", "return-f2"], metres: 8, missing: [],
      endpoints: [{ partId: "load", connectorId: "minus" }, { partId: "source", connectorId: "minus" }],
    };
    check({ outward, back, dropV: 0.4, loadV: 23.6 });
    const outwardGeometry = () => canonicalJson([...outward.ids, ...outward.fittings].map((id) => b.el(id)));
    const before = outwardGeometry();
    b.ok({ type: "drag_run", elementId: "return-s2", delta: { x: 0, y: -5000, z: 0 } });
    const extended = { outward, back: { ...back, metres: 18 }, dropV: expect.closeTo(0.6, 12), loadV: 23.4 };
    check(extended);
    expect(outwardGeometry()).toBe(before);

    // Opening either terminal leaves the same geometry. Undo uses the fixture’s live history.
    for (const elementId of ["source", "load"]) {
      const cut = b.ok({ type: "disconnect_run", elementId, port: "minus" });
      check({ status: "Not proven", missing: [elementId + ".minus"], loadV: null, dropV: null });
      b.ok({ type: "undo", revision: cut.revision });
      check(extended);
    }

    const ids = collectBranchElements(b.head.elements, { partId: asElementId("load"), connectorId: "minus" }).elementIds;
    expect(ids).toEqual([...back.ids, ...back.fittings]);
    b.ok({ type: "delete_elements", ids: [...ids], policy: "disconnect" });
    check({ status: "Not proven", missing: ["load.minus", "source.minus"], loadV: null, dropV: null });
    expect(leg(b.head, "source", "load", "plus")).toEqual(outward);
    for (const id of ids) expect(b.head.elements[id]).toBeUndefined();
  });
});
