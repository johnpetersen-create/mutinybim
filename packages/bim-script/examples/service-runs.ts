/**
 * Run npm run example -- service-runs --showcase on a disposable Showcase.
 * Inspect first, then preview clearing or restoring the overhead EMT span.
 * No drops, complete route, fill or code compliance are inferred.
 */
import { defineScript, electrical, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    step: {
      type: "choice", label: "Feeder assignment", default: "inspect",
      choices: [
        { value: "inspect", label: "Inspect assigned segments" },
        { value: "schedule", label: "Declare Schedule 40 on E-104 duct bank way R1C1" },
        { value: "clear", label: "Clear the HP-1 assignment" },
        { value: "restore", label: "Assign the HP-1 span" },
      ],
    },
  },
  run(ctx, { step }) {
    const feeder = "fdr-hp1";
    const segment = "hp1-raceway-s1";
    if (!ctx.model.find(feeder) || !ctx.model.find(segment) || !ctx.model.find("fdr-t1")) {
      if (step !== "inspect") throw new Error("Use a disposable Showcase with the HP-1 span.");
      ctx.report("Service runs", "Open Showcase to inspect HP-1 and T-1.");
      return;
    }
    if (step === "schedule") {
      ctx.note({ publicNote: "Record below-grade Schedule 40 PVC on both segments of duct bank way R1C1 on E-104." });
      for (const id of ["db-1-r1c1-s1", "db-1-r1c1-s2"]) {
        electrical.setRacewayInstallation(ctx, id, { grade: "below", pvcSchedule: "40" });
        const run = ctx.model.get(id);
        if (run.kind === "run_segment") ctx.report(id, run.values ?? {});
      }
    }
    if (step === "clear" || step === "restore") {
      ctx.note({ publicNote: step === "clear"
        ? "Remove the HP-1 span assignment for coordination review. Keep the physical raceway."
        : "Restore the HP-1 overhead span assignment for coordination. Drops remain unmodeled." });
      routes.assignServiceRuns(ctx, feeder, step === "clear" ? [] : [segment]);
    }
    ctx.report("Assigned spans only", {
      hp1: routes.serviceRuns(ctx, feeder),
      transformer: routes.serviceRuns(ctx, "fdr-t1"),
    });
  },
});
