import { elementEntries, importSourceOf, replacedInLinks, type ModelState, type ReplacedBySource, type ReplacedLink } from "@permitzip/bim-kernel";

/**
 * The live 3D view's side of hiding linked elements the open model has
 * converted. Which GlobalIds, and in which link, is the kernel's rule
 * (`import/replaced-links.ts`), which printed 3D views follow too; this finds
 * them in the loaded Fragments models.
 */
export { replacedGlobalIds, type ReplacedBySource } from "@permitzip/bim-kernel";

export const NO_REPLACED: ReplacedBySource = new Map();

/** The linked versions the open model has converted elements from (with or without a body), for words beside a link. */
export function convertedSources(model: ModelState): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [, el] of elementEntries(model.elements)) {
    const tie = importSourceOf(el);
    if (tie) out.add(tie.source);
  }
  return out;
}

export function sameReplaced(a: ReplacedBySource, b: ReplacedBySource): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [source, refs] of a) {
    const other = b.get(source);
    if (!other || other.size !== refs.size) return false;
    for (const [ref, ids] of refs) {
      const found = other.get(ref);
      if (!found || found.size !== ids.size) return false;
      for (const id of ids) if (!found.has(id)) return false;
    }
  }
  return true;
}

/** What one linked model offers for matching: its versions (absent: it doesn't say) and a GlobalId lookup. */
export interface ReplacedTarget<K> extends ReplacedLink {
  readonly key: K;
  lookup(globalIds: string[]): Promise<ReadonlyMap<string, number>>;
}

/** Resolve the link before looking up individual GlobalIds. Never infer its identity from the visible subset. */
export async function replacedItems<K>(wanted: ReplacedBySource, targets: readonly ReplacedTarget<K>[]): Promise<Map<K, number[]>> {
  const out = new Map<K, number[]>();
  for (const [t, ids] of replacedInLinks(wanted, targets)) {
    const found = await t.lookup([...ids]);
    if (found.size) out.set(t.key, [...new Set(found.values())]);
  }
  return out;
}
