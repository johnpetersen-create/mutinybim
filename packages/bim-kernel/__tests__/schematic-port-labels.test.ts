// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { composePartSchematic, exampleRooftopUnit, type PartTypeDefinition } from "../src";
import { layoutNote } from "../src/annotation/text-layout";
import { ONE_LINE_TEXT_MM } from "../src/layout/one-line";

function unit(): PartTypeDefinition {
  const base = exampleRooftopUnit();
  const connector = base.connectors[0];
  if (!connector) throw new Error("The rooftop unit should have an air connector.");
  return {
    ...base,
    sections: [{ id: "fan", name: "Fan", role: "component", order: 0 }],
    connectors: ["OA", "RA", "CWS", "HWS", "SA", "EA", "CWR", "HWR"].map((label, i) => ({
      ...connector, label, id: label.toLowerCase(), flowDirection: i < 4 ? "in" : "out",
    })),
  };
}

const options = { center: { x: 50, y: 50 }, nodeId: "unit", title: "AHU-1" };

it.each([true, false])("fits side tags on their own printed rows, internal sections %s", (showInternalSections) => {
  const def = unit();
  const cabinet = composePartSchematic(def, { ...options, showInternalSections });
  const ports = [...cabinet.ports.values()];
  expect(ports).toHaveLength(8);
  for (const side of ["left", "right"]) {
    const row = ports.filter((p) => p.side === side).map((p) => p.point.y).sort((a, b) => a - b);
    expect(row).toHaveLength(4);
    row.forEach((y, i) => {
      expect(y).toBeGreaterThanOrEqual(cabinet.bounds.min.y);
      expect(y).toBeLessThanOrEqual(cabinet.bounds.max.y);
      if (i) expect(y - (row[i - 1] ?? y)).toBeGreaterThanOrEqual(6);
    });
  }
  for (const port of ports) {
    const tag = cabinet.items.find((item) => item.shape === "text" && item.lines[0]?.text === port.label);
    if (tag?.shape !== "text") throw new Error("Missing " + port.label);
    expect(layoutNote([{ runs: [{ text: port.label }] }], { width: tag.widthMm, height: null, size: ONE_LINE_TEXT_MM }).lines).toHaveLength(1);
  }
});

it("respects an authored side connector and a fixed cabinet height", () => {
  const def = unit();
  const cabinet = composePartSchematic({
    ...def, schematic: { mode: "auto", heightMm: 40, ports: [{ connectorId: "cws", side: "left", at: [-12, 15] }] },
  }, options);
  expect(cabinet.heightMm).toBe(40);
  expect(cabinet.ports.get("cws")?.point).toEqual({ x: 38, y: 65 });
});
