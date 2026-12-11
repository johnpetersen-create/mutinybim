/**
 * @jest-environment node
 *
 * #718: check the real A-105 Showcase seed. The labels printed on the sheet
 * come from the placement planner, not a test-only reset of hand-placed tags.
 */
import { AUTO_TAG_CATEGORIES, annotationBoxes, documentIndex, paperMapping, planAutoTags, tagSituation } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

const VIEW = "view-plan-l1-overview";
const HOSTS = [
  "win-101", "win-102", "wc-101", "wc-102", "lav-101", "lav-102", "wh-2", "ks-101",
  "sp-101", "sp-103", "sp-104",
];
/** Too small at 1:100 for a name inside the room: placed by hand, an obstacle for the planner. */
const BY_HAND = ["tag-a105-sp-102", "tag-a105-sp-105"];

describe("A-105 automatic tags (#718)", () => {
  const showcase = createShowcaseDemoModel("showcase-a105-auto-tags");
  const items = (documentIndex(showcase).itemsByOwner.get(VIEW) ?? []).filter((i) => !i.deleted);
  const generated = items.filter((i) => i.id.startsWith("tag-a105-auto-"));

  it("serves the 11 automatically placed tags beside the 2 hand-placed room names, clear of printed annotations and model lines", () => {
    const view = showcase.elements[VIEW];
    if (view?.kind !== "view") throw new Error("no overview view");
    expect(generated.map((i) => i.tag?.elementId).sort()).toEqual([...HOSTS].sort());
    expect(items.filter((i) => i.tag && !generated.includes(i)).map((i) => i.id).sort()).toEqual(BY_HAND);
    for (const item of generated) {
      expect({ id: item.id, clear: tagSituation(showcase, VIEW, item)?.clear }).toEqual({ id: item.id, clear: true });
    }

    const boxes = annotationBoxes(showcase, view, items, paperMapping(view).toPaper);
    const autoIds = new Set<string>(generated.map((i) => i.id));
    for (const a of boxes.filter((b) => autoIds.has(b.itemId))) {
      for (const b of boxes) {
        if (a.itemId === b.itemId) continue;
        const apart = a.max.x <= b.min.x || b.max.x <= a.min.x || a.max.y <= b.min.y || b.max.y <= a.min.y;
        expect({ a: a.itemId, b: b.itemId, apart }).toEqual({ a: a.itemId, b: b.itemId, apart: true });
      }
    }
  });

  it("needs the repair pass: planning the served sheet again pushes a mark aside to place WC-102, and lands where the seed did", () => {
    const specs = new Map(generated.map((i) => [i.tag!.elementId, i.tag!]));
    const plan = planAutoTags(showcase, VIEW, {
      categories: AUTO_TAG_CATEGORIES,
      idPrefix: "tag-a105-auto",
      skipTagged: false,
      ignoreItemIds: new Set(generated.map((i) => i.id)),
      onlyElementIds: new Set(HOSTS),
      specFor: (id) => specs.get(id) ?? null,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.items.filter((i) => i.placedBy === "repair").map((i) => i.elementId)).toEqual(["wc-102"]);
    const served = new Map<string, { x: number; y: number } | undefined>(generated.map((i) => [i.id, i.points?.[0]]));
    // The command stores points to the 0.001 mm; the same spot is well inside 1 mm.
    for (const item of plan.items) {
      const at = served.get(item.itemId);
      expect({ id: item.itemId, same: !!at && Math.hypot(at.x - item.at.x, at.y - item.at.y) < 1 }).toEqual({ id: item.itemId, same: true });
    }
  });

  it("does not put duplicate labels on those same hosts on another Tag all", () => {
    const plan = planAutoTags(showcase, VIEW, { categories: AUTO_TAG_CATEGORIES, idPrefix: "repeat", onlyElementIds: new Set(HOSTS) });
    expect(plan).toEqual({ items: [], skipped: [], alreadyTagged: 11 });
  });
});
