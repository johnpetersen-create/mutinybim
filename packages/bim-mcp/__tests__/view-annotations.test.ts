/** @jest-environment node */
import { resolve } from "node:path";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample, runScriptThroughCoreTools } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const source = KIT_EXAMPLE_SOURCES["view-annotations"]!;
const fixture = `
import { defineScript, drafting, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: {}, parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Make three synthetic detail views for an ownership check." });
    for (const name of ["Left", "Right", "Empty"]) {
      const view = drafting.view(ctx, { name, scale: 16, discipline: "mechanical" });
      if (name !== "Empty") drafting.line(ctx, { view, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(100), y: units.mm(0) } });
    }
  },
});`;

it("separates identical lines on two views, an empty view and an unavailable owner without writing", async () => {
  const { model } = await runExample(fixture, { repoRoot });
  const all = Object.values(model.elements);
  const views = all.filter(e => e.kind === "view");
  expect(views).toHaveLength(3);
  const inspect = async (owner: string, paging: { start?: number; page_size?: number } = {}) => {
    const result = await runScriptThroughCoreTools(model, source, { repoRoot, values: { owner, ...paging }, apply: false, acceptReports: true });
    expect(result.model.revision).toBe(model.revision);
    expect(result.applied).toBeNull();
    expect(result.preview?.status).toBe("reported");
    return result.preview?.report;
  };
  for (const view of views) {
    const items = all.filter(i => i.kind === "drawing_item" && i.ownerId === view.id).map(i => ({ id: i.id, shape: "line" }));
    expect(items).toHaveLength(view.name === "Empty" ? 0 : 1);
    expect(await inspect(view.id)).toEqual([{ label: "Annotations", value: { status: "listed", ownerId: view.id, kind: "view", count: items.length, start: 0, next: null, items } }]);
  }
  expect(await inspect("missing")).toEqual([{ label: "Annotations", value: { status: "owner_unavailable", ownerId: "missing" } }]);
}, 90000);

it.each(["", "図".repeat(92)])("lists a busy view in pages that stay under the report limit (case %#)", async prefix => {
  const busy = `
import { defineScript, drafting, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: {}, parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Make one synthetic detail view with 250 short lines for a paging check." });
    const view = drafting.view(ctx, { name: "Busy", scale: 16, discipline: "mechanical" });
    for (let i = 0; i < 250; i++) drafting.line(ctx, { view, id: ${JSON.stringify(prefix)} + "item-" + i, from: { x: units.mm(0), y: units.mm(i * 10) }, to: { x: units.mm(100), y: units.mm(i * 10) } });
  },
});`;
  const { model } = await runExample(busy, { repoRoot });
  const view = Object.values(model.elements).find(e => e.kind === "view")!;
  const ids = Object.values(model.elements).filter(e => e.kind === "drawing_item" && e.ownerId === view.id).map(e => e.id);
  expect(ids).toHaveLength(250);
  const seen: string[] = [];
  let start: number | null = 0;
  while (start !== null) {
    const result = await runScriptThroughCoreTools(model, source, { repoRoot, values: { owner: view.id, start }, apply: false, acceptReports: true });
    const page = (result.preview?.report as readonly { value: unknown }[] | undefined)?.[0]?.value as { count: number; start: number; next: number | null; items: { id: string }[] };
    expect(Buffer.byteLength(JSON.stringify(result.preview?.report))).toBeLessThanOrEqual(16 * 1024);
    expect(page).toMatchObject({ count: 250, start });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.length).toBeLessThanOrEqual(100);
    if (start === 0 && !prefix) expect(page.items).toHaveLength(100);
    if (page.next !== null) expect(page.next).toBe(start + page.items.length);
    seen.push(...page.items.map(i => i.id));
    start = page.next;
  }
  expect(seen).toEqual(ids);
}, 90000);
