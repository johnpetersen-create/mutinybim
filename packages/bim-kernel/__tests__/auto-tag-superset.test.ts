/**
 * @jest-environment node
 *
 * #718 on the full-BIM XS seed: the joint placement tags every element the
 * old one-pass placement tagged, in every view (frozen from main c506bb36 in
 * `fixtures/auto-tag-xs-main-tagged.json`), and never puts two size tags on
 * one straight stretch of one size, however late a tag is placed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { AUTO_TAG_CATEGORIES, anchorInView, freezeElements, paperMapping, planAutoTags, type ModelState, type Vec2, type ViewElement } from "../src";
import { FULL_BIM_TIERS, createFullBimModel } from "@permitzip/bim-first-party/seed";

const MAIN = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "auto-tag-xs-main-tagged.json"), "utf8")) as { lists: string[][]; views: Record<string, number> };
const SIZE_TEMPLATES = new Set(["duct_size", "duct_size_insulation", "pipe_size", "pipe_size_insulation"]);

/** The same test the first pass uses: on one line within half a millimetre, touching or overlapping end to end. */
function collinearTouching(p: { a: Vec2; b: Vec2 }, q: { a: Vec2; b: Vec2 }): boolean {
  const l = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
  if (l < 1e-6) return false;
  const u = { x: (p.b.x - p.a.x) / l, y: (p.b.y - p.a.y) / l };
  const off = (r: Vec2) => Math.abs((r.x - p.a.x) * u.y - (r.y - p.a.y) * u.x);
  if (off(q.a) > 0.5 || off(q.b) > 0.5) return false;
  const t = (r: Vec2) => (r.x - p.a.x) * u.x + (r.y - p.a.y) * u.y;
  return Math.max(t(q.a), t(q.b)) >= -0.5 && Math.min(t(q.a), t(q.b)) <= l + 0.5;
}

describe("auto-tag joint placement on the full-BIM XS seed (#718)", () => {
  const built = createFullBimModel({ ...FULL_BIM_TIERS.XS, modelId: "m12-xs" });
  const model: ModelState = { ...built, elements: freezeElements(built.elements) };
  const views = Object.values(model.elements)
    .filter((el): el is ViewElement => el.kind === "view" && !el.deleted && el.id in MAIN.views)
    .sort((a, b) => a.id.localeCompare(b.id));
  const plans = new Map(views.map((v) => [v.id, planAutoTags(model, v.id, { categories: AUTO_TAG_CATEGORIES, idPrefix: "m12", skipTagged: false })]));

  it("tags every element main tagged, in every view", () => {
    expect(views).toHaveLength(Object.keys(MAIN.views).length);
    const lost = views.flatMap((v) => {
      const now = new Set(plans.get(v.id)!.items.map((i) => i.elementId));
      return MAIN.lists[MAIN.views[v.id]!]!.filter((id) => !now.has(id)).map((id) => `${v.id}: ${id}`);
    });
    expect(lost).toEqual([]);
  });

  it("puts one size tag on each straight stretch of one size", () => {
    const doubles: string[] = [];
    for (const v of views) {
      const { toPaper } = paperMapping(v);
      const sized = plans.get(v.id)!.items.flatMap((i) => {
        if (!SIZE_TEMPLATES.has(i.tag.template)) return [];
        const a = anchorInView(model, v, { elementId: i.elementId, anchor: "start" });
        const b = anchorInView(model, v, { elementId: i.elementId, anchor: "end" });
        return a && b ? [{ id: i.elementId, text: i.text, seg: { a: toPaper(a), b: toPaper(b) } }] : [];
      });
      for (const [k, p] of sized.entries())
        for (const q of sized.slice(k + 1)) if (p.text === q.text && collinearTouching(p.seg, q.seg)) doubles.push(`${v.id}: ${p.id} + ${q.id} (${p.text})`);
    }
    expect(doubles).toEqual([]);
  });
});
