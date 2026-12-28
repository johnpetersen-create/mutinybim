/**
 * @jest-environment node
 *
 * PR #2243 review: referencesToGraphicStyle and referencesToGraphicStyleSet read only the kinds that can name a style
 * or a set (drawing items; views and view templates) from the kind index, not every element. These tests hold the
 * indexed answer to the full scan it replaced, in the same order, on a model with deleted items, several referencing
 * kinds and many unrelated elements.
 */
import { DEFAULT_SETTINGS, asRevision, commandSchema, elementValues, organizationOf, planCommit, withUpgradePolicy, type BimElement, type ModelState } from "../src";
import { referencesToGraphicStyle, referencesToGraphicStyleSet } from "../src/organization/graphic-style-rules";

let seq = 0;
function run(head: ModelState, command: unknown): ModelState {
  seq += 1;
  const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `gsr-${seq}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "agent" }, command: commandSchema.parse(command) }, () => "2026-12-24T00:00:00Z"));
  if (!d.ok) throw new Error(`${(command as { type: string }).type}: ${d.error.message}`);
  return d.model;
}

/** The full scans the review replaced, kept here as the oracle. */
function scanStyle(model: ModelState, styleId: string): string[] {
  const out: string[] = [];
  for (const [id, set] of organizationOf(model).graphicStyleSetById) if (set.entry.bindings.some((b) => b.styleId === styleId)) out.push(`style set "${set.entry.name}" (${id})`);
  for (const el of elementValues(model.elements)) if (el.kind === "drawing_item" && !el.deleted && el.styleRef === styleId) out.push(`drawing item ${el.id}`);
  return out;
}
function scanSet(model: ModelState, setId: string): string[] {
  const out: string[] = [];
  for (const el of elementValues(model.elements)) {
    if ((el.kind === "view" || el.kind === "view_template") && !el.deleted && (el.props as { graphicStyleSetId?: string } | undefined)?.graphicStyleSetId === setId) out.push(`${el.kind === "view" ? "view" : "view template"} "${el.name}"`);
  }
  for (const [id, set] of organizationOf(model).graphicStyleSetById) if (set.entry.supersedes === setId) out.push(`newer version "${set.entry.name}" v${set.entry.version} (${id})`);
  return out;
}

function referenced(): ModelState {
  let m: ModelState = { modelId: "gsr", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_graphic_style", styleId: "gs-a", name: "A", fill: "opaque", cutPen: "heavy" });
  m = run(m, { type: "create_graphic_style", styleId: "gs-b", name: "B", fill: "hatch", hatch: "dots" });
  m = run(m, { type: "create_graphic_style_set", setId: "gss-1", name: "Set", version: 1, bindings: [{ match: { classIds: ["x"] }, styleId: "gs-a" }] });
  m = run(m, { type: "create_view", viewId: "v-1", name: "Plan A", viewType: "floor_plan", props: { level: "lvl-1", graphicStyleSetId: "gss-1" } });
  m = run(m, { type: "create_view", viewId: "v-2", name: "Plan B", viewType: "floor_plan", props: { level: "lvl-1" } });
  m = run(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } });
  for (const i of [3, 1, 2]) m = run(m, { type: "add_drawing_item", itemId: `i-${i}`, ownerId: "v-2", shape: "line", points: [{ x: 0, y: i }, { x: 100, y: i }], styleRef: "gs-b" });
  m = run(m, { type: "add_drawing_item", itemId: "i-gone", ownerId: "v-2", shape: "line", points: [{ x: 0, y: 9 }, { x: 100, y: 9 }], styleRef: "gs-b" });
  m = run(m, { type: "delete_drawing_item", itemId: "i-gone" });
  m = run(m, { type: "create_view", viewId: "v-3", name: "Plan C", viewType: "floor_plan", props: { level: "lvl-1", graphicStyleSetId: "gss-1" } });
  return m;
}

/** The same model with many elements no style can refer to: levels, at the front of the record and behind it. */
function padded(m: ModelState, count: number): ModelState {
  const pad = (i: number): BimElement => ({ id: `pad-${i}`, kind: "level", name: `Pad ${i}`, elevationMm: i }) as BimElement;
  const front: Record<string, BimElement> = {};
  const back: Record<string, BimElement> = {};
  for (let i = 0; i < count; i++) (i % 2 ? back : front)[`pad-${i}`] = pad(i);
  return { ...m, elements: { ...front, ...m.elements, ...back } };
}

describe("graphic style reference queries read the kind index", () => {
  const m = referenced();

  it("find drawing items, views and templates exactly as the full scan did, in the same order, skipping deleted items", () => {
    expect(referencesToGraphicStyle(m, "gs-b")).toEqual(["drawing item i-3", "drawing item i-1", "drawing item i-2"]);
    expect(referencesToGraphicStyle(m, "gs-a")).toEqual(['style set "Set" (gss-1)']);
    expect(referencesToGraphicStyleSet(m, "gss-1")).toEqual(['view "Plan A"', 'view template "T"', 'view "Plan C"']);
    for (const id of ["gs-a", "gs-b", "gs-none"]) expect(referencesToGraphicStyle(m, id)).toEqual(scanStyle(m, id));
    expect(referencesToGraphicStyleSet(m, "gss-1")).toEqual(scanSet(m, "gss-1"));
  });

  it("an unreferenced style or set has no references", () => {
    expect(referencesToGraphicStyle(m, "gs-none")).toEqual([]);
    expect(referencesToGraphicStyleSet(m, "gss-none")).toEqual([]);
  });

  it("give the same answer with 20,000 unrelated elements around them, every time", () => {
    const big = padded(m, 20_000);
    const first = referencesToGraphicStyle(big, "gs-b");
    expect(first).toEqual(scanStyle(big, "gs-b"));
    expect(referencesToGraphicStyle(big, "gs-b")).toEqual(first);
    expect(referencesToGraphicStyleSet(big, "gss-1")).toEqual(scanSet(big, "gss-1"));
  });

  it("delete commands still refuse a referenced style and set, and allow an unreferenced one", () => {
    const tryRun = (command: unknown) => withUpgradePolicy(() => true, () => planCommit(m, [], { idempotencyKey: `gsr-try-${++seq}`, baseRevision: m.revision, actor: { id: "a", name: "A", kind: "agent" }, command: commandSchema.parse(command) }, () => "2026-12-24T00:00:00Z"));
    const refusedStyle = tryRun({ type: "delete_graphic_style", styleId: "gs-b" });
    expect(refusedStyle.ok ? "" : refusedStyle.error.message).toMatch(/drawing item i-3/);
    const refusedSet = tryRun({ type: "delete_graphic_style_set", setId: "gss-1" });
    expect(refusedSet.ok ? "" : refusedSet.error.message).toMatch(/view "Plan A"/);
    const free = run(m, { type: "create_graphic_style", styleId: "gs-free", name: "Free", fill: "opaque" });
    expect(organizationOf(run(free, { type: "delete_graphic_style", styleId: "gs-free" })).graphicStyleById.has("gs-free")).toBe(false);
  });
});
