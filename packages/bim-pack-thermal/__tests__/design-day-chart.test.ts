// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { analysisResultOf, asElementId, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { DESIGN_DAY_SOURCE, designDayImport } from "../src";

const core = { version: 1, authoredRev: {} };
const device = { ...core, kind: "part", levelId: "level", values: {}, position: { x: 1000, y: 1000 }, rotation: 0 };
const definition = { familyName: "Demo equipment", typeName: "Example", category: "mechanical_equipment", geometry: [], symbol: [], tagFields: [], connectors: [], instanceParams: [], typeParams: [], typeValues: {} };
const fixture = { modelId: "demo", revision: 1, settings: {}, connections: [], elements: {
  level: { ...core, id: "level", kind: "level", name: "Level", elevationMm: 0, buildingStory: true },
  fan: { ...device, id: "fan", typeId: "motor" }, motor: { ...core, id: "motor", kind: "part_type", definition },
  panel: { ...device, id: "panel", typeId: "relay" }, relay: { ...core, id: "relay", kind: "part_type", definition },
  step: { ...core, id: "step", kind: "sequence_step", title: "Enable" },
} } as unknown as ModelState;
const csv = ["Date/Time,FAN:Fan Electricity Rate [W](TimeStep)", ...Array.from({ length: 96 }, (_, i) => {
  const pad = (n: number) => String(n).padStart(2, "0");
  const mins = (i + 1) * 15;
  return ` 08/08  ${pad(Math.floor(mins / 60))}:${pad(mins % 60)}:00,${i}E+1`;
})].join("\r\n") + "\r\n";
const spec = { equipmentId: "fan", controllerId: "panel", sequenceId: "step", seriesId: "summer",
  engineVersion: "26.1", ranAt: "2026-08-01T12:00:00Z", runId: "example", csv };

function save(model: ModelState, input = spec) {
  const { command, data } = designDayImport(model, input, []);
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw Error(r.error.message);
  const read = (m: ModelState) => {
    const result = DESIGN_DAY_SOURCE.read(m, data.params);
    if ("refused" in result) throw Error(result.refused);
    return result;
  };
  return { model: r.model, read, data, record: analysisResultOf(r.model.elements, command.subjectId, command.analysis) };
}

it("refreshes only the saved result, retains conversions, provenance and watches the sequence", () => {
  const first = save(fixture);
  const before = first.read(first.model);
  expect(before.columns[0]?.values.values[0]).toBe(900);
  expect(before.columns[0]?.values.values[95]).toBe(86400);
  expect(before.columns[1]?.values.values).toHaveLength(96);
  expect(before.columns[1]?.values.values[95]).toBe(950);
  expect(before.elementIds?.[0]).toBe("fan");
  expect(before.status.kind).toBe("saved");
  expect(before.reads.ids).toEqual(expect.arrayContaining(["fan", "panel", "step", "motor", "relay"]));
  const next = save(first.model, { ...spec, runId: "refresh", csv: csv.replace("95E+1", "7.5") });
  expect(next.data).toEqual(first.data);
  expect(() => save(next.model, { ...spec, ranAt: "2026-07-31T12:00:00Z" })).toThrow(/newer run/);
  expect(Object.keys(next.model.elements)).toEqual(Object.keys(first.model.elements));
  const after = first.read(next.model);
  expect(after.columns[1]?.values.values[95]).toBe(7.5);
  expect(after.notes?.join(" ")).toMatch(/refresh/);
  expect(next.record?.notes.join(" ")).toMatch(/sha256:/);
  expect(next.record?.notes[1]).not.toBe(first.record?.notes[1]);
  expect(after.notes?.join(" ")).not.toMatch(/sha256:/);
  const changed = { ...next.model, elements: { ...next.model.elements, step: { ...next.model.elements[asElementId("step")], title: "Disable" } } } as unknown as ModelState;
  expect(first.read(changed).status.kind).toBe("out_of_date");
  expect(first.read(next.model).status.kind).toBe("saved");
  expect(() => save(next.model, { ...spec, csv: csv.replace("FAN:", "OTHER:") })).toThrow(/series/i);
  expect(() => save(next.model, { ...spec, csv: csv.replace("[W]", "[C]") })).toThrow(/series/i);
});

it.each([csv.slice(0, -30), csv + csv, csv.replace("00:30", "00:15"), csv.replace("08/08", "08/09"),
  csv.replaceAll("08/08", "02/31"), csv.replace("0E+1", ""), csv.replace("0E+1", "1e800"),
  csv.replace("0E+1", "0xff"), csv.replace("[W]", "[unknown]"), csv.replace("TimeStep", "Hourly"),
])("rejects an invalid extract %# without writing any results", bad => {
  expect(() => save(fixture, { ...spec, csv: bad })).toThrow();
});

it.each([["C", 283.15], ["m3/s", 10], ["%", 0.1], ["", 10]] as const)("converts [%s] to chart SI values", (unit, value) => {
  const variable = csv.replace("Fan Electricity Rate [W]", `Demo output [${unit}]`);
  const day = save(fixture, { ...spec, csv: variable });
  expect(day.read(day.model).columns[1]?.values.values[1]).toBeCloseTo(value);
});

it("keeps a second day separate and refuses a damaged saved result", () => {
  const first = save(fixture);
  const winter = save(first.model, { ...spec, seriesId: "winter", csv: csv.replaceAll("08/08", "01/01").replace("95E+1", "52") });
  expect(first.read(winter.model).columns[1]?.values.values[95]).toBe(950);
  expect(winter.read(winter.model).columns[1]?.values.values[95]).toBe(52);
  const saved = winter.record;
  if (!saved) throw Error("No saved day");
  const bad = { ...saved, values: saved.values.map((v, i) => i ? v : { ...v, key: "30" }) };
  const changed = { ...winter.model, elements: { ...winter.model.elements, [saved.id]: bad } } as unknown as ModelState;
  expect(() => winter.read(changed)).toThrow(/missing/i);
});
