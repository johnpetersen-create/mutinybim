/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, formScheduleSupport, FORM_SCHEDULE_POINT, traceFormCell, type FormScheduleDef, type FormScheduleDefinition, type ModelState } from "../src";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";

const model: ModelState = { modelId: "form-sources", revision: asRevision(3), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const def: FormScheduleDefinition = { kind: "zz_sources", template: {
  name: "Sources", title: "SOURCES", header: { fields: [], columns: 1 }, notes: [],
  body: { layout: "rows", columns: [{ heading: "Item", value: "{item}" }, { heading: "Flow", value: "{flow}" }] },
} };

const values: Record<string, { item: string; flow: number }> = { a: { item: "A", flow: 1.23456 }, b: { item: "B", flow: 9.87654 }, c: { item: "C", flow: 5.5 } };
const text = (id: string, field: string) => field === "item" ? values[id]!.item : field === "flow" ? values[id]!.flow.toFixed(2) : "";

const rows = (ids: string[][]) => ids.map((row) => ({ ids: row, value: (path: string) => text(row[0]!, path) }));

function row(change: Partial<FormScheduleDef> = {}): FormScheduleDef {
  return {
    kind: def.kind,
    evaluate: (m, d) => formScheduleSupport.listForm(m, d, rows([["a"], ["b"], ["c"]])),
    sourceOf: (_m, _d, [id = ""], field) => ({ printed: text(id, field), basis: "Typed value", value: field === "flow" ? values[id]!.flow : values[id]!.item,
      unit: field === "flow" ? "gpm" : null, records: [{ id, role: "Item" }], paths: [], snapshot: "sha512:test" }),
    ...change,
  };
}

function trace(form: FormScheduleDef, ids: readonly string[], field: string | null, d = def) {
  const pack = definePack({ id: "zz_sources", name: "Sources", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Test" }, [contribute(FORM_SCHEDULE_POINT, [form])]);
  return withPackSet(PackSet.create([pack]), () => traceFormCell(model, d, { ids, field }));
}

it("names the exact value behind a printed cell, by row identity", () => {
  expect(trace(row(), ["b"], "flow")).toMatchObject({ heading: "Flow", source: { printed: "9.88", value: 9.87654, unit: "gpm", records: [{ id: "b" }] } });
  const swapped = { ...def, template: { ...def.template, body: { layout: "rows" as const, columns: [...def.template.body.columns].reverse() } } };
  expect(trace(row(), ["b"], "flow", swapped)).toMatchObject({ heading: "Flow", source: { printed: "9.88" } });
});

it.each<[string, FormScheduleDef, readonly string[], string | null, RegExp]>([
  ["a kind that can't say", row({ sourceOf: undefined }), ["a"], "flow", /doesn't say/],
  ["a split grid", row({ evaluate: (m, d) => ({ ...formScheduleSupport.listForm(m, d, []), grid: formScheduleSupport.twoColumnList(formScheduleSupport.listGrid(d.template.body.columns, rows([["a"], ["b"], ["c"]]))) }) }), ["a", "c"], "flow", /two halves/],
  ["a column of mixed text", row(), ["a"], null, /one stored field/],
  ["a column the form lacks", row(), ["a"], "pressure", /one stored field/],
  ["a row that left the form", row(), ["z"], "flow", /no longer/],
  ["two rows of one identity", row({ evaluate: (m, d) => formScheduleSupport.listForm(m, d, rows([["a"], ["a"]])) }), ["a"], "flow", /More than one row/],
  ["a source that prints otherwise", row({ sourceOf: () => ({ printed: "1.24", basis: "", value: 1.24, unit: "gpm", records: [], paths: [], snapshot: "sha512:test" }) }), ["a"], "flow", /can't be matched/],
  ["a non-finite value", row({ sourceOf: () => ({ printed: "1.23", basis: "", value: Infinity, unit: "gpm", records: [], paths: [], snapshot: "test" }) }), ["a"], "flow", /inconsistent/],
  ["an unknown unit", row({ sourceOf: () => ({ printed: "1.23", basis: "", value: 1.23456, unit: "bad" as "gpm", records: [], paths: [], snapshot: "test" }) }), ["a"], "flow", /inconsistent/],
  ["wrong display conversion", row({ sourceOf: () => ({ printed: "1.23", basis: "", value: 1.23456, unit: "gpm", shown: { value: 1.23456, unit: "L/s" }, records: [], paths: [], snapshot: "test" }) }), ["a"], "flow", /inconsistent/],
  ["a field the pack doesn't know", row({ sourceOf: () => null }), ["a"], "flow", /can't be matched/],
  ["a pack that refuses", row({ sourceOf: () => { throw Error("STALE pack"); } }), ["a"], "flow", /STALE pack/],
  ["a form with a problem", row({ evaluate: (_m, d) => formScheduleSupport.empty(d, "", "No system") }), ["a"], "flow", /No system/],
])("refuses %s", (_name, form, ids, field, words) => {
  const out = trace(form, ids, field);
  expect("refused" in out && out.refused).toMatch(words);
});

it("reads the add-ons of the model when no one chose a set", () => {
  expect(traceFormCell(model, def, { ids: ["a"], field: "flow" })).toMatchObject({ refused: expect.stringMatching(/doesn't say/) });
});
