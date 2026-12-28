// SPDX-License-Identifier: Apache-2.0
/** The first bend keeps the smooth elbow. Only the short drop gets a mitred elbow. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_fitting", "run_segment", "mep_system"] },
  parameters: {},
  run(ctx) {
    ctx.label("Use a short elbow only at the 300 mm drop");
    ctx.note({ publicNote: "Compare a smooth supply bend with a compact drop on an isolated sample. Review fitting loss before design use." });
    const mm = units.mm;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) });
    routes.along(ctx, {
      id: "trial-drop", level, domain: "duct", size: routes.round(mm(400)),
      system: { id: "trial-drop-air", kind: "supply_air", name: "Sample drop" },
      height: mm(3000),
      fittings: { elbow_round: { family: "duct.elbow.round_smooth" } },
      points: [
        { x: mm(-8000), y: mm(-8000) },
        { x: mm(-6000), y: mm(-8000) },
        { x: mm(-6000), y: mm(-6000), height: mm(2700), fitting: { family: "duct.elbow.mitred" } },
      ],
    });
    for (const id of ["trial-drop-f1", "trial-drop-f2"]) {
      const turn = ctx.model.get(id);
      if (turn?.kind === "run_fitting") ctx.report(id, { family: turn.family, position: turn.position });
    }
  },
});
