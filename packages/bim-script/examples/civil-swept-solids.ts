// Run with npm run example -- civil-swept-solids --showcase.
// Checks two fire apparatus paths on C-111 against everything modelled there.
// A crosses a curb drawn as a sweep. B crosses the same band set flush.
// `calc` in `reads` brings the whole model, so nothing in the way is left out.
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["civil.swept_path"] },
  parameters: {},
  run(ctx) {
    ctx.label("Check two vehicle paths for curbs and other raised solids on C-111");
    for (const featureLineId of ["fl-c111-a", "fl-c111-b"]) {
      if (!ctx.model.find(featureLineId)) {
        ctx.report(featureLineId, "Path missing. Open Showcase C-111 to run this check.");
        continue;
      }
      const result = civil.sweptPath(ctx, { vehicle: "fire_apparatus", featureLineId });
      if (!result.ok) throw new Error(result.reason);
      const { values, issues } = result.run;
      const value = (key: string) => values.find((row) => row.key === key)?.value ?? null;
      // A PASS covers only what was compared. Read the counts and the notes with it.
      ctx.report(featureLineId, {
        status: value("status"),
        curbLines: value("checked_curb_lines"),
        raisedSolids: value("raised_solids"),
        conflicts: issues.filter((issue) => issue.severity === "error").map((issue) => issue.message),
        compared: issues.filter((issue) => issue.severity !== "error").map((issue) => issue.message),
      });
    }
  },
});
