import { jsonBytes } from "./output";

/** Above this many functions in a namespace response, omit full example/signature blobs until narrowed by `search` or `topic`. */
export const COMPACT_NAMESPACE_THRESHOLD = 12;

export interface KitNamespaceFunctionFull {
  readonly name: string;
  readonly signature: string;
  readonly summary: string;
  readonly example: string;
}

export interface KitNamespaceFunctionCompact {
  readonly name: string;
  readonly summary: string;
}

export interface KitNamespaceRecipeFull {
  readonly name: string;
  readonly task: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly example: string;
}

export interface KitNamespaceRecipeCompact {
  readonly name: string;
  readonly task: string;
  readonly summary: string;
}

export interface KitNamespaceQueryResult {
  readonly namespace: string;
  /** Every function in the namespace. */
  readonly total: number;
  /** With a `search` that narrows: how many functions matched across all pages. */
  readonly matched?: number;
  readonly compact: boolean;
  readonly search?: string;
  readonly functions: readonly (KitNamespaceFunctionFull | KitNamespaceFunctionCompact)[];
  readonly recipes?: readonly (KitNamespaceRecipeFull | KitNamespaceRecipeCompact)[];
  readonly read_more?: string;
  /** Offset in the ranked functions followed by the ranked recipes. */
  readonly next_offset?: number;
}

/** Discovery is strictly below this size, including escaped text and non-ASCII characters. */
const NAMESPACE_LIMIT = 45_000;

export interface NamespacePageOptions {
  readonly offset?: number;
  /** Space for fields added by the caller, such as an MCP usage note. */
  readonly reservedBytes?: number;
}

/** Prefer a complete sentence, then a word. Never split a surrogate pair. */
function preview(summary: string): string {
  if (summary.length <= 240) return summary;
  const prefix = summary.slice(0, 238).replace(/[\uD800-\uDBFF]$/, "");
  const sentence = summary.match(/^.{1,237}[.!?](?=\s)/)?.[0];
  return (sentence ?? (prefix.replace(/\s+\S*$/, "").trimEnd() || prefix)) + " …";
}

type Header = Pick<KitNamespaceQueryResult, "namespace" | "total" | "matched" | "search">;

/** One policy for SDK and MCP. Rank first, then prefer full details when they
 * fit. Narrow searches keep worked examples across pages. Broad lookups
 * prefer a complete compact catalog before resorting to pagination. */
export function namespacePage(
  header: Header,
  functions: readonly KitNamespaceFunctionFull[],
  recipes: readonly KitNamespaceRecipeFull[],
  { offset = 0, reservedBytes = 0 }: NamespacePageOptions = {},
): KitNamespaceQueryResult {
  const count = functions.length + recipes.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset !== 0 && offset >= count)) {
    throw new RangeError("Invalid namespace offset. Start without offset and follow next_offset.");
  }
  if (!Number.isSafeInteger(reservedBytes) || reservedBytes < 0) throw new RangeError("Invalid reserved byte count.");
  const limit = NAMESPACE_LIMIT - reservedBytes;
  const details = `Pass { namespace: "${header.namespace}", search: "<keyword>" } or { topic: "<name>" } for full signatures and worked examples.`;
  const more = "Repeat this lookup with offset set to next_offset for the next page.";

  function collect(compact: boolean): KitNamespaceQueryResult | null {
    const fns: (KitNamespaceFunctionCompact | KitNamespaceFunctionFull)[] = [];
    const tasks: (KitNamespaceRecipeCompact | KitNamespaceRecipeFull)[] = [];
    const page = { ...header, compact, functions: fns, ...(recipes.length ? { recipes: tasks } : {}) };
    const continuation = { read_more: compact ? details + " " + more : more, next_offset: count };
    // Reserve the widest continuation once, then charge each serialized row
    // and comma once. No repeated serialization of the growing response.
    let remaining = limit - jsonBytes({ ...page, ...continuation });
    if (remaining <= 0) return null;
    for (let i = offset; i < count; i++) {
      const entry = i < functions.length ? functions[i]! : recipes[i - functions.length]!;
      const { name } = entry;
      const summary = compact ? preview(entry.summary) : entry.summary;
      const row = "task" in entry
        ? { name, task: entry.task, summary, ...(compact ? {} : { steps: entry.steps, example: entry.example }) }
        : { name, summary, ...(compact ? {} : { signature: entry.signature, example: entry.example }) };
      const length = "task" in row ? tasks.length : fns.length;
      remaining -= jsonBytes(row) + (length ? 1 : 0);
      if (remaining <= 0) {
        if (i === offset || (!compact && header.matched === undefined)) return null;
        return { ...page, ...continuation, next_offset: i };
      }
      if ("task" in row) tasks.push(row);
      else fns.push(row);
    }
    return { ...page, ...(compact ? { read_more: details } : {}) };
  }

  const full = functions.length <= COMPACT_NAMESPACE_THRESHOLD ? collect(false) : null;
  const result = full ?? collect(true);
  if (!result) throw new RangeError("Namespace entry exceeds the page budget.");
  return result;
}
