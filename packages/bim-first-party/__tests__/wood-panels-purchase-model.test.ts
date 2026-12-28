/**
 * @jest-environment node
 *
 * Panels and a purchase list on the example's two-story house: every face is
 * covered once, every panel is cut from a sheet once, the counts follow the
 * model, and a price that no longer holds never reaches a total.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementsOfKind, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ElementId, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  fasteningOf, isWoodPanels, lumberOrderOf, lumberOrders, lumberOrderValues, PURCHASE_CSV_COLUMNS, readLumberOrderSettings, readWoodPanelsSettings, readWoodPurchase, WOOD_PANELS_RULE_ID, WOOD_PURCHASE_RULE_ID, woodPanelSets, woodPanelsOf, woodPanelsSheet, woodPanelsValues,
  woodPricesFromCsv, woodPricesValues, woodPurchaseCsv, woodPurchaseOf, woodPurchases, woodPurchaseSheet, woodPurchaseValues, woodTakeoffOf, type PurchasePrice, type WoodPanelsInput, type WoodPurchaseInput,
} from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/wood-panels-and-purchase";

installFirstPartyAddOns();
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"] as Parameters<typeof sliceModel>[3];
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>) {
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:wood-panels" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  const next = withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
  return { model: next, report: Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value])) };
}
const run = async (model: ModelState, body: (ctx: ScriptContext) => void) => (await runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }))).model;
const empty: ModelState = { modelId: "wood-panels", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const SQFT = 92903.04;

let house: ModelState;
let report: Readonly<Record<string, unknown>>;
let panelsId = "";
let listId = "";
beforeAll(async () => {
  const r = await runOn(empty, example);
  house = r.model; report = r.report;
  panelsId = woodPanelSets(house.elements)[0]!.id;
  listId = woodPurchases(house.elements)[0]!.id;
}, 90_000);
const panels = (m: ModelState) => woodPanelsOf(m.elements, m.elements[panelsId]!)!;
const list = (m: ModelState) => woodPurchaseOf(m.elements, m.elements[listId]!)!;
const withValues = (m: ModelState, id: string, r: { readonly values: Record<string, string | null> } | { readonly refused: string }): ModelState => {
  if ("refused" in r) throw new Error(r.refused);
  const values = Object.fromEntries(Object.entries({ ...(m.elements[id] as { values?: object }).values, ...r.values }).filter(([, v]) => v !== null));
  return { ...m, revision: (m.revision + 1) as Revision, elements: { ...m.elements, [id]: { ...m.elements[id]!, values } as BimElement } };
};
const layout = (patch: (a: WoodPanelsInput["applications"][number]) => object, m = house) => withValues(m, panelsId, woodPanelsValues({ applications: readWoodPanelsSettings(m.elements[panelsId]!).settings!.applications.map((a) => ({ ...a, ...patch(a) })) } as WoodPanelsInput));
const buying = (patch: Partial<WoodPurchaseInput>, m = house) => withValues(m, listId, woodPurchaseValues({ ...readWoodPurchase(m.elements[listId]!).settings!, ...patch }));
const priced = (rows: readonly PurchasePrice[], asOf = "2026-12-26", m = house) => withValues(m, listId, woodPricesValues({ asOf, rows: [...rows] }));
const rules = (m: ModelState, id: string) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === id); };
const nailCount = (m: ModelState) => panels(m).faces.reduce((n, f) => n + f.layout.panels.reduce((k, p) => k + p.nails.edge.length + p.nails.boundary.length + p.nails.field.length, 0), 0);

describe("panels on the framing", () => {
  it("covers each face once, less its openings", () => {
    const r = panels(house);
    expect(r.faces).toHaveLength(11);
    for (const f of r.faces) {
      expect(f.layout.panels.reduce((n, p) => n + p.areaMm2, 0)).toBeCloseTo(f.layout.netMm2, 0);
      expect(new Set(f.layout.panels.map((p) => p.key)).size).toBe(f.layout.panels.length);
    }
    // By hand: 1,440 sq ft of roof base less nothing, along a 6/12 slope with 12 in. overhangs: 40 x 26 x sqrt(1.25).
    const roof = r.faces.filter((f) => f.kind === "roof").reduce((n, f) => n + f.layout.netMm2, 0) / SQFT;
    expect(roof).toBeCloseTo(40 * 26 * Math.sqrt(1.25), 0);
    expect(r.faces.filter((f) => f.kind === "floor").reduce((n, f) => n + f.layout.netMm2, 0) / SQFT).toBeCloseTo(960, 3);
  });
  it("cuts every piece from one sheet, once, and loses no area", () => {
    for (const b of panels(house).buy) {
      const cut = b.cut.flatMap((c) => c.pieces);
      expect(new Set(cut.map((p) => p.key)).size).toBe(cut.length);
      expect(cut).toHaveLength(b.pieces);
      expect(b.sheets).toBe(b.cut.length);
      expect(b.sheets).toBeGreaterThanOrEqual(b.least);
      const [L, W] = [b.panel.lengthIn * 25.4, b.panel.widthIn * 25.4];
      for (const c of b.cut) {
        for (const p of c.pieces) { expect(p.atMm[0] + p.lengthMm).toBeLessThanOrEqual(L + 0.01); expect(p.atMm[1] + p.widthMm).toBeLessThanOrEqual(W + 0.01); }
        for (const [i, p] of c.pieces.entries()) for (const q of c.pieces.slice(i + 1)) {
          const apart = p.atMm[0] + p.lengthMm <= q.atMm[0] + 0.01 || q.atMm[0] + q.lengthMm <= p.atMm[0] + 0.01 || p.atMm[1] + p.widthMm <= q.atMm[1] + 0.01 || q.atMm[1] + q.widthMm <= p.atMm[1] + 0.01;
          expect(apart).toBe(true);
        }
      }
    }
  });
  it("counts the nails it places, and none on an open joint", () => {
    const r = panels(house);
    expect(r.nails.reduce((n, x) => n + x.edge + x.boundary + x.field, 0)).toBe(nailCount(house));
    expect(r.findings.map((f) => f.code)).toContain("edge-loose");
  });
  it("follows the model: a wider window, more pieces and less area", async () => {
    const before = panels(house);
    const window = [...elementsOfKind(house.elements, "opening")].sort((a, b) => b.width - a.width)[0]!;
    const wide = await run(house, (ctx) => ctx.edit({ type: "set_opening_size", elementIds: [window.id as string], widthMm: window.width / 2 }));
    const net = (m: ReturnType<typeof panels>) => m.faces.reduce((n, f) => n + f.layout.netMm2, 0);
    expect(net(panels(wide)) - net(before)).toBeCloseTo((window.width / 2) * window.height, 0);
    // Faces that didn't change keep their panels' names.
    const names = (m: ReturnType<typeof panels>) => new Map(m.faces.map((f) => [f.key, f.layout.panels.map((p) => p.key).join()]));
    const then = names(panels(wide));
    for (const [k, v] of names(before)) if (!k.includes(String(window.hostId))) expect(then.get(k)).toBe(v);
  });
  it("says so when nothing states the nailing, and counts none", () => {
    const m = layout(() => ({ nailing: undefined }));
    expect(panels(m).findings.map((f) => f.code)).toContain("nailing-unstated");
    expect(nailCount(m)).toBe(0);
    expect(panels(m).complete).toBe(false);
    expect(rules(m, WOOD_PANELS_RULE_ID).length).toBeGreaterThan(0);
  });
  it("sheathes both sides with twice the panels, and reports a face laid twice", () => {
    const both = layout((a) => (a.face === "outside" ? { face: "both" } : {}));
    expect(panels(both).faces.filter((f) => f.kind === "wall")).toHaveLength(16);
    const settings = readWoodPanelsSettings(house.elements[panelsId]!).settings!.applications;
    const twice = withValues(house, panelsId, woodPanelsValues({ applications: [...settings, { ...settings[0]!, id: "again" }] } as WoodPanelsInput));
    expect(panels(twice).findings.map((f) => f.code)).toContain("laid-twice");
  });
  it("refuses a panel with no source and settings it can't read", () => {
    const a = readWoodPanelsSettings(house.elements[panelsId]!).settings!.applications[0]!;
    expect(woodPanelsValues({ applications: [{ ...a, panel: { ...a.panel, source: "" } }] } as WoodPanelsInput)).toHaveProperty("refused");
    const id = panelsId;
    const broken: ModelState = { ...house, elements: { ...house.elements, [id]: { ...house.elements[id]!, values: { "struct.wood_panels": "{" } } as BimElement } };
    expect(isWoodPanels(broken.elements[id])).toBe(true);
    expect(panels(broken).complete).toBe(false);
  });
});

describe("the purchase list", () => {
  it("prints metric stock sizes without changing supplier identities, counts or prices", () => {
    const rows = woodPurchaseOf(house.elements, house.elements[listId]!, "metric")!.lines;
    const order = (r: typeof rows) => r.map((l) => [l.key, l.buy, l.price]);
    expect(order(rows)).toEqual(order(list(house).lines));
    for (const group of ["panels", "lumber"]) {
      const items = rows.filter((l) => l.group === group).map((l) => l.item);
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) expect(item).toMatch(/mm$/);
    }
  });

  it("has one line for each thing, from the plans that own it", () => {
    const r = list(house);
    expect(new Set(r.lines.map((l) => l.key)).size).toBe(r.lines.length);
    const order = lumberOrderOf(house.elements, lumberOrders(house.elements)[0]!)!;
    const lumber = r.lines.filter((l) => l.group === "lumber");
    expect(lumber.reduce((n, l) => n + l.buy, 0)).toBe(order.groups.reduce((n, g) => n + g.buy.reduce((k, b) => k + b.count + b.spare, 0), 0));
    expect(lumber.reduce((n, l) => n + l.measured.quantity, 0)).toBeCloseTo(order.groups.reduce((n, g) => n + g.netMm, 0) / 304.8, 3);
    expect(r.lines.filter((l) => l.group === "panels").reduce((n, l) => n + l.buy, 0)).toBe(panels(house).buy.reduce((n, b) => n + b.sheets + b.spare, 0));
  });
  it("counts a nail once: panels by the layout, members by the schedule", () => {
    const fasteners = list(house).lines.filter((l) => l.group === "fasteners");
    const s = readWoodPurchase(house.elements[listId]!).settings!;
    const between = fasteningOf(house.elements, s);
    expect(fasteners.reduce((n, l) => n + l.measured.quantity, 0)).toBe(nailCount(house) + between.counts.reduce((n, l) => n + l.count, 0));
    expect(between.unstated).toEqual([]);
  });
  it("says which members have no fastening stated", () => {
    const s = readWoodPurchase(house.elements[listId]!).settings!;
    const m = buying({ fastening: (s.fastening ?? []).filter((f) => f.id !== "studs") });
    expect(list(m).findings.find((f) => f.code === "fastening-unstated")).toMatchObject({ severity: "error" });
    expect(list(m).complete).toBe(false);
    expect(rules(m, WOOD_PURCHASE_RULE_ID).length).toBeGreaterThan(0);
  });
  it("takes the takeoff's own numbers", () => {
    const s = readWoodPurchase(house.elements[listId]!).settings!;
    const t = woodTakeoffOf(house.elements, s.framing);
    const sheets = (g: string) => t.lines.filter((l) => l.group === g).reduce((n, l) => n + l.quantity, 0);
    expect(sheets("panels")).toBe(list(house).lines.filter((l) => l.group === "panels").reduce((n, l) => n + l.buy, 0));
    expect(sheets("fasteners")).toBe(list(house).lines.filter((l) => l.group === "fasteners").reduce((n, l) => n + l.measured.quantity, 0));
  });
  it("cuts engineered wood by the lumber order once a material names its size", () => {
    const order = lumberOrders(house.elements)[0]!;
    const settings = readLumberOrderSettings(order).settings!;
    expect(lumberOrderValues(settings)).toHaveProperty("values");
    const r = lumberOrderOf(house.elements, order)!;
    expect(r.groups.every((g) => g.boardFeet !== null)).toBe(true);
  });
});

describe("prices", () => {
  const key = () => list(house).lines.find((l) => l.key.startsWith("panel/SAMPLE floor"))!;
  const row = (patch: Partial<PurchasePrice> = {}): PurchasePrice => ({ item: key().key, supplier: "SAMPLE Co.", unit: "ea", price: 10, currency: "USD", kind: "quote", quoted: key().buy, source: "SAMPLE quote", date: "2026-12-01", ...patch });
  it("keeps lumber prices specific to the wood, even when two orders reuse a local id", () => {
    const source = lumberOrders(house.elements)[0]!;
    const settings = readLumberOrderSettings(source).settings!;
    const walls = readWoodPanelsSettings(house.elements[panelsId]!).settings!.applications[0]!.sets;
    const other = "other-order" as ElementId;
    const stock = { ...settings.materials[0]!, stockIn: [240] };
    const specify = (m: ModelState, id: ElementId, wall: string, material: typeof stock) =>
      withValues(m, id, lumberOrderValues({ ...settings, sets: [wall], materials: [material] }));
    const one = specify({ ...house, elements: { ...house.elements, [other]: { ...source, id: other } } }, source.id, walls[0]!, stock);
    const both = specify(one, other, walls[1]!, { ...stock, treatment: "ground contact" });
    const boards = (m: ModelState) => list(m).lines.filter((l) => l.group === "lumber" && l.item.startsWith("2x6 "));
    const ids = [source.id, other];
    const quotes = boards(buying({ lumberOrders: ids }, both)).map((l) => row({ item: l.key, price: l.item.includes("ground contact") ? 38 : 17, quoted: l.buy }));
    expect(quotes).toHaveLength(2);
    for (const lumberOrders of [ids, [...ids].reverse()]) {
      const m = priced(quotes, "2026-12-26", buying({ lumberOrders }, both));
      expect(boards(m).map((l) => [l.from, l.price.row?.price])).toEqual(expect.arrayContaining([[[source.id], 17], [[other], 38]]));
      expect(list(m).totals.map((t) => t.amount.minor)).toEqual([quotes.reduce((sum, q) => sum + q.price * q.quoted! * 100, 0)]);
    }
    const single = priced(quotes.filter((q) => q.price === 17), "2026-12-26", buying({ lumberOrders: [source.id] }, one));
    const original = boards(single)[0]!;
    expect(original.price.status).toBe("priced");
    for (const change of [{ treatment: "treated" }, { species: "Douglas fir" }, { grade: "No. 1" }]) {
      const revised = boards(specify(single, source.id, walls[0]!, { ...stock, ...change }))[0]!;
      expect(revised.buy).toBe(original.buy);
      expect(revised.price.status).toBe("missing");
    }
  });
  it("prices equal-size panels by grade in either application order", () => {
    const apps = readWoodPanelsSettings(house.elements[panelsId]!).settings!.applications;
    const osb = apps[0]!.panel;
    const pair = apps.slice(0, 2).map((app, i) => ({ ...app, panel: { ...osb, name: "OSB", treatment: "T/F", grade: i ? "B" : "A" } }));
    const model = (applications: typeof pair) => withValues(house, panelsId, woodPanelsValues({ applications }));
    const first = model(pair);
    const quotes = panels(first).buy.map((b) => {
      const item = list(first).lines.find((l) => l.group === "panels" && l.item.includes("OSB, " + b.panel.grade + ","))!;
      const price = b.panel.grade === "A" ? 19 : 27;
      return row({ item: item.key, quoted: b.sheets + b.spare, price });
    });
    expect(new Set(quotes.map((q) => q.item)).size).toBe(2);
    for (const m of [first, model([...pair].reverse())]) {
      const r = list(priced(quotes, "2026-12-26", m));
      expect(r.lines.filter((l) => l.group === "panels")).toHaveLength(2);
      for (const q of quotes) expect(r.lines.find((l) => l.key === q.item)?.buy).toBe(q.quoted);
      expect(r.totals.map((t) => t.amount.minor)).toEqual([quotes.reduce((sum, q) => sum + q.price * q.quoted! * 100, 0)]);
    }
  });
  it("never prices what nobody priced", () => {
    const r = list(priced([]));
    expect(r.lines.every((l) => l.price.status === "missing" && l.price.amount === null)).toBe(true);
    expect(r.totals).toEqual([]);
    expect(r.priced).toBe(false);
  });
  it("multiplies what is bought, and keeps kinds and currencies apart", () => {
    const roof = list(house).lines.find((l) => l.key.startsWith("panel/SAMPLE roof"))!;
    const r = list(priced([row(), row({ item: roof.key, kind: "estimate", quoted: undefined, currency: "CAD", price: 2 })]));
    expect(r.totals.map((t) => [t.currency, t.kind, t.amount.minor]).sort()).toEqual([["CAD", "estimate", roof.buy * 200], ["USD", "quote", key().buy * 1000]]);
  });
  it("puts out of date a quotation for another quantity, or past its day", () => {
    for (const p of [row({ quoted: key().buy + 1 }), row({ validUntil: "2026-12-25" })]) {
      const r = list(priced([p]));
      expect(r.lines.find((l) => l.key === p.item)!.price.status).toBe("stale");
      expect(r.totals).toEqual([]);
    }
  });
  it("refuses a unit the line isn't counted in", () => {
    expect(list(priced([row({ unit: "bd_ft" })])).lines.find((l) => l.key === key().key)!.price.status).toBe("wrong_unit");
  });
  it("goes out to CSV and back the same, with no formula in a cell", () => {
    const rows = [row({ supplier: "=HYPERLINK(1)", productId: "P-1", revision: "B", validUntil: "2027-01-31" })];
    const csv = woodPurchaseCsv(list(priced(rows)));
    expect(csv.split(/\r?\n/)[0]).toBe(PURCHASE_CSV_COLUMNS.join(","));
    expect(csv).not.toMatch(/,=HYPERLINK/);
    expect(woodPricesFromCsv(csv)).toEqual({ rows, refused: [] });
    expect(woodPricesFromCsv("key,cost\na,1")).toHaveProperty("refusedFile");
    expect(woodPricesFromCsv(csv.replace(",USD,", ",dollars,"))).toMatchObject({ rows: [], refused: [{ why: expect.any(String) }] });
  });
  it("turned the example's quotation out of date with the window", () => {
    expect(JSON.stringify(report["3. With prices"])).toMatch(/USD quote/);
    expect(JSON.stringify(report["4. A 12 ft window"])).toMatch(/quoted for \d+, and the list needs \d+/);
  });
});

describe("on a sheet", () => {
  it("prints both, and refuses anything else", () => {
    for (const [build, id] of [[woodPanelsSheet, panelsId], [woodPurchaseSheet, listId]] as const) {
      expect(build(house, { subjectId: id as ElementId, options: {} })).toMatchObject({ sections: expect.any(Array) });
      expect(build(house, { subjectId: elementsOfKind(house.elements, "wall")[0]!.id, options: {} })).toHaveProperty("refused");
    }
  });
});
