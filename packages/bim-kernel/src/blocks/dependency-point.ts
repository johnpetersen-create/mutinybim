import { defineExtensionPoint } from "../packs/contract";
import type { BimElement, ElementId } from "../types";
import { SPOOL_BLOCK_READS } from "../qto/spool-fields";

/**
 * What else a block that read an element depends on (v1), from the pack that
 * knows (a board's loads read every link it feeds). `collect` adds ids and
 * returns true when it applies; the first that applies wins, else the
 * element's type is the only extra dependency. A leaf file (no renderer
 * imports) so calculation sheets can read it without a cycle; `render.ts`
 * re-exports it.
 */
export interface BlockDependencyDef {
  readonly id: string;
  /**
   * `opts.rules`: the rules id the block renders under, when it names one (a record it names may be saved later).
   * `opts.calc`: the calculation sheet template the block shows, for a template that reads more than others about the
   * same element.
   */
  collect(elements: Readonly<Record<string, BimElement>>, id: ElementId, out: Set<ElementId>, opts?: { readonly rules?: string | null; readonly calc?: string }): boolean;
  /**
   * Whether a block about `id` would read `candidate`, an element `collect` could not list because it was not in the
   * model yet (a second Code of Record, a new design record): adding it redraws the sheets the block is on. Asked of
   * every changed element while a sheet's drawing is cached, so it reads the candidate and compares, no more. Leave it
   * out when nothing new can join the read.
   */
  couldRead?(elements: Readonly<Record<string, BimElement>>, id: ElementId, candidate: BimElement, opts?: { readonly calc?: string }): boolean;
}

function anchorInput(el: BimElement): boolean {
  return el.kind === "slab" || el.kind === "beam" || el.kind === "level" || el.kind === "site"
    || (el.kind === "organization" && el.entry.type === "phase");
}

/**
 * A run support's anchor points (`{anchor_points}`) read the structure above
 * it: every slab, beam and level, and the site for shared coordinates. Adds
 * them and never claims the support, so a trade's own row still applies.
 */
const ANCHOR_STRUCTURE_READS: BlockDependencyDef = {
  id: "anchor_points",
  collect(elements, id, out) {
    const el = elements[id];
    if (el?.kind !== "part" || el.supportedRunId === undefined) return false;
    for (const other of Object.values(elements)) {
      if (anchorInput(other)) out.add(other.id);
    }
    return false;
  },
  couldRead: (elements, id, candidate) => {
    const el = elements[id];
    return el?.kind === "part" && el.supportedRunId !== undefined && anchorInput(candidate);
  },
};

export const BLOCK_DEPENDENCY_POINT = defineExtensionPoint<BlockDependencyDef>({ id: "kernel.block_dependency", version: 1, label: "Block dependencies", idOf: (d) => d.id, builtins: () => [ANCHOR_STRUCTURE_READS, SPOOL_BLOCK_READS] });
