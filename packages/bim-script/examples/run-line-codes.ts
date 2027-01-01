// SPDX-License-Identifier: Apache-2.0
/** Synthetic drains: a condensate system prints CD by itself; one leg of a sanitary system is labelled CD, then reset. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Synthetic pipes that show line codes. A label does not make a pipe a condensate drain." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {
    label: { type: "text", label: "Code to print on the selected leg", default: "CD" },
    reset: { type: "boolean", label: "Go back to the system's code", default: false },
  },
  run(ctx, { label, reset }) {
    const level = building.level(ctx, { name: "Synthetic line codes", elevation: ft(120), buildingStory: false });
    const pipe = (id: string, y: number, system: { id: string; kind: string; name: string }) => routes.along(ctx, {
      id, level, domain: "pipe", system, size: routes.pipe(units.in(2), "pvc"), height: ft(8),
      slope: { rise: units.in(0.25), per: ft(1) }, flow: "with_points", points: [{ x: ft(5000), y: ft(5000 + y) }, { x: ft(5030), y: ft(5000 + y) }] });

    // 1. The usual way: condensate on a condensate system. Nothing to set.
    const own = pipe("example-code-condensate", 0, { id: "example-code-cd", kind: "condensate", name: "Synthetic condensate" });

    // 2. Two runs on one sanitary system. Only the first is labelled; it stays on the sanitary system.
    const sanitary = { id: "example-code-san", kind: "sanitary", name: "Synthetic sanitary" };
    const leg = pipe("example-code-leg", 6, sanitary);
    const other = pipe("example-code-other", 12, sanitary);
    routes.setLineCode(ctx, { handle: leg, lineCode: label });
    if (reset) routes.setLineCode(ctx, { handle: leg, lineCode: null });

    for (const [name, run] of [["Condensate system", own], ["Labelled leg", leg], ["Other sanitary run", other]] as const) {
      const code = routes.lineCode(ctx, run.segment(1));
      ctx.report(name, { printed: code.printed, own: code.own, system: code.systemName });
    }
  },
});
