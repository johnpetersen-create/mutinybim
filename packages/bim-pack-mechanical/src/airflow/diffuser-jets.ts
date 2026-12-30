// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { resolveAirTerminalFlow } from "../air-terminal-flow";
export interface DiffuserJetsSpec {
  readonly elementId: string; readonly connectorId: string; readonly typeId: string;
  readonly manufacturer: string; readonly product: string; readonly source: string;
  readonly minM3s: number; readonly maxM3s: number;
  readonly jets: readonly {
    readonly fraction: number; readonly effectiveAreaM2: number; readonly localDirection: readonly [number,number,number];
  }[];
}
export interface DiffuserJetsResult {
  readonly refused?: string;
  readonly profile?: {
    readonly elementId: string; readonly connectorId: string; readonly manufacturer: string; readonly product: string;
    readonly source: string; readonly flowM3s: number;
    readonly jets: readonly { readonly flowM3s: number; readonly localVelocityMps: readonly number[] }[];
  };
}

export function diffuserJets(model: ModelState, spec: DiffuserJetsSpec): DiffuserJetsResult {
  const part = model.elements[spec.elementId];
  if (part?.kind !== "part" || part.typeId !== spec.typeId) throw Error("Match the diffuser type to the documented product.");
  const result = resolveAirTerminalFlow(model.elements, spec.elementId);
  const matches = result.connectors.filter(c => c.role === "supply_air" && c.connectorId === spec.connectorId);
  const connector = matches[0];
  if (!result.usable || matches.length !== 1 || !connector?.flowM3s || connector.openAsDesigned === false) {
    throw Error("Resolve supply connector flow, opening state and schedule conflicts before calculating jets.");
  }
  return splitDischarge(spec, connector.flowM3s);
}

/** Continuity Q = A_eff V for each documented jet. Local axes follow the part definition. */
export function splitDischarge(spec: DiffuserJetsSpec, flowM3s: number): DiffuserJetsResult {
  const { manufacturer, product, source, elementId, connectorId, minM3s, maxM3s, jets } = spec;
  if (![manufacturer,product,source,elementId,connectorId].every(s => s.trim()) || ![minM3s,maxM3s,flowM3s].every(Number.isFinite) ||
      minM3s < 0 || flowM3s <= 0 || flowM3s < minM3s || flowM3s > maxM3s) throw Error("Document a profile covering the resolved flow.");
  // A sparse profile must not silently lose an outlet in reduce and map.
  if (!jets.length || jets.length > 32 || Array.from(jets).some(jet => !jet) ||
      Math.abs(jets.reduce((s,j) => s + j.fraction,0) - 1) > 1e-8) {
    throw Error("Supply 1–32 discharge fractions summing to one.");
  }
  return { profile: { elementId, connectorId, manufacturer, product, source, flowM3s, jets: jets.map(j => {
    const flow = flowM3s * j.fraction;
    const speed = flow / j.effectiveAreaM2;
    const norm = Math.hypot(...j.localDirection);
    if (j.localDirection.length !== 3 || !j.localDirection.every(Number.isFinite) ||
        ![norm, speed, j.fraction, j.effectiveAreaM2].every(n => Number.isFinite(n) && n > 0)) {
      throw Error("Check each jet direction, effective area and fraction.");
    }
    return { flowM3s: flow, localVelocityMps: j.localDirection.map(v => (v / norm) * speed) };
  }) } };
}
import type { MechanicalPackRead } from "../agent-tools";

export const diffuserJetsRead: MechanicalPackRead = {
  id: "mechanical.diffuser-jets", label: "Resolve diffuser jets from a documented discharge profile",
  run(model, input, scope) {
    if (!scope?.complete) return { refused: "Use reads.all on the complete model." };
    try {
      return diffuserJets(model, input as DiffuserJetsSpec);
    } catch (error) {
      return { refused: error instanceof Error ? error.message : "Check the room case inputs." };
    }
  },
};
