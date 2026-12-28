// SPDX-License-Identifier: Apache-2.0
/** Compare Showcase diffusers (M-101), ceiling sensors (M-101's studio, M-701) and a recessed light (M-701) with their ceilings. */
import { checks, defineScript, parts } from "@permitzip/bim-script";

export default defineScript({
  kind: "report", reads: { all: true }, parameters: {},
  run(ctx) {
    const diffusers = ["sd-1", "sd-2", "sd-3", "sd-4"];
    const sensors = ["os-b1", "m701-os-1"], light = "m701-lt-1";
    if (!ctx.model.find("clg-l1-studio") || ![...diffusers, ...sensors, light].every(id => ctx.model.find(id))) {
      ctx.report("Open Showcase", "Use the Level 1 diffusers on M-101, the sensors in the studio and on M-701, and the ceiling plan on A-104.");
      return;
    }
    const hosts = (ids: readonly string[]) => checks.clashReport(ctx, {
      onlyRules: ["no-host"], scope: "all", ids, involving: true, includeLinked: false, detail: "full",
    });
    // The studio cloud covers the first two diffusers. A room height alone cannot host the other two.
    ctx.report("M-101 diffusers without a modeled ceiling", hosts(diffusers));
    // Their type's hosting is "ceiling". The studio's sensor is on one; OS-71 on M-701 is on its toilet room's. So neither is found.
    ctx.report("Ceiling sensors without a ceiling", hosts(sensors));
    // A recessed light from the library is made for a ceiling too. A model that saved a blank copy of it gets the same answer, from "library".
    const type = ctx.model.find(light);
    if (type?.kind === "part") ctx.report("LT-71 mounts on", parts.hosting(ctx, type.typeId));
    ctx.report("Recessed light without a ceiling", hosts([light]));
    // A pendant hangs below the ceiling and a VAV box goes above it. Neither is made for a ceiling, so neither is asked for one.
    const mounting = (typeId: string) => ctx.model.find(typeId) ? parts.hosting(ctx, typeId).mode : "not in this model";
    ctx.report("E-102 pendants (F3) mount", mounting("builtin:linear-pendant-led@1"));
    ctx.report("M-101 VAV box mounts", mounting("builtin:vav-8@2"));
    // A light or device whose type has no hosting isn't guessed at, only counted.
    const all = checks.clashReport(ctx, { onlyRules: ["no-host"], detail: "summary" });
    // On a model with no ceilings the rule can't run at all. Its 0 findings then aren't a pass, and not_run says why.
    ctx.report("Couldn't run", all.not_run ?? []);
    ctx.report("Not checked", all.not_checked?.map(({ count, message }) => ({ count, message })) ?? []);
  },
});
