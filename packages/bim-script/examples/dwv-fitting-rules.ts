// SPDX-License-Identifier: Apache-2.0
// Sanitary details that need real fitting rules: a 45° wye branch, a short
// stub, and a trunk resized while its branch fitting slides clear of the elbow.
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: { slide_hosted: { type: "boolean", label: "Slide the branch fitting when the trunk is resized", default: true } },
  run(ctx, { slide_hosted }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Outside the building in the Showcase demo, on a separate synthetic system.
    const X = 210_000;
    const Y = 210_000;
    const pt = (x: number, y: number) => ({ x: units.mm(X + x), y: units.mm(Y + y) });
    const pvc = (inches: number) => routes.pipe(units.in(inches), "pvc");
    const system = { id: ctx.id("dwv-rules-sanitary"), kind: "sanitary" as const, name: "Fitting rules exercise" };
    const base = { level, domain: "pipe" as const, system };

    // A 3" drain falling east at 1/4" per ft, turning north at an elbow.
    const trunk = routes.along(ctx, { ...base, id: "demo-dwv-trunk", size: pvc(3), height: units.mm(1000), slope: { rise: units.in(0.25), per: units.ft(1) },
      points: [pt(0, 0), pt(3000, 0), pt(3000, 3000)] });

    // 1. A 45° wye: the branch pipe heads back upstream at 45°, so the wye enters the trunk pointing downstream.
    routes.branch(ctx, { ...base, id: "demo-dwv-wye", trunk: trunk.segment(1), angleDeg: 45, size: pvc(2), points: [pt(1200, 0), pt(200, -1000)] });

    // 2. A short stub that turns down 3 1/2" from its start: 1-1/2" pipe may be
    //    shorter than the model's shortest straight piece, down to what its elbow leaves.
    routes.along(ctx, { ...base, id: "demo-dwv-short-stub", size: pvc(1.5), height: units.mm(600),
      points: [pt(0, -2500), pt(90, -2500), { ...pt(90, -2500), height: units.mm(100) }] });

    // 3. A square branch 450 mm short of the trunk's elbow. At 6" the elbow and the branch fitting are both
    //    longer and would overlap: slideHosted moves the fitting the least it needs, and its branch follows.
    //    Without it the edit is refused, naming the fitting, the direction and the distance.
    routes.branch(ctx, { ...base, id: "demo-dwv-branch", trunk: trunk.segment(1), size: pvc(2), points: [pt(2550, 0), pt(2550, 1500), pt(1000, 1500)] });
    routes.resize(ctx, { id: "demo-dwv-resize", segments: [trunk.segment(1), trunk.segment(2)], size: pvc(6), slideHosted: slide_hosted });

    ctx.note({ publicNote: "Demonstrate a 45 degree wye, a short pipe stub and a trunk resize that slides its branch fitting, on a synthetic sanitary system." });
    ctx.label("Sanitary fitting rules: wye, short stub, resize with slide");
  },
});
