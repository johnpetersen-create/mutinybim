// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

export interface EquipmentSupplySpec {
  readonly sourceId: string;
  readonly equipmentId: string;
  /** Distinct parts to compare, such as a disconnect, an old provision or a nearby receptacle. */
  readonly candidateIds: readonly string[];
}
const keys = knownOptionKeys<EquipmentSupplySpec>({ sourceId: true, equipmentId: true, candidateIds: true });

// Only the projection of the electrical.supply_path witness this comparison uses.
// The electrical pack remains the single owner of connectivity and scope checks.
type Step =
  | { readonly kind: "service_link"; readonly linkId: string; readonly fromPartId: string; readonly sourcePort: string; readonly toPartId: string; readonly memberPort: string }
  | { readonly kind: "host_supply"; readonly hostPartId: string; readonly partId: string; readonly memberPort: string };
type Path =
  | { readonly loadId: string; readonly status: "connected"; readonly steps: readonly Step[] }
  | { readonly loadId: string; readonly status: "not_supplied" | "unassessed"; readonly stoppedAt: string; readonly reason: string };
type Paths = { readonly modelId: string; readonly sourceId: string; readonly revision: number; readonly scope: "complete" | "incomplete"; readonly rows: readonly Path[] };

export interface EquipmentSupplyReview {
  readonly modelId: string;
  readonly sourceId: string;
  readonly revision: number;
  readonly scope: Paths["scope"];
  readonly equipment: Path;
  readonly candidates: readonly {
    readonly path: Path;
    readonly relation: "on_equipment_path" | "separate_path" | "candidate_only" | "no_candidate_path" | "unassessed";
  }[];
  readonly circuits: readonly {
    readonly linkId: string;
    readonly sourceId: string;
    readonly positions: readonly number[];
    readonly description?: string;
  }[];
  readonly guidance: string;
}

/** A feed at another part does not establish a feed at the requested equipment. */
export function reviewEquipmentSupply(ctx: ScriptContext, spec: EquipmentSupplySpec): EquipmentSupplyReview {
  assertKnownOptions(spec, keys, "electrical.reviewEquipmentSupply");
  if (!isReadonlyArray(spec.candidateIds) || !spec.candidateIds.length || spec.candidateIds.length > 99) {
    throw new ScriptRunError("Give 1 to 99 candidate part IDs to compare with the equipment.");
  }
  const { sourceId, equipmentId, candidateIds } = spec;
  const result = ctx.read<Paths>("electrical.supply_path", { sourceId, loadIds: [equipmentId, ...candidateIds] });
  const [equipment, ...others] = result.rows;
  if (!equipment || equipment.loadId !== equipmentId || others.length !== candidateIds.length ||
      others.some((row, i) => row.loadId !== candidateIds[i]) || result.sourceId !== sourceId) {
    throw new ScriptRunError("The electrical supply read did not return the requested parts in order.");
  }
  const upstream = new Set(equipment.status === "connected"
    ? equipment.steps.map(step => step.kind === "service_link" ? step.fromPartId : step.hostPartId)
    : []);
  function relation(row: Path): EquipmentSupplyReview["candidates"][number]["relation"] {
    if (equipment?.status === "unassessed" || row.status === "unassessed") return "unassessed";
    if (row.status !== "connected") return "no_candidate_path";
    if (equipment?.status !== "connected") return "candidate_only";
    return upstream.has(row.loadId) ? "on_equipment_path" : "separate_path";
  }
  const linkIds = new Set<string>();
  for (const row of result.rows) {
    if (row.status !== "connected") continue;
    for (const step of row.steps) if (step.kind === "service_link") linkIds.add(step.linkId);
  }
  const circuits = onWorking(ctx, "electrical.reviewEquipmentSupply", model => [...linkIds].map(linkId => {
    const link = model.elements[linkId];
    if (link?.kind !== "service_link") throw new ScriptRunError("The supply witness refers to a missing circuit.");
    return { linkId, sourceId: link.source.elementId, positions: [...(link.source.positions ?? [])],
      ...(link.description ? { description: link.description } : {}) };
  }));
  return {
    modelId: result.modelId, sourceId, revision: result.revision, scope: result.scope, equipment, circuits,
    candidates: others.map(path => ({ path, relation: relation(path) })),
    guidance: "Only the equipment path establishes modeled supply from this source. A candidate circuit, tag or description cannot substitute for it. Check actual equipment identity, alternate sources and ratings before editing.",
  };
}
