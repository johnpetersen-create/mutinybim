/** @jest-environment node */
import { activeClassRegistry, kindRowOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { asStair, type StairForm, type StairRecord, type StairTurn } from "@permitzip/bim-pack-architecture";
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { num, ofType, ref, refs, text } from "./a13a-ifc-support";
import { hostModel } from "./i9-fixtures";

import { representedStairFlights } from "../src/export-score";

const PROJECT = { id: "sample-stair", name: "Sample Stair" };
const TIME = "2026-01-01T00:00:00Z";

function building(form: StairForm = "u_shape", turn: StairTurn = "left", landing = true, north = false): ModelState {
  const m = twoLevels("stair-export");
  m.ok({ type: "create_element", elementId: "stair", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 2000 }, end: north ? { x: 1000, y: 4800 } : { x: 3800, y: 2000 } }, size: { widthMm: 1200 }, values: {
    "architecture.stair_form": form, "architecture.stair_turn": turn, "architecture.risers": 21, "architecture.well_gap_mm": 100,
    ...(landing ? { "architecture.landing_depth_mm": 1200 } : {}),
  } });
  return { ...m.head, elements: { ...m.head.elements,
    L1: { ...m.head.elements.L1, elevationMm: 5000 } as BimElement,
    L2: { ...m.head.elements.L2, elevationMm: 8600 } as BimElement,
  } };
}

function exported(model: ModelState) {
  const out = exportIfc({ model, project: PROJECT, timeStamp: TIME });
  const file = readStep(out.text);
  expect(danglingReferences(file)).toEqual([]);
  expect(out.report.warnings).toEqual([]);
  const stair = ofType(file, "IFCSTAIR")[0];
  if (!stair) throw new Error("no stair in the file");
  return { ...out, file, stair, flights: ofType(file, "IFCSTAIRFLIGHT") };
}

function get(file: StepFile, id: number): ReadEntity {
  const e = file.entities.get(id);
  if (!e) throw new Error(`no entity #${id}`);
  return e;
}

function vector(e: ReadEntity): number[] {
  const a = e.args[0];
  return a?.kind === "list" ? a.items.map((v) => v.kind === "number" ? v.value : NaN) : [];
}

function frame(file: StepFile, flight: ReadEntity) {
  const placement = get(file, ref(flight, 5));
  const axis = get(file, ref(placement, 1));
  return {
    owner: ref(placement, 0),
    origin: vector(get(file, ref(axis, 0))),
    direction: ref(axis, 2) < 0 ? [1, 0, 0] : vector(get(file, ref(axis, 2))),
  };
}

describe("stair form and flight metadata in IFC", () => {
  it.each([
    ["u_shape", "left", "HALF_TURN_STAIR", [3800, 3300], [-1, 0, 0]],
    ["u_shape", "right", "HALF_TURN_STAIR", [3800, 700], [-1, 0, 0]],
    ["l_shape", "left", "QUARTER_TURN_STAIR", [4400, 2600], [0, 1, 0]],
    ["l_shape", "right", "QUARTER_TURN_STAIR", [4400, 1400], [0, -1, 0]],
    ["straight", "left", "TWO_STRAIGHT_RUN_STAIR", [5000, 2000], [1, 0, 0]],
  ] as const)("%s turning %s exports its two placed flights", (form, turn, expectedType, secondStart, secondDirection) => {
    const model = building(form, turn);
    const { file, stair, flights, text: ifc } = exported(model);
    expect(representedStairFlights(file)).toEqual(new Set(flights.map(f => f.id)));
    expect(text(stair, 8)).toBe(expectedType);
    expect(flights).toHaveLength(2);
    expect(flights.map((f) => [num(f, 8), num(f, 9)])).toEqual([[11, 10], [10, 9]]);
    for (const flight of flights) {
      expect(text(flight, 12)).toBe("STRAIGHT");
      expect(num(flight, 10)).toBeCloseTo(3600 / 21, 5);
      expect(num(flight, 11)).toBe(280);
      expect(flight.args[6]?.kind).toBe("null"); // The parent holds the body once.
    }
    const a = frame(file, flights[0]!);
    const b = frame(file, flights[1]!);
    expect(a.owner).toBe(ref(stair, 5));
    expect(b.owner).toBe(ref(stair, 5));
    expect(a.origin).toEqual([1000, 2000, 0]);
    expect(b.origin.slice(0, 2)).toEqual(secondStart);
    expect(b.origin[2]).toBeCloseTo(11 * 3600 / 21, 5);
    b.direction.forEach((v, i) => expect(v).toBeCloseTo(secondDirection[i]!, 6));
    const aggregate = ofType(file, "IFCRELAGGREGATES").filter((r) => ref(r, 4) === stair.id);
    expect(aggregate).toHaveLength(1);
    expect(refs(aggregate[0]!, 5)).toEqual(flights.map((f) => f.id));
    expect(ofType(file, "IFCRELCONTAINEDINSPATIALSTRUCTURE").flatMap((r) => refs(r, 4)).filter((id) => flights.some((f) => f.id === id))).toEqual([]);
    expect(new Set(flights.map((f) => text(f, 0))).size).toBe(2);
    expect(exportIfc({ model, project: PROJECT, timeStamp: TIME }).text).toBe(ifc);
    const product = readIfcSource(ifc, { sourceId: "source", label: "Sample Stair", disciplines: ["architecture"] }).products.find((p) => p.entity === "IfcStair");
    const shape = kindRowOf("architecture.stair")?.solid?.(model.elements.stair!, { elements: model.elements, floorMm: 5000 });
    if (shape?.form !== "prisms") throw new Error("stair has no blocks");
    expect(product?.geometry.extrusions).toHaveLength(shape.blocks.length);
    expect(product?.geometry.unread).toBeNull();
  });

  it("only credits a flight when its parent body matches every tread", () => {
    const { file, stair, flights } = exported(building());
    const first = flights[0]!;
    const changed = (row: ReadEntity, index: number, value: ReadEntity["args"][number]) => {
      const entities = new Map(file.entities);
      entities.set(row.id, { ...row, args: row.args.map((arg, i) => i === index ? value : arg) });
      return representedStairFlights({ ...file, entities });
    };
    expect(changed(stair, 6, { kind: "null" }).size).toBe(0);
    expect(changed(first, 11, { kind: "number", value: 300 })).toEqual(new Set([flights[1]!.id]));
    expect(changed(first, 5, flights[1]!.args[5]!)).not.toContain(first.id);
  });

  it("a rotated U stair puts the returning flight at the landing in the parent's axes", () => {
    const { file, flights } = exported(building("u_shape", "left", true, true));
    expect(flights).toHaveLength(2);
    const a = frame(file, flights[0]!);
    const b = frame(file, flights[1]!);
    expect(a.origin).toEqual([1000, 2000, 0]);
    expect(b.origin.slice(0, 2)).toEqual([-300, 4800]);
    expect(a.direction[0]).toBeCloseTo(0, 6);
    expect(a.direction[1]).toBeCloseTo(1, 6);
    expect(b.direction[0]).toBeCloseTo(0, 6);
    expect(b.direction[1]).toBeCloseTo(-1, 6);
  });

  it("a single straight flight keeps its counts, body and straight-stair import", () => {
    const { file, stair, flights, text: ifc } = exported(building("straight", "left", false));
    expect(text(stair, 8)).toBe("STRAIGHT_RUN_STAIR");
    expect(flights).toHaveLength(1);
    expect([num(flights[0], 8), num(flights[0], 9)]).toEqual([21, 20]);
    expect(frame(file, flights[0]!).origin).toEqual([1000, 2000, 0]);
    const plan = importIfc(ifc, { model: hostModel([{ id: "L1", name: "Level 1", elevationMm: 5000 }, { id: "L2", name: "Level 2", elevationMm: 8600 }]), referenceId: "reference", sourceKey: "v1", sourceId: "version", label: "Sample Stair", disciplines: ["architecture"] });
    expect(plan.records).toHaveLength(1);
    expect(asStair(plan.records[0]!)).toMatchObject({ levelId: "L1", risers: 21, start: { x: 1000, y: 2000 }, widthMm: 1200 });
  });

  it("parameter-form values take precedence over older flat fields", () => {
    const model = building();
    const s = model.elements.stair;
    if (!s || !asStair(s)) throw new Error("no stair in the model");
    const oldFields = { form: "straight", turn: "right" } satisfies Pick<StairRecord, "form" | "turn">;
    const legacy = Object.assign({}, s, oldFields);
    const { stair, flights } = exported({ ...model, elements: { ...model.elements, stair: legacy } });
    expect(text(stair, 8)).toBe("HALF_TURN_STAIR");
    expect(flights).toHaveLength(2);
  });

  it("a custom class mapped to another IFC entity retains its mapping", () => {
    const registry = activeClassRegistry().extend().addClass({ id: "sample.stair", label: "Sample assembly", discipline: "architecture", parent: "arch.stair", source: "library:sample@1", recognize: { elementKinds: ["architecture.stair"] }, ifc: { entity: "IfcBuildingElementProxy", predefinedType: "USERDEFINED", objectType: "Sample assembly" } }).build();
    const model = building();
    const out = exportIfc({ model, project: PROJECT, timeStamp: TIME, registry });
    const file = readStep(out.text);
    expect(ofType(file, "IFCSTAIR")).toHaveLength(0);
    const proxy = ofType(file, "IFCBUILDINGELEMENTPROXY")[0];
    expect(text(proxy, 8)).toBe("USERDEFINED");
    expect(text(proxy, 4)).toBe("Sample assembly");
  });

  it("explicit custom stair mappings, including inherited hints, keep their chosen subtype", () => {
    const registry = activeClassRegistry().extend()
      .addClass({ id: "sample.assembly", label: "Sample assembly", discipline: "architecture", parent: "arch.stair", source: "library:sample@1", ifc: { entity: "IfcStair", predefinedType: "USERDEFINED", objectType: "Sample assembly" } })
      .addClass({ id: "sample.special", label: "Sample special", discipline: "architecture", parent: "sample.assembly", source: "library:sample@1", recognize: { elementKinds: ["architecture.stair"] } }).build();
    const out = exportIfc({ model: building(), project: PROJECT, timeStamp: TIME, registry });
    const stair = ofType(readStep(out.text), "IFCSTAIR")[0];
    expect(text(stair, 8)).toBe("USERDEFINED");
    expect(text(stair, 4)).toBe("Sample assembly");
  });

  it.each([
    ["flight-like suffix", "stair:2"],
    ["first flight's synthetic key", "flight:stair"],
    ["second flight's synthetic key", "additional-flight:2:stair"],
  ])("flights keep their owner when another record id matches a %s", (_case, secondId) => {
    const m = twoLevels("stair-ids");
    for (const id of ["stair", secondId!]) {
      m.ok({ type: "create_element", elementId: id, kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 2800, y: 0 } }, values: { "architecture.stair_form": "u_shape", "architecture.risers": 20 } });
    }
    const { file, flights } = exported(m.head);
    expect(flights).toHaveLength(4);
    expect(new Set(flights.map((f) => text(f, 0))).size).toBe(4);
    const stairs = ofType(file, "IFCSTAIR");
    const aggregated: number[] = [];
    for (const stair of stairs) {
      const parts = ofType(file, "IFCRELAGGREGATES").filter((r) => ref(r, 4) === stair.id).flatMap((r) => refs(r, 5));
      expect(parts).toHaveLength(2);
      expect(parts.every((id) => get(file, id).type === "IFCSTAIRFLIGHT")).toBe(true);
      expect(parts.every((id) => frame(file, get(file, id)).owner === ref(stair, 5))).toBe(true);
      aggregated.push(...parts);
    }
    // Every emitted flight is owned exactly once: none is missing or assigned to both stairs.
    expect(aggregated.sort((a, b) => a - b)).toEqual(flights.map((f) => f.id).sort((a, b) => a - b));
  });

  it("exports unequal two-flight U-stair splits (14 + 9 and 11 + 12) with exact per-flight risers and uniform riser height", () => {
    const m = twoLevels("unequal-u");
    m.ok({
      type: "create_element",
      elementId: "stair-1",
      kind: "architecture.stair",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
      values: { "architecture.stair_form": "u_shape", "architecture.stair_turn": "right", "architecture.risers": 23, "architecture.flight1_risers": 14 },
    });
    const { flights } = exported(m.head);
    expect(flights).toHaveLength(2);
    expect(flights.map((f) => [num(f, 8), num(f, 9)])).toEqual([[14, 13], [9, 8]]);
    expect(num(flights[0]!, 10)).toBeCloseTo(4000 / 23, 3);
    expect(num(flights[1]!, 10)).toBeCloseTo(4000 / 23, 3);

    // Updating architecture.risers and architecture.flight1_risers via set_element_values changes geometry and IFC export.
    m.ok({
      type: "set_element_values",
      elementIds: ["stair-1"],
      values: { "architecture.risers": 23, "architecture.flight1_risers": 11 },
    });
    const updated = exported(m.head);
    expect(updated.flights.map((f) => [num(f, 8), num(f, 9)])).toEqual([[11, 10], [12, 11]]);
  });

});
