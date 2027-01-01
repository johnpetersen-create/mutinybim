// SPDX-License-Identifier: Apache-2.0
import { recordsOfKinds, slabCutKinds, type BimElement, type ElementId } from "@permitzip/bim-kernel";
import { activePackSet, HOST_VOID_POINT, type BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { Elements } from "./geometry";
import { ARCH_RAILING_KIND, ARCH_ROOF_KIND, ARCH_STAIR_KIND } from "./ids";

const subjectKinds = new Set<string>([
  "wall", "opening", "slab", ARCH_ROOF_KIND, "ceiling", "room", "level", "site", ARCH_STAIR_KIND, ARCH_RAILING_KIND,
]);

function kinds() {
  return activePackSet().memo("residential.sheet-kinds", (packs) => new Set<string>([
    ...subjectKinds, "component", "element_type", "determination", "service_catalog", "organization",
    ...slabCutKinds(), ...packs.items(HOST_VOID_POINT).map((row) => row.kind),
    // Structural framing, bearings, service penetrations and purchase sets.
    "beam", "column", "part", "part_type", "struct.wood_design_record", "run_segment", "run_fitting",
  ]));
}

export function sheetReads(elements: Elements): ElementId[] {
  return recordsOfKinds(elements, [...kinds()]).map((el) => el.id);
}

export function additionalReads() {
  const read = kinds();
  return (candidate: BimElement) => read.has(candidate.kind);
}

// Evaluation calls collect for each ID in spec.reads with the same accumulator.
const collected = new WeakMap<Set<ElementId>, Elements>();

export function sheetDependency(id: string): BlockDependencyDef {
  return {
    id,
    collect(elements, _subject, out, opts) {
      if (opts?.calc !== id) return false;
      if (collected.get(out) !== elements) {
        for (const read of sheetReads(elements)) out.add(read);
        collected.set(out, elements);
      }
      return true;
    },
    couldRead: (_elements, _subject, candidate, opts) => opts?.calc === id && kinds().has(candidate.kind),
  };
}
