// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { nativeFirstSourceWarnings } from "../src/native-first-check";

const kit = 'import { documents as d, cost as q, drafting } from "@permitzip/bim-script";';
const detail = [
  'ctx.edit({type: "create_view", viewType: "detail", name: "Schedule and one-line"});',
  'for (const id of ids) inspect(id);',
  'drafting.note(ctx, { view, text: "Typical" });',
].join("\n");
const warnings = (call: string, imports = kit) =>
  nativeFirstSourceWarnings([imports, detail, call].join("\n")).map((w) => w.code);

it("accepts an aliased schedule and live diagram alongside a note and an unrelated loop", () => {
  expect(warnings("d.schedule(ctx, options); d.oneLine(ctx, options);")).toEqual([]);
  expect(warnings("docs . formSchedule(ctx, options); docs.diagram(ctx, options);",
    "import {\n documents /* native */ as docs,\n drafting,\n} from '@permitzip/bim-script';")).toEqual([]);
});

it.each(["d.schedule", "d.staticTable", "d.placeLegend", "d.placeSpecSheet", "q.takeoff", "q.price"])(
  "%s clears only the table advisory", (method) => {
    expect(warnings(method + "(ctx, options);")).toEqual(["hand_drawn_schematic"]);
  },
);

it("a diagram alone keeps the table warning on the original note line", () => {
  const source = [kit, detail, "d.diagram(ctx, options);"].join("\n");
  expect(nativeFirstSourceWarnings(source)).toMatchObject([{ code: "hand_drawn_schedule_or_table", line: 4 }]);
});

it.each([
  [kit, "d.note(ctx, view, note);"],
  [kit, "d.schedule; d.diagram;"],
  [kit, "other.d.schedule(ctx); other.d.diagram(ctx);"],
  [kit, "other. d.schedule(ctx); other. /* comment */ d.diagram(ctx);"],
  [kit, "other?.\n q.takeoff(ctx); other .\n d.oneLine(ctx);"],
  [kit, "q.schedule(ctx); d.price(ctx); q.oneLine(ctx);"],
  [kit, 'const label = "d.schedule(ctx)"; /* d.oneLine(ctx) */'],
  ['import { documents as d } from "unrelated";', "d.schedule(ctx); d.diagram(ctx);"],
  ['import { type documents as d } from "@permitzip/bim-script";', "d.schedule(ctx); d.diagram(ctx);"],
  ['import type { documents as d } from "@permitzip/bim-script";', "d.schedule(ctx); d.diagram(ctx);"],
  ["// " + kit, "d.schedule(ctx); d.diagram(ctx);"],
  ["", "d.schedule(ctx); d.diagram(ctx);"],
])("keeps both warnings without native kit calls (%s, %s)", (imports, call) => {
  expect(warnings(call, imports)).toEqual(["hand_drawn_schematic", "hand_drawn_schedule_or_table"]);
});

it("still recognizes a direct call after a qualified one on the same line", () => {
  expect(warnings("other. d.schedule(ctx); d /* note */ . oneLine(ctx);")).toEqual(["hand_drawn_schedule_or_table"]);
});

it("accepts separate imports without muting a manually drawn electrical symbol", () => {
  const imports = 'import { documents as $doc } from "@permitzip/bim-script"; import { cost as c } from "@permitzip/bim-script";';
  const native = "$doc.oneLine(ctx, options); c.takeoff(ctx);";
  expect(warnings(native, imports)).toEqual([]);
  expect(warnings(native + 'drafting.component(ctx, { symbolId: "elec_bus" });', imports)).toEqual(["hand_drawn_schematic"]);
});

it("accepts a live form schedule beside prose notes on separate sheets", () => {
  const source = [
    'import { documents, drafting, units } from "@permitzip/bim-script";',
    'const d = documents;',
    'const schedule = (kind: string) => d.formSchedule(ctx, { kind, name: "Test" });',
    'const note = (view: string) => drafting.note(ctx, { view, at: { x: units.mm(30), y: units.mm(80) }, text: "See schedule for details." });',
    'for (const sheet of sheets) note(sheet);',
    'schedule("feeder");',
  ].join("\n");
  expect(nativeFirstSourceWarnings(source)).toEqual([]);
  expect(nativeFirstSourceWarnings(source.replace("d.formSchedule", "other.formSchedule"))).toMatchObject([
    { code: "hand_drawn_schedule_or_table", line: 4 },
  ]);
});

it("keeps the two advisories independent for const aliases of kit imports", () => {
  expect(warnings("const docs = d; docs.diagram(ctx);")).toEqual(["hand_drawn_schedule_or_table"]);
  expect(warnings("const costs = q; costs.price(ctx);")).toEqual(["hand_drawn_schematic"]);
});

it.each([
  'let docs = d;',
  'const docs = d.other;',
  'const docs = d || fallback;',
  'const docs = other.d;',
  '/* const docs = d; */',
  'const label = "const docs = d;";',
])("ignores non-kit or ambiguous bindings (%s)", (binding) => {
  expect(warnings(binding + " docs.schedule(ctx); docs.diagram(ctx);")).toEqual([
    "hand_drawn_schematic", "hand_drawn_schedule_or_table",
  ]);
});
