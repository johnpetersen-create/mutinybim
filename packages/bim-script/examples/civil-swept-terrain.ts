// Run with npm run example -- civil-swept-terrain --showcase.
// C-107 compares ramp grades. C-108 isolates cross slope, crest clearance,
// a trench, gaps in the ground and both overhangs. Each route checks one limit.
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true, kinds: ["civil.feature_line", "civil.grading_surface", "zone", "slab", "room", "space"],
    calc: ["civil.swept_path"],
  },
  parameters: {},
  run(ctx) {
    ctx.label("Check preset and custom vehicle terrain on C-107 and C-108");
    const ramp = { surfaceId: "gs-c107-ramp", maxGradePct: 10 };
    const routes = [
      ["fl-c107-a", ramp],
      ["fl-c107-b", ramp],
      ["fl-c108-cross", { surfaceId: "gs-c108-cross", maxCrossSlopePct: 3 }],
      ["fl-c108-crest", { surfaceId: "gs-c108-crest", groundClearanceMm: 250 }],
      ["fl-c108-grade-gap", { surfaceId: "gs-c108-grade-gap", maxGradePct: 5 }],
      ["fl-c108-mild-gap", { surfaceId: "gs-c108-mild-gap", maxGradePct: 5 }],
      ["fl-c108-front", { surfaceId: "gs-c108-front", approachAngleDeg: 5 }],
      ["fl-c108-rear", { surfaceId: "gs-c108-rear", departureAngleDeg: 5 }],
    ] as const;
    for (const [featureLineId, terrain] of routes) {
      if (!ctx.model.find(featureLineId)) {
        ctx.report(featureLineId, "Route missing. Open Showcase C-107 and C-108 to run this check.");
        continue;
      }
      const result = civil.sweptPath(ctx, { vehicle: "su_30", featureLineId, terrain });
      if (!result.ok) throw new Error(result.reason);
      const value = (key: string) => result.run.values.find(row => row.key === key)?.value ?? null;
      ctx.report(featureLineId, {
        ...terrain, status: value("status"), peakGradePct: value("terrain_peak_grade_pct"),
        firstConflictMm: value("terrain_first_conflict_mm"),
        findings: result.run.issues.filter(issue => issue.severity === "error").map(issue => issue.message),
      });
    }

    // One read-time custom vehicle on the same 12% ramp (C-107 route B).
    // This does not change the saved line or assign an engineering design limit.
    if (ctx.model.find("fl-c107-b")) {
      const vehicle = {
        id: "yard-18", name: "Synthetic yard truck", widthFt: 8, trackWidthFt: 6.5, wheelbaseFt: 18,
        frontOverhangFt: 5, rearOverhangFt: 5, maxSteerAngleDeg: 33,
      };
      const result = civil.sweptPath(ctx, { vehicle, featureLineId: "fl-c107-b", terrain: ramp });
      if (!result.ok) throw new Error(result.reason);
      const value = (key: string) => result.run.values.find(row => row.key === key)?.value ?? null;
      // Identify the supplied vehicle here. The public CalcRun exposes values and issues.
      ctx.report("C-107 route B · custom yard truck", {
        vehicleId: vehicle.id, vehicleSource: "custom", trackWidthFt: vehicle.trackWidthFt, surfaceId: ramp.surfaceId,
        maxGradePct: ramp.maxGradePct, status: value("status"), peakGradePct: value("terrain_peak_grade_pct"),
        firstConflictMm: value("terrain_first_conflict_mm"),
        findings: result.run.issues.filter(issue => issue.severity === "error").map(issue => issue.message),
      });
    }

    // Keep identical body and route; only wheel centres differ at the shoulder.
    if (ctx.model.find("fl-c108-cross")) {
      const vehicle = {
        id: "cross-truck", name: "Synthetic SU-30 geometry", widthFt: 8, wheelbaseFt: 20,
        frontOverhangFt: 4, rearOverhangFt: 6, maxSteerAngleDeg: 31.5,
      };
      const terrain = { surfaceId: "gs-c108-cross", maxCrossSlopePct: 3 };
      const compare = (spec: typeof vehicle & { trackWidthFt?: number }) => {
        const result = civil.sweptPath(ctx, { vehicle: spec, featureLineId: "fl-c108-cross", terrain });
        if (!result.ok) throw new Error(result.reason);
        const value = (key: string) => result.run.values.find(row => row.key === key)?.value ?? null;
        return { status: value("status"), firstConflictMm: value("terrain_first_conflict_mm") };
      };
      ctx.report("C-108 shoulder · measured wheel spacing", {
        assumed: compare(vehicle),
        measured: compare({ ...vehicle, trackWidthFt: 1800 / 304.8 }),
      });
    }

    // Identical path, measured wheel centres and four-face decoded geometry.
    // Alternate stored surfaces differ only in face order or the seam control.
    if (ctx.model.find("fl-c108-seam")) {
      const vehicle = { id:"seam-carrier",name:"Synthetic seam carrier",widthFt:2500/304.8,trackWidthFt:2200/304.8,
        wheelbaseFt:4000/304.8,frontOverhangFt:800/304.8,rearOverhangFt:900/304.8,maxSteerAngleDeg:32 };
      const compare = (suffix: string) => {
        const surfaceId = "gs-c108-seam-" + suffix;
        const result = civil.sweptPath(ctx,{vehicle,featureLineId:"fl-c108-seam",terrain:{surfaceId,maxCrossSlopePct:2}});
        if (!result.ok) throw new Error(result.reason);
        const value = (key: string) => result.run.values.find(row=>row.key===key)?.value??null;
        return {surfaceId,status:value("status"),firstConflictMm:value("terrain_first_conflict_mm"),
          findings:result.run.issues.filter(issue=>issue.severity==="error").map(issue=>issue.message)};
      };
      ctx.report("C-108 sampled seam · same face geometry in reversed order",{
        lowFirst:compare("low"),highFirst:compare("high"),exactStep:compare("exact"),equalHeight:compare("flat"),
      });
    }

    // The 880 mm trench lies between the 10 ft and 15 ft stations.
    const featureLineId = "fl-c108-trench";
    if (ctx.model.find(featureLineId)) {
      const terrain = { surfaceId: "gs-c108-trench", maxGradePct: 6 };
      const compare = (options: { stepFt?: number; terrain?: typeof terrain }) => {
        const result = civil.sweptPath(ctx, { vehicle: "su_30", featureLineId, ...options });
        if (!result.ok) throw new Error(result.reason);
        const value = (key: string) => result.run.values.find(row => row.key === key)?.value ?? null;
        return { status: value("status"), firstConflictMm: value("terrain_first_conflict_mm") };
      };
      ctx.report("C-108 trench · 5 ft request", {
        ...terrain, planOnly: compare({ stepFt: 5 }), defaultTerrain: compare({ terrain }),
        coarseTerrain: compare({ terrain, stepFt: 5 }),
      });
    } else {
      ctx.report(featureLineId, "Route missing. Open Showcase C-108 to compare terrain sampling.");
    }
  },
});
