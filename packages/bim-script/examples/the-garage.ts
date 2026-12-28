// SPDX-License-Identifier: Apache-2.0
// Open Showcase A-109. Compare a hypothetical 300 mm rise without editing the duct.
import { defineScript, units, workcells } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const result = await workcells.checkSectionalDuct(ctx, "showcase-ohdoor-door", "showcase-ohdoor-duct-s1");
    ctx.report("The Garage · OH-1 against its supply duct", { ...result });
    if (result.state === "blocked") {
      const raised = await workcells.checkSectionalDuct(ctx, result.doorId, result.ductId, units.mm(300));
      ctx.report("What if the duct rose 300 mm? No edits made", { ...raised });
    }
  },
});
