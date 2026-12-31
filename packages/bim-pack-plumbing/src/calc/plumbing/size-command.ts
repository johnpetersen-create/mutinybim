import type { Command } from "@permitzip/bim-kernel";
import type { PipeSystemSizing } from "./system-sizing";

/** What a sizing rests on, for the label its edit is saved with: "Sized 3 pipes on Storm from Tables 1106.2(1) and 1106.3". No default, so a new service must be named here. */
export function sizingBasis(sizing: PipeSystemSizing): string {
  switch (sizing.service) {
    case "water": return sizing.curve?.label ?? "the demand curve";
    case "dhwr": return `${sizing.dhwr?.designFlowGpm ?? sizing.totalLoad} gpm recirculation flow`;
    case "vent": return "Table 906.1 and 906.2";
    case "storm": return "Tables 1106.2(1) and 1106.3";
    case "drainage": return "the DFU tables";
  }
}

/** No enlargement proposal is not evidence that every pipe was sized. Some
 * products and loads cannot be sized at all. Keep other valid edits available. */
export function incompletePipeSizing(sizing: PipeSystemSizing): string | null {
  const gap = sizing.findings.find((f) =>
    f.code === "no_size_fits" || f.code === "not_sized_here" ||
    f.code === "no_demand_curve" || f.code === "no_rainfall_rate" ||
    f.code === "beyond_curve" || (f.severity === "error" && f.code !== "undersized_pipe")
  );
  if (gap) return gap.message;
  return sizing.proposals.length === 0 ? "No pipe sizes could be checked. Review the system and its loads." : null;
}

/**
 * The set_pipe_sizes edit for a water, hot water return, sanitary, vent or storm system's
 * sizing (plumbing.size_system), or why there is nothing to apply: the
 * pipes it would change, and the table or curve it sized from. Moved here
 * from the host's tool file in round 10; bim_size_pipes runs the calc and
 * sends this edit.
 */
export function pipeSizeCommandFrom(sizing: PipeSystemSizing, allowSmaller: boolean, key: string): { readonly ok: true; readonly command: Extract<Command, { type: "set_pipe_sizes" }> } | { readonly ok: false; readonly message: string } {
  const blocking = sizing.findings.find((f) => f.code === "no_demand_curve" || f.code === "no_rainfall_rate");
  if (blocking) return { ok: false, message: blocking.message };
  const changes = sizing.proposals.filter((p) => p.change === "up" || (allowSmaller && p.change === "down"));
  if (changes.length === 0) {
    const incomplete = incompletePipeSizing(sizing);
    if (incomplete) return { ok: false, message: incomplete };
    const down = sizing.proposals.filter((p) => p.change === "down").length;
    return { ok: false, message: `Nothing to resize on ${sizing.systemName}: every pipe carries its load${sizing.curve ? ` on ${sizing.curve.label}` : ""}.${down > 0 ? ` ${down} pipe${down === 1 ? " is" : "s are"} larger than needed; give allow_smaller to reduce ${down === 1 ? "it" : "them"}.` : ""}` };
  }
  const basis = sizingBasis(sizing);
  return {
    ok: true,
    command: {
      type: "set_pipe_sizes",
      idPrefix: `size-${key.replace(/^agent-/, "").slice(0, 16)}`,
      systemId: sizing.systemId,
      label: `Sized ${changes.length} pipe${changes.length === 1 ? "" : "s"} on ${sizing.systemName} from ${basis}`.slice(0, 160),
      sizes: changes.map((p) => ({ segmentId: p.segmentId, nominalIn: p.proposedIn })),
    },
  };
}
