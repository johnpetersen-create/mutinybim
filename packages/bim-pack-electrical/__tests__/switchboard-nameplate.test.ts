/** @jest-environment node */
import { asElementId, evaluateDiagram, noteText, resolveField, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { distributionOf, electricalDiagramGraph, oneLineSpecFromModel, panelSchedule } from "@permitzip/bim-pack-electrical";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function board(familyName: string, typeValues: PartTypeDefinition["typeValues"]) {
  const b = new Building();
  b.ok({
    type: "place_part", partId: "gear", typeId: "type-gear", levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "SW-A",
    partType: {
      familyName, typeName: "Service section", category: "electrical_equipment",
      typeParams: [
        { name: "voltage", label: "Voltage", kind: "number", unit: "v" },
        { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] },
        { name: "wires", label: "Wires", kind: "number", unit: "count" },
        { name: "voltage_system", label: "System", kind: "text" },
        { name: "one_line_kind", label: "Symbol", kind: "text" },
      ],
      typeValues, instanceParams: [], connectors: [], tagFields: ["mark"],
      geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 300, 600] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [600, 300] }],
      source: { kind: "builtin", libraryVersion: "test" },
    },
  });
  return b;
}

const nameplate = { voltage: 4160, phases: "3", wires: 3 };

it.each(["Switchgear", "Switchboard"])("shows an explicit %s nameplate without enabling circuit design", (family) => {
  const b = board(family, nameplate);
  const elements = b.head.elements;
  const part = b.el("gear");
  if (part.kind !== "part") throw new Error("Missing board");
  expect(distributionOf(elements, part)).toBeNull();
  expect(panelSchedule(elements, part.id)).toBeNull();
  expect(electricalDiagramGraph(elements).roots[0]).toMatchObject({ kind: "switchboard", labelKind: "bus", children: [] });
  expect(oneLineSpecFromModel(b.head).kindsFromNames).toEqual([{ name: "SW-A", kind: "switchboard" }]);
  expect(resolveField(elements, part.id, "phases_wires").text).toBe("3PH 3W");
  for (const kind of ["one_line", "electrical_riser"] as const) {
    const drawing = evaluateDiagram(elements, { id: asElementId("view"), props: { diagram: { kind, hints: {} } } }, "imperial")!;
    const text = drawing.items.flatMap((item) => item.note ? [noteText(item.note.paragraphs)] : []).join(" ");
    expect(text).toMatch(/4160V\s+3PH\s+3W/);
    expect(text).not.toMatch(/UTILITY|MLO|MCB|BREAKER/);
  }
  b.place("panel", "panel480");
  expect(b.refused({ type: "create_service_link", linkId: "invalid", sourceId: "gear", members: [{ elementId: "panel" }] })).toMatch(/source|feed|voltage/i);
});

it("leaves a written system intact and respects a symbol override", () => {
  const b = board("Switchgear", { voltage_system: "4.16 kV 3PH 3W", one_line_kind: "equipment" });
  const root = electricalDiagramGraph(b.head.elements).roots[0]!;
  expect(root.kind).toBe("equipment");
  expect(root.lines.map((line) => line.text)).toContain("4.16 kV 3PH 3W");
});

it("does not invent missing wire counts or classify unrelated equipment by voltage", () => {
  expect(resolveField(board("Switchgear", { voltage: 4160, phases: "3" }).head.elements, "gear", "phases_wires").text).toBe("");
  expect(electricalDiagramGraph(board("Cabinet", nameplate).head.elements).roots[0]?.kind).toBe("equipment");
});

it("recognizes switchgear explicitly marked on a generic cabinet", () => {
  const b = board("Cabinet", { ...nameplate, one_line_kind: "switchgear" });
  const root = electricalDiagramGraph(b.head.elements).roots[0]!;
  expect(root.kind).toBe("switchboard");
  expect(root.lines.map((line) => line.text)).toContain("4160V 3PH 3W");
});

it.each([["1", 2, "1PH 2W"], ["1", 3, "1PH 3W"], ["3", 4, "3PH 4W"], ["3", 2, ""], ["1", 4, ""]] as const)(
  "prints a recorded %s phase %i wire nameplate only for a supported pair", (phases, wires, expected) => {
    const b = board("Switchgear", { voltage: 4160, phases, wires });
    expect(resolveField(b.head.elements, "gear", "phases_wires").text).toBe(expected);
    expect(panelSchedule(b.head.elements, "gear")).toBeNull();
  },
);
