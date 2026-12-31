import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import {
  evaluateCrossingClearances,
  evaluateRunCoverDepth,
  findRunCrossings,
  resolveServiceHandoffs,
  siteOf,
  type ModelState,
  type PackReadDef,
} from "@permitzip/bim-pack/runtime";
import { readSavedBucketCuts } from "./bucket-replay";
import { readBucketHaul } from "./bucket-receipts";
import { inletOverloadFindings, slopeFindings } from "./checks";
import { unitSystemOf } from "@permitzip/bim-kernel";
import { CIVIL_STORM_SERVICE } from "./ids";
import { readFeatureLines, resolveFeatureLinePoints } from "./feature-lines";
import { generateGradingAnnotations } from "./grading-annotations";
import { civilElevationReferenceOf } from "./vertical-datum";
import { evaluateGradingDiagnostics } from "./grading-checks";
import { solveStormHydraulics, type StormHydraulicsResult } from "./hec22";
import { DEFAULT_IDF_CURVES, returnPeriodIssue } from "./hydrology";
import { exportLandXmlPipeNetworks } from "./landxml-networks";
import { solveStormNetwork, stormOptionsIn } from "./network";
import { GRADING_SURFACE_KIND, gradingSurfaceStats, readGradingSurfaces } from "./surfaces";
import { analyzeSiteUtilities, requiredCoverMm, resolveGradingSurfaceEvaluator, segmentCenterFromInvertsMm, segmentEndInvertsMm, segmentOuterDiamMm } from "./utility-checks";
import { CIVIL_UTILITY_GROUND_PROFILE_READ } from "./utility-ground-profile";
import { CIVIL_CAD_UTILITY_REVISION_READ } from "./cad-utility-revision";
import { CIVIL_CAD_SURVEY_REGRADE_READ } from "./cad-survey-regrade";
import { CIVIL_CAD_SURVEY_NEW_PIPE_READ } from "./cad-survey-new-pipe";
import { CIVIL_CAD_SURVEY_JOIN_READ } from "./cad-survey-join";
import { evaluateSiteStatistics } from "./site-zoning";
import { evaluateEscPlan } from "./esc";
import { CIVIL_CLEAR_VISION_READ } from "./clear-vision";
import { CIVIL_PATH_REVIEW_READ } from "./path-review";
import { CIVIL_PLANT_SHADE_READ } from "./plant-shade";
import { evaluateLandscaping } from "./landscaping";
import { CIVIL_IRRIGATION_PLAN_READ } from "./irrigation";
import { CIVIL_PLANT_SPREAD_READ } from "./plant-spread";
import { CIVIL_AREA_GROUND_READ } from "./area-ground";
import { CIVIL_PLANT_LIST_READ } from "./plant-list";
import { CIVIL_SITE_CONSTRAINTS_READ, CIVIL_SITE_EVIDENCE_PINS_READ } from "./site-constraints";
import { CIVIL_POOL_REPORT_READ } from "./pool-report";
import { CIVIL_ROAD_GROUND_READ } from "./road-grading";
import { CIVIL_JUNCTION_REPORT_READ, CIVIL_ROAD_NETWORK_READ } from "./road-junction-report";
import { CIVIL_ROAD_REPORT_READ } from "./road-report";
import { CIVIL_ROAD_POINTS_READ } from "./road-points";
import { CIVIL_SLOPE_TIE_IN_READ } from "./slope-tie-in";
import { CIVIL_SITE_YIELD_READ } from "./site-yield";
import { CIVIL_SITE_YIELD_MASSING_PLAN_READ } from "./site-yield-massing";
import { CIVIL_MASSING_FIT_READ } from "./massing-fit";
import { CIVIL_MASSING_COMPARE_READ } from "./massing-compare";
import { CIVIL_ZONING_ENVELOPE_READ } from "./zoning-envelope";
import { CIVIL_CHECK_ZONING_READ } from "./zoning-check";
import { CIVIL_FEATURE_LINE_EXCHANGE_READ } from "./feature-line-exchange";
import { CIVIL_STREET_REFERENCE_READ } from "./street-reference";
import { readTerrainWallContact, TERRAIN_WALL_CONTACT_KIND } from "./terrain-wall-intent";
import { evaluateTerrainWallContact, terrainWallReadIssue } from "./wall-terrain-checks";

/**
 * Pure model reads contributed by the Civil add-on (`PACK_READ_POINT`),
 * callable from any bim-script via `ctx.read("civil.storm_network", ...)`
 * or `ctx.read("civil.grading_surfaces")`.
 */

function readOptionalId(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const id = (input as { elementId?: unknown }).elementId;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

function round(n: number, digits = 3): number {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
}

function traceDownstream(startId: string, downstream: ReadonlyMap<string, string | null>): readonly string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let cur: string | null | undefined = startId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    path.push(cur);
    cur = downstream.get(cur);
  }
  return path;
}

function collectUpstream(startId: string, upstream: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>([startId]);
  const queue = [...(upstream.get(startId) ?? [])];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);
    for (const next of upstream.get(cur) ?? []) queue.push(next);
  }
  return out;
}

export const CIVIL_STORM_NETWORK_READ: PackReadDef = {
  id: "civil.storm_network",
  label: "Civil storm network (follow the water: structures, catchments, pipes, runoff & findings)",
  run(model: ModelState, input: unknown) {
    const solved = solveStormNetwork(model.elements, stormOptionsIn(unitSystemOf(model)));
    const findings = [...inletOverloadFindings(solved), ...slopeFindings(solved)];
    const structureNames = new Map(solved.site.structures.map((s) => [s.id, s.name] as const));
    const focusId = readOptionalId(input);

    const structures = solved.site.structures.map((s) => {
      const surfaceCfs = solved.surfaceRunoff.get(s.id);
      const totalCfs = solved.totalRunoff.get(s.id);
      const next = solved.downstream.get(s.id);
      const part = model.elements[s.id];
      const values = part?.kind === "part" ? part.values : {};
      return {
        id: s.id,
        name: s.name,
        classId: s.classId,
        structureKind: values["civil.structure_kind"] ?? null,
        sump_elevation_mm: values["civil.sump_elevation_mm"] ?? null,
        orifice_diameter_mm: values["civil.orifice_diameter_mm"] ?? null,
        storage_m3: values["civil.storage_m3"] ?? null,
        rim_ft: s.rim === null ? null : round(to(s.rim, "ft"), 2),
        invert_ft: s.invert === null ? null : round(to(s.invert, "ft"), 2),
        inlet_capacity_cfs: s.capacity === null ? null : round(to(s.capacity, "cfs"), 2),
        surface_runoff_cfs: surfaceCfs === undefined ? null : round(to(surfaceCfs, "cfs"), 3),
        total_runoff_cfs: totalCfs === undefined ? null : round(to(totalCfs, "cfs"), 3),
        downstreamId: next ?? null,
        downstreamName: next ? (structureNames.get(next) ?? next) : null,
      };
    });

    const catchments = solved.site.catchments.map((c) => {
      const q = solved.catchmentRunoff.get(c.id);
      return {
        id: c.id,
        name: c.name,
        area_ft2: round(to(c.area, "ft2"), 1),
        area_ac: round(to(c.area, "acre"), 4),
        c: c.c,
        cFrom: c.cFrom,
        drainsToId: c.drainsTo,
        drainsToName: c.drainsTo ? (structureNames.get(c.drainsTo) ?? c.drainsTo) : null,
        runoff_cfs: q === undefined ? null : round(to(q, "cfs"), 3),
      };
    });

    const pipes = solved.pipes.map((p) => {
      const rawPipe = solved.site.pipes.find((sp) => sp.id === (solved.runs.segmentOf.get(p.id) ?? p.id));
      return {
        id: p.id,
        fromId: p.from,
        fromName: structureNames.get(p.from) ?? p.from,
        toId: p.to,
        toName: structureNames.get(p.to) ?? p.to,
        diameter_in: rawPipe?.diameter ? round(to(rawPipe.diameter, "in"), 1) : null,
        material: rawPipe?.material ?? null,
        length_ft: round(to(p.length, "ft"), 2),
        upstream_invert_mm: p.gravity?.upstreamInvertMm ?? null,
        downstream_invert_mm: p.gravity?.downstreamInvertMm ?? null,
        slope_pct: p.gravity?.slope === null || p.gravity?.slope === undefined ? null : round(p.gravity.slope * 100, 3),
        meetsMinSlope: p.gravity ? p.gravity.status !== "too_flat" : null,
        flow_cfs: p.flow === null ? null : round(to(p.flow, "cfs"), 3),
        capacity_cfs: p.capacity === null ? null : round(to(p.capacity, "cfs"), 3),
      };
    });

    const focus = focusId
      ? (() => {
          const catchment = solved.site.catchments.find((c) => c.id === focusId);
          const startNode = catchment?.drainsTo ?? (solved.downstream.has(focusId) ? focusId : null);
          const downstreamIds = startNode ? traceDownstream(startNode, solved.downstream) : [];
          const upstreamIds = startNode ? collectUpstream(startNode, solved.upstream) : [];
          const upstreamSet = new Set([startNode, ...upstreamIds].filter((v): v is string => v !== null));
          const contributingCatchmentIds = solved.site.catchments
            .filter((c) => c.drainsTo !== null && upstreamSet.has(c.drainsTo))
            .map((c) => c.id);
          return {
            elementId: focusId,
            upstreamStructureIds: upstreamIds,
            downstreamPathIds: downstreamIds,
            contributingCatchmentIds,
          };
        })()
      : null;

    return {
      design_intensity_in_per_h: solved.intensity === null ? null : round(to(solved.intensity, "in/h"), 2),
      min_slope_pct: round(to(solved.minSlope, "%"), 2),
      outfallIds: solved.outfalls,
      structures,
      catchments,
      pipes,
      findings: findings.map((f) => ({ rule: f.rule, severity: f.severity, elementIds: f.elementIds, message: f.message })),
      problems: solved.problems,
      ...(focus ? { focus } : {}),
    };
  },
};

export const CIVIL_REPLAY_BUCKET_CUTS_READ: PackReadDef = {
  id: "civil.replay_bucket_cuts",
  label: "Rebuild proposed terrain from the original uncut surface and its saved cuts",
  run: readSavedBucketCuts,
};

export const CIVIL_GRADING_SURFACES_READ: PackReadDef = {
  id: "civil.grading_surfaces",
  label: "Civil LandXML grading TIN surfaces (metadata, bounds, plan area, and what bucket cuts hauled)",
  run(model: ModelState) {
    const { surfaces, problems } = readGradingSurfaces(model.elements);
    const damaged: string[] = [];
    return {
      surfaces: surfaces.map((s) => {
        const stats = gradingSurfaceStats(s);
        const bucket = readBucketHaul(model.elements[s.id] ?? {});
        if (!bucket) damaged.push(`${s.name}: the bites saved on this surface can't be read, so its haul isn't totalled.`);
        return {
          id: s.id,
          name: s.name,
          role: s.role,
          linearUnit: s.linearUnit,
          sourceLinearUnit: s.sourceLinearUnit,
          points: s.points.length,
          faces: s.faces.length,
          plan_area_ft2: stats ? round(stats.planAreaM2 * 10.763910416709722, 1) : 0,
          min_elevation_ft: stats ? round(stats.minElevationMm / 304.8, 2) : null,
          max_elevation_ft: stats ? round(stats.maxElevationMm / 304.8, 2) : null,
          ...(bucket?.haul.length ? bucket : {}),
        };
      }),
      problems: [...problems, ...damaged],
    };
  },
};

/** The largest distance `civil.slope_tie_in` searches too. One far longer overflows, or keeps the search for close pipes from finishing. */
const MAX_LIMIT_MM = 1_000_000;

/** A minimum these reads check against. `kitOption` is what a script calls it, where that isn't the read's own name. */
function limit(unit: "ft" | "in", kitOption?: string) {
  const most = MAX_LIMIT_MM / (unit === "ft" ? 304.8 : 25.4);
  // Rounded down, so the number to try is one it takes.
  const error = `${kitOption ? `${kitOption} is ` : ""}over the limit of 1,000,000 mm. Try ${(Math.floor(most * 10) / 10).toLocaleString("en-US")} ${unit} or less.`;
  return z.number({ error: ({ input }) => (input === Infinity ? error : undefined) }).nonnegative().max(most, { error }).optional();
}

const siteDiagnosticsInput = z.strictObject({
  surfaceId: z.string().optional(), minCoverFt: limit("ft"), minVerticalClearanceIn: limit("in"), minHorizontalClearanceFt: limit("ft"),
});
const siteUtilitiesInput = z.strictObject({
  surfaceId: z.string().optional(),
  minWaterCoverFt: limit("ft", "waterCover"), minSanitaryCoverFt: limit("ft", "sewerCover"),
  minStormCoverFt: limit("ft", "stormCover"), minDryUtilityCoverFt: limit("ft", "dryCover"),
  minHorizontalSeparationFt: limit("ft", "minHorizontalSep"), minVerticalSeparationIn: limit("in", "minVerticalSep"),
});

function badInput(error: z.ZodError): { readonly refused: string } {
  const issue = error.issues[0];
  return { refused: [issue?.path.join("."), issue?.message].filter(Boolean).join(": ") };
}

const noSurface = (id: string) => ({
  refused: `There's no finished grading surface ${id} to measure cover to. Check the id, and that the script reads "${GRADING_SURFACE_KIND}".`,
});

export const CIVIL_SITE_DIAGNOSTICS_READ: PackReadDef = {
  id: "civil.site_diagnostics",
  label: "Civil site CRS, terrain cover depth along runs, 3D utility crossings, and cross-service handoffs",
  run(model: ModelState, input: unknown) {
    const parsed = siteDiagnosticsInput.safeParse(input ?? {});
    if (!parsed.success) return badInput(parsed.error);
    const { surfaceId, minCoverFt = 2.5, minVerticalClearanceIn: minVerticalIn = 18, minHorizontalClearanceFt: minHorizontalFt = 10 } = parsed.data;

    const site = siteOf(model);
    const ground = resolveGradingSurfaceEvaluator(model.elements, surfaceId);
    if (surfaceId !== undefined && ground.surfaceId === null) return noSurface(surfaceId);
    const surfaceElevationAt = ground.elevationAt ?? (() => null);

    const solved = solveStormNetwork(model.elements);
    const coverChecks = solved.site.pipes.map((p) => {
      const seg = model.elements[p.id];
      if (!seg || seg.kind !== "run_segment") return null;
      const surfaceProfile = ground.profileAlong?.(seg.start, seg.end);
      const system = model.elements[seg.systemId];
      const requiredMm = requiredCoverMm(seg, system?.kind === "mep_system" ? system : undefined, CIVIL_STORM_SERVICE, { minStormCoverFt: minCoverFt });
      const res = evaluateRunCoverDepth(seg, surfaceElevationAt, {
        ...(surfaceProfile ? { surfaceProfile } : {}),
        minCoverMm: requiredMm,
        endInvertsMm: segmentEndInvertsMm(seg, model.elements, segmentOuterDiamMm(seg)),
      });
      return {
        segmentId: p.id,
        length_ft: round(res.lengthMm / 304.8, 2),
        min_cover_ft: res.minCoverMm === null ? null : round(res.minCoverMm / 304.8, 2),
        max_cover_ft: res.maxCoverMm === null ? null : round(res.maxCoverMm / 304.8, 2),
        min_trench_ft: res.minTrenchDepthMm === null ? null : round(res.minTrenchDepthMm / 304.8, 2),
        max_trench_ft: res.maxTrenchDepthMm === null ? null : round(res.maxTrenchDepthMm / 304.8, 2),
        ground_missing_ft: round(res.uncoveredLengthMm / 304.8, 2),
        required_cover_ft: round(requiredMm / 304.8, 2),
        meets_min_cover: res.meetsMinCover,
      };
    }).filter((row): row is NonNullable<typeof row> => row !== null);

    const minVerticalMm = to(qty("length", minVerticalIn, "in"), "mm");
    const minHorizontalMm = to(qty("length", minHorizontalFt, "ft"), "mm");
    const crossings = findRunCrossings(model.elements, {
      systemKindsA: [CIVIL_STORM_SERVICE],
      includeSameSystem: false,
      minHorizontalClearanceMm: minHorizontalMm,
      centerlineZMm: segmentCenterFromInvertsMm,
    });
    const violations = evaluateCrossingClearances(crossings, { minVerticalMm, minHorizontalMm });
    const handoffs = resolveServiceHandoffs(model.elements);

    return {
      crs: site.crs ?? null,
      proposed_surface_ids: ground.proposedIds,
      min_cover_threshold_ft: minCoverFt,
      cover_checks: coverChecks,
      crossings: crossings.map((c) => ({
        kind: c.kind,
        segmentAId: c.segmentAId,
        segmentBId: c.segmentBId,
        systemKindA: c.systemKindA,
        systemKindB: c.systemKindB,
        station_a_ft: round(c.stationAMm / 304.8, 2),
        vertical_clearance_in: round(c.verticalClearanceMm / 25.4, 2),
        horizontal_clearance_ft: round(c.horizontalClearanceMm / 304.8, 2),
        above: c.above,
      })),
      crossing_violations: violations.map((v) => ({
        kind: v.kind,
        segmentAId: v.crossing.segmentAId,
        segmentBId: v.crossing.segmentBId,
        message: v.message,
      })),
      handoffs: handoffs.map((h) => ({
        linkId: h.linkId,
        fromElementId: h.fromElementId,
        fromSystemKind: h.fromSystemKind,
        toElementId: h.toElementId,
        toSystemKind: h.toSystemKind,
      })),
    };
  },
};

const stormHydraulicsInput = z.strictObject({
  returnPeriodYr: z.number().positive().optional(),
  useIdf: z.boolean().default(true),
  tailwaterElevFt: z.number().optional(),
  minFreeboardFt: z.number().optional(),
  /** The site's own rainfall depths for `returnPeriodYr`, in place of the built-in table. */
  depths: z.array(z.strictObject({ durationMin: z.number().positive(), depthIn: z.number().positive() })).min(1).optional(),
}).superRefine(({ depths, returnPeriodYr, useIdf }, ctx) => {
  if (!depths) return;
  if (returnPeriodYr === undefined) ctx.addIssue({ code: "custom", path: ["returnPeriodYr"], message: "say which return period the rainfall depths are for, in years" });
  if (!useIdf) ctx.addIssue({ code: "custom", path: ["useIdf"], message: "false uses the storm system's design intensity, so leave out the rainfall depths or useIdf" });
});

/** Which rain the answer rests on, in words. */
function rainfallUsed(solved: StormHydraulicsResult) {
  if (solved.rainfallDepths) {
    return {
      source: "site_depths",
      note: `The ${solved.returnPeriodYr}-year rainfall depths given. Between two durations the depth is read on log scales for both depth and time (log-log), then divided by the time.`,
      depths: solved.rainfallDepths.map((d) => ({ duration_min: d.durationMin, depth_in: round(to(d.depth, "in"), 4) })),
    };
  }
  if (!solved.useIdf) return { source: "design_intensity", note: "The storm system's own design intensity, the same for every pipe." };
  return {
    source: "synthetic_table",
    note: `The add-on's built-in ${solved.returnPeriodYr}-year rainfall, which is made up and not for this site. For permit work, give the site's own depths, such as NOAA Atlas 14.`,
  };
}

export const CIVIL_STORM_HYDRAULICS_READ: PackReadDef = {
  id: "civil.storm_hydraulics",
  label: "FHWA HEC-22 storm pipe capacity (Tc/IDF/CA) and HGL/EGL backwater results",
  run(model: ModelState, input: unknown) {
    const parsed = stormHydraulicsInput.safeParse(input ?? {});
    if (!parsed.success) return badInput(parsed.error);
    const { returnPeriodYr = 10, useIdf, tailwaterElevFt, minFreeboardFt, depths } = parsed.data;
    const uncovered = useIdf && !depths ? returnPeriodIssue(DEFAULT_IDF_CURVES, returnPeriodYr) : null;
    if (uncovered) return { refused: `${uncovered}. Give a return period it covers, or set useIdf to false to use the storm system's design intensity` };
    let solved: StormHydraulicsResult;
    try {
      solved = solveStormHydraulics(model.elements, {
        returnPeriodYr,
        useIdf,
        units: unitSystemOf(model),
        ...(tailwaterElevFt !== undefined ? { tailwaterElevFt } : {}),
        ...(minFreeboardFt !== undefined ? { minFreeboardFt } : {}),
        ...(depths ? { rainfallDepths: depths.map((d) => ({ durationMin: d.durationMin, depth: qty("length", d.depthIn, "in") })) } : {}),
      });
    } catch (err) {
      // Depths that no storm could have, or that miss a duration this network needs.
      if (depths && err instanceof RangeError) return { refused: err.message.replace(/^\[[^\]]+\] /, "") };
      throw err;
    }
    return {
      return_period_yr: solved.returnPeriodYr,
      use_idf: solved.useIdf,
      rainfall: rainfallUsed(solved),
      pipe_capacity: solved.pipeCapacity.map((r) => ({
        pipeId: r.pipeId,
        from: r.fromName,
        to: r.toName,
        inc_ac: round(r.incAc, 4),
        total_ac: round(r.totalAc, 4),
        c: round(r.c, 2),
        incr_ca: round(r.incrCa, 4),
        accum_ca: round(r.accumCa, 4),
        inlet_time_min: round(r.inletTimeMin, 2),
        intensity_in_per_hr: round(r.intensityInPerHr, 2),
        incr_q_cfs: round(r.incrQ, 3),
        accum_q_cfs: round(r.accumQ, 3),
        inv_upper_ft: round(r.invUpperFt, 2),
        inv_lower_ft: round(r.invLowerFt, 2),
        length_ft: round(r.lengthFt, 2),
        slope_pct: round(r.slopePct, 2),
        diam_in: round(r.diamIn, 1),
        vel_fps: round(r.velFps, 2),
        cap_cfs: round(r.capCfs, 2),
        pipe_time_min: round(r.pipeTimeMin, 2),
        surcharged: r.surcharged,
      })),
      hgl: solved.hgl.map((r) => ({
        pipeId: r.pipeId,
        structId: r.structName,
        diam_in: round(r.diamIn, 1),
        q_cfs: round(r.qCfs, 3),
        length_ft: round(r.lengthFt, 2),
        vel_fps: round(r.velFps, 2),
        dn_ft: round(r.dnFt, 2),
        dc_ft: round(r.dcFt, 2),
        vel_head_ft: round(r.velHeadFt, 3),
        egl_out_ft: round(r.eglOutFt, 2),
        hgl_out_ft: round(r.hglOutFt, 2),
        sf_ft_per_ft: round(r.sfFtPerFt, 5),
        pipe_loss_ft: round(r.pipeLossFt, 3),
        egl_in_ft: round(r.eglInFt, 2),
        hgl_in_ft: round(r.hglInFt, 2),
        ea_ft: round(r.eaFt, 3),
        egl_adj_ft: round(r.eglAdjFt, 2),
        us_toc_ft: r.usTocFt === null ? null : round(r.usTocFt, 2),
        surface_elev_ft: r.surfaceElevFt === null ? null : round(r.surfaceElevFt, 2),
        freeboard_ft: r.freeboardFt === null ? null : round(r.freeboardFt, 2),
        surcharged: r.surcharged,
      })),
      structures: solved.structures.map((s) => ({
        id: s.id,
        name: s.name,
        classId: s.classId,
        tc_min: round(s.tcMin, 2),
        intensity_in_per_hr: round(s.intensityInPerHr, 2),
        accum_q_cfs: round(s.accumQ, 3),
        hgl_ft: s.hglFt === null ? null : round(s.hglFt, 2),
        egl_ft: s.eglFt === null ? null : round(s.eglFt, 2),
        freeboard_ft: s.freeboardFt === null ? null : round(s.freeboardFt, 2),
      })),
      problems: solved.problems,
    };
  },
};

export const CIVIL_GRADING_DIAGNOSTICS_READ: PackReadDef = {
  id: "civil.grading_diagnostics",
  label: "Civil feature lines, live grading spot/slope annotations, and ADA/drainage/ponding findings",
  run(model, input, scope) {
    const opts = typeof input === "object" && input !== null ? (input as { surfaceId?: unknown; elevations?: unknown; minPondingDepthMm?: unknown }) : {};
    const surfaceId = typeof opts.surfaceId === "string" && opts.surfaceId.trim() ? opts.surfaceId.trim() : undefined;
    const { featureLines, problems } = readFeatureLines(model.elements);
    const threshold = opts.minPondingDepthMm === undefined ? undefined :
      typeof opts.minPondingDepthMm === "number" ? opts.minPondingDepthMm : NaN;
    const missing = scope?.complete ? [] : [GRADING_SURFACE_KIND, "part", "slab"].filter(kind => !scope?.holdsAll(kind));
    const issue = missing.length ? `Ponding not proven. Add ${missing.join(", ")} to reads.kinds.` : undefined;
    const { findings, ponding } = evaluateGradingDiagnostics(model.elements, {
      units: unitSystemOf(model), minPondingDepthMm: threshold,
    }, issue);
    const annotations = generateGradingAnnotations(model.elements, {
      units: unitSystemOf(model),
      elevations: civilElevationReferenceOf(opts.elevations),
      ...(surfaceId ? { surfaceId } : {}),
    });
    return {
      feature_lines: featureLines.map((fl) => {
        const pts = resolveFeatureLinePoints(fl, model.elements);
        const zs = pts.map((p) => p.elevationMm);
        return {
          id: fl.id,
          name: fl.name,
          role: fl.role,
          closed: fl.closed,
          vertex_count: fl.vertices.length,
          min_elev_ft: zs.length > 0 ? round(Math.min(...zs) / 304.8, 2) : null,
          max_elev_ft: zs.length > 0 ? round(Math.max(...zs) / 304.8, 2) : null,
        };
      }),
      spot_count: annotations.spots.length,
      /** The vertical datum spot labels print in, or null for project elevations. */
      elevation_datum: annotations.datum,
      spot_units: unitSystemOf(model) === "metric" ? "m" : "ft",
      feature_line_elevations: "project",
      spot_labels: annotations.spots.slice(0, 200).map((spot) => spot.label),
      slope_arrow_count: annotations.slopeArrows.length,
      // Geometry and quantities remain exact model mm/mm²/mm³, not display units.
      ponding: ponding.filter(s => surfaceId === undefined || s.surfaceId === surfaceId),
      findings: findings.map((f) => ({
        rule: f.rule,
        severity: f.severity,
        elementIds: f.elementIds,
        message: f.message,
      })),
      problems: issue ? [...problems, issue] : problems,
    };
  },
};

export const CIVIL_SITE_UTILITIES_READ: PackReadDef = {
  id: "civil.site_utilities",
  label: "Civil site utilities (water, fire main, sanitary, dry utilities): pipes, appurtenances, cover, separation, handoffs, and quantity takeoffs",
  run(model: ModelState, input: unknown) {
    const parsed = siteUtilitiesInput.safeParse(input ?? {});
    if (!parsed.success) return badInput(parsed.error);
    const { surfaceId, minWaterCoverFt, minSanitaryCoverFt, minStormCoverFt, minDryUtilityCoverFt, minHorizontalSeparationFt, minVerticalSeparationIn } = parsed.data;
    const analysis = analyzeSiteUtilities(model, {
      units: unitSystemOf(model),
      ...(surfaceId !== undefined ? { surfaceId } : {}),
      ...(minWaterCoverFt !== undefined ? { minWaterCoverFt } : {}),
      ...(minSanitaryCoverFt !== undefined ? { minSanitaryCoverFt } : {}),
      ...(minStormCoverFt !== undefined ? { minStormCoverFt } : {}),
      ...(minDryUtilityCoverFt !== undefined ? { minDryUtilityCoverFt } : {}),
      ...(minHorizontalSeparationFt !== undefined ? { minHorizontalSeparationMm: minHorizontalSeparationFt * 304.8 } : {}),
      ...(minVerticalSeparationIn !== undefined ? { minVerticalSeparationMm: minVerticalSeparationIn * 25.4 } : {}),
    });
    if (surfaceId !== undefined && analysis.surfaceId === null) return noSurface(surfaceId);
    return {
      surfaceId: analysis.surfaceId,
      surfaceRole: analysis.surfaceRole,
      pipes: analysis.pipes.map((p) => ({
        segmentId: p.segmentId,
        serviceKind: p.serviceKind,
        diameter_in: round(p.diameterIn, 2),
        length_ft: round(p.lengthFt, 2),
        materialId: p.materialId,
        slope_pct: round(p.slopePct, 2),
        min_cover_ft: p.minCoverFt === null ? null : round(p.minCoverFt, 2),
        max_trench_ft: p.maxTrenchDepthFt === null ? null : round(p.maxTrenchDepthFt, 2),
        ground_missing_ft: p.groundMissingFt === null ? null : round(p.groundMissingFt, 2),
        meets_min_cover: p.meetsMinCover,
        velocity_fps: p.velocityFps === null ? null : round(p.velocityFps, 2),
      })),
      structures: analysis.structures.map((s) => ({
        elementId: s.elementId,
        classId: s.classId,
        mark: s.mark,
        rim_ft: s.rimElevationFt === null ? null : round(s.rimElevationFt, 2),
        invert_ft: s.invertElevationFt === null ? null : round(s.invertElevationFt, 2),
        surface_ft: s.surfaceElevationFt === null ? null : round(s.surfaceElevationFt, 2),
      })),
      crossings: analysis.crossings.map((c) => ({
        kind: c.crossing.kind,
        segmentAId: c.crossing.segmentAId,
        segmentBId: c.crossing.segmentBId,
        systemKindA: c.crossing.systemKindA,
        systemKindB: c.crossing.systemKindB,
        horizontal_clearance_ft: round(c.horizontalClearanceFt, 2),
        vertical_clearance_in: round(c.verticalClearanceIn, 2),
        sewer_above_water: c.sewerAboveWater,
        compliant: c.compliant,
        message: c.message,
      })),
      cover_issues: analysis.coverIssues.map((ci) => ({
        segmentId: ci.segmentId,
        serviceKind: ci.serviceKind,
        min_cover_ft: round(ci.minCoverFt, 2),
        required_cover_ft: round(ci.requiredCoverFt, 2),
        shortfall_ft: round(ci.shortfallFt, 2),
      })),
      handoffs: analysis.handoffs.map((h) => ({
        linkId: h.linkId,
        fromElementId: h.fromElementId,
        fromSystemKind: h.fromSystemKind,
        toElementId: h.toElementId,
        toSystemKind: h.toSystemKind,
      })),
      quantities: {
        total_pipe_length_ft: round(analysis.quantities.totalPipeLengthFt, 1),
        total_structure_count: analysis.quantities.totalStructureCount,
        pipes: analysis.quantities.pipes.map((row) => ({
          serviceKind: row.serviceKind,
          diameter_in: round(row.diameterIn, 2),
          materialId: row.materialId,
          segments: row.segmentCount,
          total_length_ft: round(row.totalLengthFt, 1),
        })),
        structures: analysis.quantities.structures.map((row) => ({
          classId: row.classId,
          count: row.count,
        })),
      },
    };
  },
};

export const CIVIL_EXPORT_LANDXML_READ: PackReadDef = {
  id: "civil.export_landxml",
  label: "Export civil pipe networks, structures, grading TIN surfaces, and alignments to LandXML 1.2 XML",
  run(model: ModelState, input: unknown) {
    const opts = typeof input === "object" && input !== null
      ? (input as { linearUnit?: unknown; includeSurfaces?: unknown; includeAlignments?: unknown; projectName?: unknown })
      : {};
    const linearUnit = opts.linearUnit === "meter" ? "meter" : "foot";
    const exported = exportLandXmlPipeNetworks(model.elements, {
      linearUnit,
      ...(typeof opts.includeSurfaces === "boolean" ? { includeSurfaces: opts.includeSurfaces } : {}),
      ...(typeof opts.includeAlignments === "boolean" ? { includeAlignments: opts.includeAlignments } : {}),
      ...(typeof opts.projectName === "string" && opts.projectName.trim() ? { projectName: opts.projectName.trim() } : {}),
    });
    return {
      linearUnit,
      networkCount: exported.networkCount,
      structureCount: exported.structureCount,
      pipeCount: exported.pipeCount,
      surfaceCount: exported.surfaceCount,
      alignmentCount: exported.alignmentCount,
      xml: exported.xml,
    };
  },
};

export const CIVIL_SITE_COMPLIANCE_READ: PackReadDef = {
  id: "civil.site_compliance",
  label: "Live commercial site compliance summary (zoning/FAR/open-space/parking/ADA/ITE trips, phased E&SC takeoffs, and landscaping)",
  run(model: ModelState, input: unknown) {
    const opts = typeof input === "object" && input !== null
      ? (input as { stageId?: unknown; iteLandUseCode?: unknown })
      : {};
    const stageId = typeof opts.stageId === "string" && opts.stageId.trim() ? opts.stageId.trim() : undefined;
    const iteLandUseCode = typeof opts.iteLandUseCode === "string" && opts.iteLandUseCode.trim() ? opts.iteLandUseCode.trim() : undefined;
    return {
      siteStatistics: evaluateSiteStatistics(model, iteLandUseCode ? { iteLandUseCode } : {}),
      esc: evaluateEscPlan(model, stageId ? { stageId } : {}),
      landscaping: evaluateLandscaping(model),
    };
  },
};

export const CIVIL_ESC_SUMMARY_READ: PackReadDef = {
  id: "civil.esc_summary",
  label: "Phased Erosion & Sediment Control (E&SC) BMP quantities, USDA soils summary, and inlet/perimeter checks",
  run(model: ModelState, input: unknown) {
    const opts = typeof input === "object" && input !== null ? (input as { stageId?: unknown }) : {};
    const stageId = typeof opts.stageId === "string" && opts.stageId.trim() ? opts.stageId.trim() : undefined;
    return evaluateEscPlan(model, stageId ? { stageId } : {});
  },
};

const CIVIL_TERRAIN_WALL_FINDINGS_READ: PackReadDef = {
  id: "civil.terrain_wall_findings",
  label: "Terrain contact and design grade along a named wall face",
  run(model, input, scope) {
    const { id, toleranceMm } = (input ?? {}) as { id?: unknown; toleranceMm?: unknown };
    const unavailable = (reason: string) => ({ status: "unavailable", reason });
    if (typeof id !== "string" || typeof toleranceMm !== "number" || !Number.isFinite(toleranceMm) || toleranceMm < 0) {
      return unavailable("Provide a contact ID and a finite, nonnegative tolerance in millimetres.");
    }
    const record = model.elements[id];
    const contact = record && readTerrainWallContact(record);
    if (!contact) return unavailable(`Cannot read contact "${id}". Include its ID or "${TERRAIN_WALL_CONTACT_KIND}" in the script's reads.`);

    const issue = scope && terrainWallReadIssue(model, contact, scope);
    if (issue) return unavailable(issue);
    return { status: "checked", findings: evaluateTerrainWallContact(model, contact, toleranceMm) };
  },
};

export const CIVIL_PACK_READS: readonly PackReadDef[] = [
  CIVIL_TERRAIN_WALL_FINDINGS_READ,
  CIVIL_STORM_NETWORK_READ,
  CIVIL_GRADING_SURFACES_READ,
  CIVIL_REPLAY_BUCKET_CUTS_READ,
  CIVIL_SITE_DIAGNOSTICS_READ,
  CIVIL_UTILITY_GROUND_PROFILE_READ,
  CIVIL_CAD_UTILITY_REVISION_READ,
  CIVIL_CAD_SURVEY_REGRADE_READ,
  CIVIL_CAD_SURVEY_NEW_PIPE_READ,
  CIVIL_CAD_SURVEY_JOIN_READ,
  CIVIL_SITE_CONSTRAINTS_READ,
  CIVIL_SITE_EVIDENCE_PINS_READ,
  CIVIL_PLANT_LIST_READ,
  CIVIL_SLOPE_TIE_IN_READ,
  CIVIL_SITE_YIELD_READ,
  CIVIL_SITE_YIELD_MASSING_PLAN_READ,
  CIVIL_MASSING_FIT_READ,
  CIVIL_MASSING_COMPARE_READ,
  CIVIL_ZONING_ENVELOPE_READ,
  CIVIL_CHECK_ZONING_READ,
  CIVIL_FEATURE_LINE_EXCHANGE_READ,
  CIVIL_ROAD_REPORT_READ,
  CIVIL_ROAD_POINTS_READ,
  CIVIL_POOL_REPORT_READ,
  CIVIL_STREET_REFERENCE_READ,
  CIVIL_ROAD_GROUND_READ,
  CIVIL_JUNCTION_REPORT_READ,
  CIVIL_ROAD_NETWORK_READ,
  CIVIL_STORM_HYDRAULICS_READ,
  CIVIL_GRADING_DIAGNOSTICS_READ,
  CIVIL_SITE_UTILITIES_READ,
  CIVIL_EXPORT_LANDXML_READ,
  CIVIL_SITE_COMPLIANCE_READ,
  CIVIL_ESC_SUMMARY_READ,
  CIVIL_CLEAR_VISION_READ,
  CIVIL_PATH_REVIEW_READ,
  CIVIL_PLANT_SHADE_READ,
  CIVIL_PLANT_SPREAD_READ,
  CIVIL_AREA_GROUND_READ,
  CIVIL_IRRIGATION_PLAN_READ,
];
