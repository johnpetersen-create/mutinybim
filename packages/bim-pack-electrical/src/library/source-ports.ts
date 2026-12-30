import type { Dim, LibraryEntry, PartConnector } from "@permitzip/bim-kernel";

/**
 * Generic generators, transfer switches and transformers whose outgoing side has a connection too.
 *
 * Version 1 of these parts had none (the generator), or only its incoming side, so a conduit could reach the
 * switch and the transformer and never leave them. Version 2 changes the connections and nothing else: size,
 * ratings and symbol stay. Every connection is on top of the case. Where on top is for coordination, not a
 * manufacturer's. Models that placed version 1 keep it, and take version 2 with `equipment.changeType`.
 */
const NOTE = "Has a connection for its outgoing side. Connections sit on top of the case for coordination; check them against the maker's drawings.";
const across = (scale: number): Dim => ({ param: "width", scale });

function port(id: string, label: string, x: number, y: Dim, z: Dim, voltage: string, out: boolean): PartConnector {
  return {
    id, label, domain: "electrical", systemKind: "power", flowDirection: out ? "out" : "in", role: out ? "source" : "load",
    position: [across(x), y, z], direction: [0, 0, 1], shape: "none", voltage: { param: voltage }, poles: 3, flow: 0,
  };
}

function portsOf(id: string): readonly PartConnector[] | null {
  const top: Dim = { param: "height" }, middle: Dim = { param: "depth", scale: 0.5 };
  if (id === "builtin:generator-150kw-480@1") return [port("output", "Generator output", 0.35, middle, top, "voltage", true)];
  if (id === "builtin:ats-400-480@1") {
    // The cabinet stands 300 mm above its insertion height, so its top does too.
    const lid: Dim = { param: "height", add: 300 };
    return [port("normal", "Normal", -0.3, middle, lid, "voltage", false), port("emergency", "Emergency", 0, middle, lid, "voltage", false), port("load", "Load", 0.3, middle, lid, "voltage", true)];
  }
  if (/^builtin:transformer-(45|75|112_5)kva@1$/.test(id)) return [port("primary", "Primary", -0.25, 0, top, "primary_voltage", false), port("secondary", "Secondary", 0.25, 0, top, "secondary_voltage", true)];
  return null;
}

/** Version 2 of each starter that needs an outgoing connection, and the version 1 ids they replace. */
export function sourcePortTypes(starters: readonly LibraryEntry[]): { readonly entries: readonly LibraryEntry[]; readonly replaced: ReadonlySet<string> } {
  const entries: LibraryEntry[] = [], replaced = new Set<string>();
  for (const starter of starters) {
    const connectors = portsOf(starter.id);
    if (!connectors) continue;
    replaced.add(starter.id);
    const def = starter.definition;
    entries.push({ id: starter.id.replace(/@1$/, "@2"), definition: { ...def, description: def.description ? `${def.description} ${NOTE}` : NOTE, connectors: [...connectors] } });
  }
  return { entries, replaced };
}
