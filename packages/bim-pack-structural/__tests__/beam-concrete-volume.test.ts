/**
 * @jest-environment node
 *
 * Concrete volume of beams drawn as plain beams (no steel or precast class),
 * the way a construction set often draws precast and cast-in-place framing:
 *
 * - A plain beam that names a catalogue section (its type's `struct.section`
 *   "IT42/24") is measured by that section's area, not by the width × depth
 *   box drawn around it (`struct.beam_named_section`).
 * - A plain beam with a stated size and no catalogue section is the kernel's
 *   rectangle: width × vertical depth × plan length (`kernel.beam`).
 * - A plain beam that states no size and names no section has no volume:
 *   a blank cell, never zero and never the 200 × 400 mm drawing placeholder.
 * - `qto.volume` on a `struct.beam` schedule reads those values and totals
 *   them, and each row says what it was measured from.
 *
 * Hand checks (inches): IT42/24 is a 24 × 42 web plus two 6 × 12 ledges,
 * 24 × 42 + 2 × 72 = 1,152 in²; its 32 × 42 in. box is 1,344 in².
 */
import { evaluateScheduleV2, fieldProviderRegistry, measureElement, measureRuleFor, takeoffTotals, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import { to } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { precastSectionById, sectionById } from "../src";

const IN = 25.4;
const FT = 304.8;
const M3_PER_YD3 = 0.764554857984;

function framing() {
  const m = twoLevels("plain-beams");
  // An inverted tee drawn as a plain beam: its type names the section, its size is the box around it.
  m.ok({ type: "create_element_type", typeId: "pc.it-web", name: "Inverted tee IT42/24", forKinds: ["beam"], size: { widthMm: 32 * IN, depthMm: 42 * IN }, values: { "struct.section": "IT42/24" } });
  m.ok({ type: "create_element", elementId: "it1", levelId: "L2", kind: "beam", typeId: "pc.it-web", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 36 * FT, y: 0 } }, values: { mark: "IT-1" } });
  // Cast-in-place beams: a stated size, no catalogue section.
  m.ok({ type: "create_element_type", typeId: "cip-18x30", name: "Cast-in-place beam 18 × 30", forKinds: ["beam"], size: { widthMm: 18 * IN, depthMm: 30 * IN } });
  m.ok({ type: "create_element", elementId: "cb1", levelId: "L2", kind: "beam", typeId: "cip-18x30", placement: { kind: "line", start: { x: 0, y: 30 * FT }, end: { x: 24 * FT, y: 30 * FT } }, values: { mark: "CB-1" } });
  m.ok({ type: "create_element", elementId: "cb2", levelId: "L2", kind: "beam", placement: { kind: "line", start: { x: 0, y: 40 * FT }, end: { x: 20 * FT, y: 40 * FT } }, size: { widthMm: 14 * IN, depthMm: 24 * IN }, values: { mark: "CB-2" } });
  // A steel shape named only by its section name, no class and no size.
  m.ok({ type: "create_element", elementId: "wf1", levelId: "L2", kind: "beam", label: "W18x35", placement: { kind: "line", start: { x: 0, y: 50 * FT }, end: { x: 20 * FT, y: 50 * FT } }, values: { "struct.section": "W18x35", mark: "B-1" } });
  // Nothing stated: drawn at the placeholder size, measured as length and count only.
  m.ok({ type: "create_element", elementId: "bare", levelId: "L2", kind: "beam", placement: { kind: "line", start: { x: 0, y: 60 * FT }, end: { x: 20 * FT, y: 60 * FT } }, values: { mark: "B-2" } });
  return m;
}

const SCHEDULE: ScheduleDefinitionV2 = {
  name: "BEAM CONCRETE TAKEOFF",
  source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "qto.length", kind: "field", path: "qto.length", heading: "LENGTH" },
    { id: "qto.volume", kind: "field", path: "qto.volume", heading: "CONCRETE", unit: "yd3", total: true },
    { id: "qto.measured_from", kind: "field", path: "qto.measured_from", heading: "MEASURED FROM" },
  ],
  filters: [],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: true,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

describe("plain beams' concrete volume", () => {
  it("measures a plain beam that names a catalogue section by that section, not its box", () => {
    const { elements } = framing().head;
    const it1 = elements["it1"]!;
    expect(measureRuleFor(elements, it1)?.id).toBe("struct.beam_named_section");
    const it = precastSectionById("IT42/24")!;
    expect(to(it.area, "in2")).toBeCloseTo(24 * 42 + 2 * 6 * 12, 6);
    const v = measureElement(elements, it1)!.values["qto.volume"]!;
    expect(v).toBeCloseTo(to(it.area, "m2") * 36 * FT * 1e-3, 9);
    // 1,152 in² × 36 ft = 288 ft³ = 10.67 yd³, where the 32 × 42 in. box would give 12.44 yd³.
    expect(v / M3_PER_YD3).toBeCloseTo((1152 / 144) * 36 / 27, 6);
    expect(v).toBeLessThan(0.8128 * 1.0668 * 36 * FT * 1e-3);
  });

  it("measures a steel shape named only by its section by the AISC area, as its class would", () => {
    const { elements } = framing().head;
    const w = sectionById("W18x35")!;
    expect(measureRuleFor(elements, elements["wf1"]!)?.id).toBe("struct.beam_named_section");
    expect(measureElement(elements, elements["wf1"]!)!.values["qto.volume"]).toBeCloseTo(to(w.area, "m2") * 20 * FT * 1e-3, 9);
  });

  it("measures a cast-in-place beam as its stated rectangle, and gives an unsized beam no volume", () => {
    const { elements } = framing().head;
    expect(measureRuleFor(elements, elements["cb1"]!)?.id).toBe("kernel.beam");
    expect(measureElement(elements, elements["cb1"]!)!.values["qto.volume"]).toBeCloseTo(18 * IN * 30 * IN * 24 * FT * 1e-9, 9);
    expect(measureElement(elements, elements["cb2"]!)!.values["qto.volume"]).toBeCloseTo(14 * IN * 24 * IN * 20 * FT * 1e-9, 9);
    expect(measureRuleFor(elements, elements["bare"]!)?.id).toBe("kernel.beam");
    const bare = measureElement(elements, elements["bare"]!)!.values;
    expect(bare["qto.volume"]).toBeUndefined();
    expect(bare["qto.length"]).toBeCloseTo(20 * FT * 1e-3, 9);
  });

  it("a struct.beam schedule reads qto.volume per row, leaves the unsized beam blank and totals the rest", () => {
    const model = framing().head;
    const rows = buildRowSet(model, SCHEDULE, { viewId: "beam-concrete", revision: model.revision, registry: fieldProviderRegistry() });
    expect(rows.columns[2]).toMatchObject({ valueType: "quantity", quantityKind: "volume", unit: "yd3" });
    // A quantity cell with no value is NaN in the row set, an empty cell on the sheet.
    const volume = new Map(rows.elementIds.map((id, i) => {
      const v = rows.values.get("qto.volume")?.values[i];
      return [id, typeof v === "number" && !Number.isNaN(v) ? v : null];
    }));
    const from = new Map(rows.elementIds.map((id, i) => [id, rows.values.get("qto.measured_from")?.values[i] ?? null]));
    expect([...volume.keys()].sort()).toEqual(["bare", "cb1", "cb2", "it1", "wf1"]);
    expect(volume.get("bare")).toBeNull();
    // The cells hold the takeoff's own SI values; the column shows them in yd³.
    for (const id of ["cb1", "cb2", "it1", "wf1"]) expect(volume.get(id)).toBeCloseTo(measureElement(model.elements, model.elements[id]!)!.values["qto.volume"]!, 9);
    expect(String(from.get("cb1"))).toContain("Volume: width × vertical depth × plan length");
    expect(String(from.get("it1"))).toContain("Volume: section area × length");
    expect(String(from.get("bare"))).not.toContain("Volume");

    const result = evaluateScheduleV2(rows, SCHEDULE);
    expect(result.elementIds.flat().sort()).toEqual(["bare", "cb1", "cb2", "it1", "wf1"]);
    const expected = ["cb1", "cb2", "it1", "wf1"].reduce((s, id) => s + (measureElement(model.elements, model.elements[id]!)!.values["qto.volume"] ?? 0), 0);
    const takeoff = takeoffTotals(model.elements).filter((t) => t.classId === "struct.beam" && t.measure.key === "qto.volume").reduce((s, t) => s + t.value, 0);
    expect(takeoff).toBeCloseTo(expected, 9);
  });
});
