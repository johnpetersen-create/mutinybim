/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { validateModel } from "@permitzip/bim-kernel";
import { KEEP_STACKS_AFTER, KEEP_STACKS_BEFORE, keepStacksPreview } from "../src/seed/showcase-keep-stacks";

it("P-150 (#377): B's collector is gone and its stacks stand as A's do", () => {
  const m = createShowcaseDemoModel();
  const of = (set: string) => Object.keys(m.elements).filter((id) => id.startsWith(`${set}-`)).map((id) => id.slice(set.length)).sort();
  const preview = keepStacksPreview(m, KEEP_STACKS_BEFORE);
  expect(preview).toMatchObject({ refused: null, tags: [] });
  expect(preview.kept).toHaveLength(3);
  const gone = new Set([...preview.selected, ...preview.alsoRemoved].map((p) => p.id.slice(KEEP_STACKS_BEFORE.length)));
  expect(of(KEEP_STACKS_AFTER)).toEqual(of(KEEP_STACKS_BEFORE).filter((id) => !gone.has(id)));
  expect(of(KEEP_STACKS_AFTER).some((id) => id.startsWith("-col"))).toBe(false);
  expect(validateModel(m).filter((i) => i.elementIds.some((id) => String(id).startsWith("p150-")))).toEqual([]);
});
