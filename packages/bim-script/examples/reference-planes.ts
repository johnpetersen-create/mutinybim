// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["reference_plane"] },
  parameters: {},
  notes: { publicNote: "Set out the same finish face independently on two floors." },
  run(ctx) {
    const from = { x: units.mm(150), y: units.mm(0) };
    const to = { x: units.mm(150), y: units.m(4) };
    const faces = [0, 3].map((height, i) => {
      const name = "Study floor " + (i + 1);
      const level = building.level(ctx, { name, elevation: units.m(height) });
      const id = building.referencePlane(ctx, { level, name: name + " finish face", from, to });
      return { level, id };
    });
    ctx.report("Finish faces", faces);
    ctx.label("Set out two floor references");
  },
});
