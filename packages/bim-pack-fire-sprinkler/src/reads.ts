// SPDX-License-Identifier: Apache-2.0
import type { ModelState, PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { FIRE_SPRINKLER_DEFAULT_BASIS, FIRE_SPRINKLER_READ } from "./ids";
import { listSprinklerHeads, temperatureCFromF } from "./heads";
import { analyzeFireSprinklerNetwork } from "./services";
import { buildFireSprinklerShowcaseCommands } from "./showcase";
import { MIN_HEAD_SPACING_CLAUSE, mmToFt } from "./nfpa13";
import { sprinklerSpatialIndexOf } from "./spaces";

const refuse = (refused: string): PackRefusal => ({ refused });

function parsed<T>(schema: z.ZodType<T>, input: unknown, what: string): T | PackRefusal {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  const problems = r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));
  return refuse(`${what} input: ${problems.join("; ")}.`);
}

const isRefusal = (v: unknown): v is PackRefusal => typeof v === "object" && v !== null && "refused" in v;

const nonEmptyId = z.string().trim().min(1, "a non-blank id");

const LEVEL_FILTER_INPUT = z.strictObject({
  levelId: nonEmptyId.optional(),
});

const HEAD_SCHEDULE_INPUT = z.strictObject({
  levelId: nonEmptyId.optional(),
  systemId: nonEmptyId.optional(),
});

const NETWORK_INPUT = z.strictObject({
  systemId: nonEmptyId.optional(),
});

const SHOWCASE_INPUT = z.strictObject({
  levelId: nonEmptyId,
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const SPATIAL_READS = ["level", "room", "space", "part", "part_type"] as const;
const NETWORK_READS = [...SPATIAL_READS, "mep_system", "run_segment", "run_fitting"] as const;

interface ReadScope {
  holdsAll?(kind: string): boolean;
}

export const FIRE_SPRINKLER_READS: readonly PackReadDef[] = [
  {
    id: FIRE_SPRINKLER_READ.hazardSummary,
    label: "Fire sprinkler: per-room/space NFPA 13 hazard classifications, limits, head counts, and design demand screening",
    run(model: ModelState, input: unknown, scope?: ReadScope) {
      const p = parsed(LEVEL_FILTER_INPUT, input, FIRE_SPRINKLER_READ.hazardSummary);
      if (isRefusal(p)) return p;
      const missing = SPATIAL_READS.filter((kind) => scope?.holdsAll && !scope.holdsAll(kind));
      if (missing.length) return refuse(`Add ${missing.join(", ")} to reads.kinds for this sprinkler report.`);
      const idx = sprinklerSpatialIndexOf(model);
      const rows = idx.spaces
        .filter((sp) => !p.levelId || sp.levelId === p.levelId)
        .map((sp) => {
          const ev = idx.evaluationsBySpaceId.get(sp.elementId);
          const lim = ev?.effectiveLimits ?? sp.limits;
          const designFlowGpm = lim ? Number((lim.densityGpmFt2 * lim.remoteAreaFt2).toFixed(1)) : null;
          return {
            elementId: sp.elementId,
            kind: sp.kind,
            number: sp.number,
            name: sp.name,
            levelId: sp.levelId,
            areaFt2: Number(sp.areaFt2.toFixed(1)),
            hazardClass: sp.hazardClass,
            hazardLabel: lim?.label ?? (sp.hazardClass === "unprotected_exempt" ? "Unprotected exempt" : null),
            ceilingConstruction: sp.ceilingConstruction,
            classificationClause: lim?.classificationClause ?? (sp.hazardClass === "unprotected_exempt" ? "NFPA 13 §9.2" : null),
            spacingClause: lim?.spacingClause ?? null,
            densityGpmFt2: lim?.densityGpmFt2 ?? null,
            remoteAreaFt2: lim?.remoteAreaFt2 ?? null,
            screeningDemandGpm: designFlowGpm,
            maxAreaPerHeadFt2: lim?.maxAreaFt2 ?? null,
            maxSpacingFt: lim?.maxSpacingFt ?? null,
            maxWallDistanceFt: lim?.maxWallDistanceFt ?? null,
            headCount: ev?.heads.length ?? 0,
            actualAreaPerHeadFt2:
              ev?.actualAreaPerHeadFt2 !== null && ev?.actualAreaPerHeadFt2 !== undefined
                ? Number(ev.actualAreaPerHeadFt2.toFixed(1))
                : null,
            protectionRequired: sp.protectionRequired,
            hazardBasis: sp.hazardBasis,
          };
        });
      return {
        basis: FIRE_SPRINKLER_DEFAULT_BASIS,
        totalSpaces: rows.length,
        classifiedSpaces: rows.filter((r) => r.hazardClass !== null).length,
        rows,
      };
    },
  },
  {
    id: FIRE_SPRINKLER_READ.headSchedule,
    label: "Fire sprinkler: sprinkler head schedule (orientation, K-factor, temperature, response, minimum flow, room, connected pipe)",
    run(model: ModelState, input: unknown, scope?: ReadScope) {
      const p = parsed(HEAD_SCHEDULE_INPUT, input, FIRE_SPRINKLER_READ.headSchedule);
      if (isRefusal(p)) return p;
      const missing = NETWORK_READS.filter((kind) => scope?.holdsAll && !scope.holdsAll(kind));
      if (missing.length) return refuse(`Add ${missing.join(", ")} to reads.kinds for this sprinkler report.`);
      const idx = sprinklerSpatialIndexOf(model);
      const heads = listSprinklerHeads(model).filter(
        (h) => (!p.levelId || h.levelId === p.levelId) && (!p.systemId || h.connectedSystemId === p.systemId),
      );
      const rows = heads.map((h) => {
        const sp = idx.spaceByHeadId.get(h.id);
        return {
          elementId: h.id,
          mark: h.mark,
          levelId: h.levelId,
          roomNumber: sp?.number ?? null,
          roomName: sp?.name ?? null,
          typeName: h.typeName,
          headType: h.headType,
          kFactorGpmSqrtPsi: h.kFactor,
          temperatureRatingF: h.temperatureRatingF,
          temperatureRatingC: h.temperatureRatingF !== null ? temperatureCFromF(h.temperatureRatingF) : null,
          temperatureClass: h.temperatureClass,
          responseType: h.responseType,
          coverageType: h.coverageType,
          minPressurePsi: h.minPressurePsi,
          minFlowGpm: h.minFlowGpm,
          listedMaxAreaFt2: h.listedMaxAreaFt2,
          listedMaxSpacingFt: h.listedMaxSpacingFt,
          dryListed: h.dryListed,
          connectedRunId: h.connectedRunId,
          connectedSystemId: h.connectedSystemId,
          connectedSystemKind: h.connectedSystemKind,
          missing: h.missing,
        };
      });
      return {
        basis: FIRE_SPRINKLER_DEFAULT_BASIS,
        totalHeads: rows.length,
        unratedHeads: rows.filter((r) => r.missing.length > 0).length,
        rows,
      };
    },
  },
  {
    id: FIRE_SPRINKLER_READ.networkSummary,
    label: "Fire sprinkler: connected fire sprinkler pipe systems, mains, branch lines, downstream head counts, and unconnected heads",
    run(model: ModelState, input: unknown, scope?: ReadScope) {
      const p = parsed(NETWORK_INPUT, input, FIRE_SPRINKLER_READ.networkSummary);
      if (isRefusal(p)) return p;
      const missing = NETWORK_READS.filter((kind) => scope?.holdsAll && !scope.holdsAll(kind));
      if (missing.length) return refuse(`Add ${missing.join(", ")} to reads.kinds for this sprinkler report.`);
      const analysis = analyzeFireSprinklerNetwork(model);
      const systems = p.systemId
        ? analysis.systems.filter((s) => s.systemId === p.systemId)
        : analysis.systems;
      return {
        basis: FIRE_SPRINKLER_DEFAULT_BASIS,
        systemCount: systems.length,
        systems,
        unconnectedHeadIds: analysis.unconnectedHeadIds,
        nonFpConnectedHeadIds: analysis.nonFpConnectedHeadIds,
      };
    },
  },
  {
    id: FIRE_SPRINKLER_READ.coverageReport,
    label: "Fire sprinkler: NFPA 13 spacing, wall-distance, protection-area, and coverage-gap diagnostics per room",
    run(model: ModelState, input: unknown, scope?: ReadScope) {
      const p = parsed(LEVEL_FILTER_INPUT, input, FIRE_SPRINKLER_READ.coverageReport);
      if (isRefusal(p)) return p;
      const missing = SPATIAL_READS.filter((kind) => scope?.holdsAll && !scope.holdsAll(kind));
      if (missing.length) return refuse(`Add ${missing.join(", ")} to reads.kinds for this sprinkler report.`);
      const idx = sprinklerSpatialIndexOf(model);
      const rooms = idx.spaces
        .filter((sp) => !p.levelId || sp.levelId === p.levelId)
        .map((sp) => {
          const ev = idx.evaluationsBySpaceId.get(sp.elementId);
          if (!ev) return null;
          const issues: string[] = [];
          if (sp.hazardClass !== "unprotected_exempt" && !sp.protectionRequired && !ev.heads.length) issues.push("Protection is disabled or unspecified. Verify the exemption.");
          if (sp.hazardClass === null && !ev.missingHazardClass) issues.push("Hazard not assigned. Coverage cannot be confirmed.");
          if (ev.effectiveLimits && ev.heads.length && ev.gridAreas.length !== ev.heads.length) {
            issues.push("Verify each head’s protection area and listing. A room average does not establish S × L for this layout.");
          }
          if (ev.missingHazardClass) issues.push("Missing fire_sprinkler.hazard_class (NFPA 13 §4.3.1)");
          if (ev.unprotected) issues.push(ev.heads.length
            ? `${ev.unprotectedOutlines} room(s) in this space have no sprinkler head`
            : "Classified space has 0 sprinkler heads (NFPA 13 §9.1.1)");
          if (ev.maxAreaExceeded && ev.effectiveLimits && ev.governingAreaFt2 !== null) {
            issues.push(
              `Area/head ${ev.governingAreaFt2.toFixed(1)} ft² exceeds ${ev.effectiveLimits.maxAreaFt2} ft² (${ev.effectiveLimits.spacingClause})`,
            );
          }
          for (const pair of ev.overSpacedPairs) {
            issues.push(
              `${pair.a.mark}–${pair.b.mark} spacing ${pair.distanceFt.toFixed(2)} ft exceeds ${(pair.limits ?? ev.effectiveLimits)?.maxSpacingFt ?? 0} ft (${(pair.limits ?? ev.effectiveLimits)?.spacingClause ?? "NFPA 13 Table 10.2.4.2.1"})`,
            );
          }
          for (const pair of ev.coldSolderPairs) {
            issues.push(
              `${pair.a.mark}–${pair.b.mark} spacing ${pair.distanceFt.toFixed(2)} ft is under ${(pair.minimumFt ?? 6).toFixed(1)} ft min (${pair.minimumFt === 8 ? "extended coverage, verify listing and baffle exceptions" : MIN_HEAD_SPACING_CLAUSE})`,
            );
          }
          for (const wf of ev.wallFindings) {
            if (wf.kind === "too_close") {
              issues.push(`${wf.headMark ?? "Head"} is ${wf.distanceIn.toFixed(1)} in. from wall, under 4 in. min (NFPA 13 §10.2.5.3.1)`);
            } else {
              issues.push(
                `Wall distance ${wf.distanceFt.toFixed(2)} ft exceeds ${mmToFt(wf.limitMm)} ft max (NFPA 13 §10.2.5.2.1)`,
              );
            }
          }
          return {
            elementId: sp.elementId,
            number: sp.number,
            name: sp.name,
            hazardClass: sp.hazardClass,
            areaFt2: Number(sp.areaFt2.toFixed(1)),
            headCount: ev.heads.length,
            actualAreaPerHeadFt2:
              ev.actualAreaPerHeadFt2 !== null ? Number(ev.actualAreaPerHeadFt2.toFixed(1)) : null,
            gridAreas: ev.gridAreas,
            maxAreaPerHeadFt2: ev.effectiveLimits?.maxAreaFt2 ?? null,
            maxSpacingFt: ev.effectiveLimits?.maxSpacingFt ?? null,
            maxWallDistanceFt: ev.effectiveLimits?.maxWallDistanceFt ?? null,
            status: sp.hazardClass === "unprotected_exempt" ? "exempt" : issues.length ? "review" : "within_screening_limits",
            compliant: sp.hazardClass !== "unprotected_exempt" && issues.length === 0,
            issues,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);

      const nonCompliantCount = rooms.filter((r) => r.status === "review").length;
      return {
        basis: FIRE_SPRINKLER_DEFAULT_BASIS,
        roomCount: rooms.length,
        exemptRooms: rooms.filter((r) => r.status === "exempt").length,
        compliantRooms: rooms.filter((r) => r.compliant).length,
        nonCompliantRooms: nonCompliantCount,
        rooms,
      };
    },
  },
  {
    id: FIRE_SPRINKLER_READ.showcaseCommands,
    label: "Fire sprinkler: commands building the synthetic FP-620 Showcase sheet (classified rooms, mains, branch lines, rated heads)",
    run(model: ModelState, input: unknown) {
      const p = parsed(SHOWCASE_INPUT, input, FIRE_SPRINKLER_READ.showcaseCommands);
      if (isRefusal(p)) return p;
      const lvl = model.elements[p.levelId];
      if (!lvl) {
        return refuse(`Level ${p.levelId} isn't in what this script reads (set reads.levels), or there's no level ${p.levelId}.`);
      }
      if (lvl.kind !== "level") {
        return refuse(`${p.levelId} is a ${lvl.kind}, not a level.`);
      }
      return {
        commands: buildFireSprinklerShowcaseCommands({
          levelId: p.levelId,
          levelName: lvl.name,
          ...(p.idPrefix ? { idPrefix: p.idPrefix } : {}),
          ...(p.origin ? { origin: p.origin } : {}),
        }),
      };
    },
  },
];
