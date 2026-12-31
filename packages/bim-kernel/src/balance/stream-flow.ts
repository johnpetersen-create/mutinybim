import type { ResolvedConnector } from "../parts";

/**
 * Flow through one conserved stream across a device boundary, in the supplied connectors' common unit.
 * The caller selects a single stream. Sum the ports on one complete side, since the same
 * flow can have ratings at both ends. Prefer the side crossing the boundary of interest.
 */
export function ratedStreamFlow(ports: readonly Pick<ResolvedConnector, "flow" | "flowDirection">[], preferred: "in" | "out"): number | null {
  const rated = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n >= 0;
  if (!ports.length) return null;
  const first = ports[0]?.flow;
  if (ports.length === 1) return rated(first) ? first : null;
  if (ports.every((p) => p.flow === 0)) return 0;
  if (ports.some((p) => p.flowDirection !== "in" && p.flowDirection !== "out")) return null;
  for (const direction of [preferred, preferred === "in" ? "out" : "in"]) {
    let total = 0, count = 0;
    for (const port of ports) {
      if (port.flowDirection !== direction) continue;
      if (!rated(port.flow)) { count = 0; break; }
      total += port.flow;
      count++;
    }
    if (count && Number.isFinite(total)) return total;
  }
  return null;
}
