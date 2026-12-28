// SPDX-License-Identifier: Apache-2.0
import type { ResolvedConnector } from "@permitzip/bim-kernel";

/** Shared by the combustion vent route and the manufacturer's length check.
 * Keep all candidates so ambiguous collars require an explicit choice. */
export function combustionConnectors(connectors: readonly ResolvedConnector[]) {
  const exhaust: string[] = [];
  const air: string[] = [];
  for (const c of connectors) {
    if (c.domain !== "duct" && c.domain !== "pipe") continue;
    const words = `${c.id} ${c.label}`.replace(/[_-]/g, " ");
    if (["combustion_air", "mechanical.combustion_air"].includes(c.systemKind) ||
        (["outside_air", "other", "vent"].includes(c.systemKind) && /\b(combustion ?air|intake|burner ?air|outdoor ?air)\b/i.test(words))) {
      air.push(c.id);
    } else if (["flue", "combustion_exhaust", "mechanical.flue"].includes(c.systemKind) ||
        (["exhaust_air", "other", "vent"].includes(c.systemKind) && /\b(flue|exhaust|vent)\b/i.test(words))) {
      exhaust.push(c.id);
    }
  }
  return { exhaust, air };
}
