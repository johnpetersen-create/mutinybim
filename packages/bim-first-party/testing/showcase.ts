import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, commandSchema, executeCommand, UNDERLAY_VECTORS_KIND, underlayVectorsIdOf, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";

/** Construct the full campus once per suite, in a hook rather than inside a
 * test's timeout. Each call is a detached copy (copyOfShowcase), so every host
 * has independent records, revisions, approvals and private notes. No mesh,
 * connector or route is omitted. */
export function withShowcaseFixture(): (modelId?: string) => ModelState {
  beforeAll(() => { copyOfShowcase(); });
  return (modelId = "showcase-demo") => copyOfShowcase(modelId);
}

/**
 * What `ids` name, what those name in turn, and nothing else: whole, but a small part of the Showcase.
 * A preview and a save each index every element for clashes, so on the full
 * Showcase the tests that save took longer with every sheet added to it.
 */
export function cutTo(model: ModelState, ids: readonly string[]): ModelState {
  const kept = new Set(ids);
  const keepNamed = (value: unknown): void => {
    if (typeof value === "string") {
      if (Object.hasOwn(model.elements, value)) kept.add(value);
    } else if (value && typeof value === "object") Object.values(value).forEach(keepNamed);
  };
  // A Set's loop also visits what it gains. Linked drawing keys are derived
  // from digests, so the id itself never appears in the drawing's fields.
  for (const id of kept) {
    const el = model.elements[id];
    if (el?.kind === "drawing_underlay") {
      const vectorsId = underlayVectorsIdOf(el);
      if (vectorsId) kept.add(vectorsId);
    }
    if (String(el?.kind) !== UNDERLAY_VECTORS_KIND) keepNamed(el);
  }
  return {
    ...model,
    elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => kept.has(id))),
    connections: model.connections.filter((c) => kept.has(c.a.elementId) && kept.has(c.b.elementId)),
  };
}

/** Showcase groups reserved for a sheet are hidden in the default walk.
 * Exercise their real guest projection through a saved view showing the selected study groups. */
export const GUEST_STUDY = "guest-study";
export function guestStudy(modelId: string, groupId: string, ...alsoShow: string[]): ModelState {
  const model = copyOfShowcase(modelId);
  const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({
    type: "create_view", viewId: GUEST_STUDY, viewType: "three_d", name: "Shared study",
    props: { cropView: false, groupDisplay: Object.fromEntries([groupId, ...alsoShow].map((id) => [id, "show"])) },
  })));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

/** The schedules and notes on a sheet that run over one another. The sheet proof compares their words, not their frames, and a frame drawn over a title hides it. */
export function blocksOver(model: ModelState, sheetId: string): string[] {
  const boxes = Object.entries(buildSheetSceneFor(model, sheetId, { projectName: "Showcase" }).itemBounds ?? {});
  return boxes.flatMap(([a, p], i) => boxes.slice(i + 1).flatMap(([b, q]) => (
    Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 0.1 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 0.1 ? [`${a} and ${b}`] : []
  )));
}
