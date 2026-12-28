import type { ModelState } from '@permitzip/bim-kernel'
import {
  egressGridUse,
  evaluateEgressPhotometrics,
  evaluateExteriorSitePhotometrics,
  evaluateNormalPhotometrics,
} from '@permitzip/bim-pack-electrical'
import type { ScalarHeatmapCell, ScalarHeatmapOverlay } from '@permitzip/bim-viewer-3d'

export type PhotometricsHeatmapMode = 'off' | 'normal' | 'normal_simplified' | 'surfaces' | 'egress' | 'site'

const MM_PER_FT = 304.8

export interface BuiltPhotometricsHeatmap {
  readonly overlay: ScalarHeatmapOverlay | null
  readonly summary: string
  readonly pass: boolean
}

/**
 * Convert live photometric calc results (`electrical.photometrics_normal` /
 * `electrical.photometrics_egress`) into a trade-agnostic 3D `ScalarHeatmapOverlay`
 * for `ModelViewer3D.setScalarHeatmap(...)`.
 *
 * - `'normal'`: Detailed mode (Materials Library reflectances, glazing transmittance,
 *   furniture & stair occlusion) across room workplanes + 3D stair treads.
 * - `'normal_simplified'`: Clean empty-room space plane (standard 80/50/20, ignores furniture).
 * - `'surfaces'`: Fine-grid illuminance directly on actual kitchen counters, islands,
 *   worktables, conference tables, vanities, and 3D multi-flight stair treads.
 * - `'egress'`: NFPA 101 §7.9.2.1 floor-plane + 3D rising stair tread pass/fail map.
 */
export function buildPhotometricsHeatmap(
  model: ModelState,
  mode: PhotometricsHeatmapMode,
  levelId?: string | null,
): BuiltPhotometricsHeatmap {
  if (mode === 'off') {
    return { overlay: null, summary: '3D photometric heatmap off.', pass: true }
  }

  if (mode === 'site') {
    const res = evaluateExteriorSitePhotometrics(model, {
      gridSpacingFt: 6,
      maxPropertyLineFc: 0.5,
    })
    const cellMm = res.gridSpacingFt * MM_PER_FT * 0.94
    const cells: ScalarHeatmapCell[] = res.gridPoints.map((pt) => ({
      xMm: pt.xMm,
      yMm: pt.yMm,
      // Lift slightly above asphalt/sidewalk top face so the 3D heatmap never z-fights with site slabs
      zMm: pt.zMm + 45,
      widthMm: cellMm,
      depthMm: cellMm,
      value: pt.fc,
      fail: pt.fail,
    }))
    const overlay: ScalarHeatmapOverlay | null =
      cells.length > 0
        ? {
            cells,
            minValue: 0,
            maxValue: Math.max(3.5, res.overallMaxFc),
            threshold: 0.2,
            palette: 'viridis',
            opacity: 0.72,
          }
        : null
    return {
      overlay,
      summary:
        cells.length > 0
          ? `Site photometrics (${res.pass ? 'PASS' : 'CHECK'}): Avg ${res.overallAvgFc.toFixed(2)} fc · Min ${res.overallMinFc.toFixed(2)} fc · PL max ${res.maxSpillFc.toFixed(2)} fc (${res.gridSpacingFt}' grid).`
          : 'No exterior site parking/paving zones found for 3D site heatmap.',
      pass: res.pass,
    }
  }

  if (mode === 'egress') {
    const res = evaluateEgressPhotometrics(model, {
      ...(levelId ? { level: levelId } : {}),
      gridSpacingFt: 2,
      workplaneHeightIn: 0,
      calculationMode: 'detailed',
    })
    const defaultCellMm = res.gridSpacingFt * MM_PER_FT
    let preview = false
    const cells: ScalarHeatmapCell[] = []
    for (const path of res.paths) {
      const use = egressGridUse(path)
      if (use === 'none') continue
      if (use === 'preview') preview = true
      for (const pt of path.gridPoints) {
        const sz = pt.cellSizeMm ?? defaultCellMm * 0.96
        cells.push({
          xMm: pt.xMm,
          yMm: pt.yMm,
          zMm: pt.zMm,
          widthMm: sz,
          depthMm: sz,
          ...(pt.rotationDeg !== undefined ? { rotationDeg: pt.rotationDeg } : {}),
          value: pt.fc,
          // The viewer draws failure outlines independently of the heatmap palette.
          fail: use === 'checked' && pt.fail,
        })
      }
    }
    const overlay: ScalarHeatmapOverlay | null =
      cells.length > 0
        ? {
            cells,
            minValue: 0,
            maxValue: Math.max(2.5, res.overallMaxFc),
            threshold: res.thresholds.initialMinFc,
            palette: preview ? 'viridis' : 'pass_fail',
            opacity: 0.76,
          }
        : null
    const summary =
      res.paths.length === 0
        ? 'Egress 3D heatmap: no corridor, stair, or exit discharge paths found on this level.'
        : preview
          ? res.coverage.checkedPaths > 0
            ? 'Some egress paths are previews. Red outlines mark low readings only on checked paths. Verify emergency fixture ratings.'
            : 'Egress 3D preview only. Verify emergency source, output, runtime and maintained output at connected load.'
          : res.coverage.status === 'not_checked'
            ? 'Egress 3D heatmap: not checked for every path. Review the route and emergency fixture evidence.'
            : `Egress 3D heatmap (${res.pass ? 'PASS' : 'FAIL'}): ${res.passingPaths}/${res.paths.length} paths pass (incl. 3D stair treads) — init ${res.overallAvgFc.toFixed(1)} avg / ${res.overallMinFc.toFixed(2)} min fc, 90-min ${res.overallAvgFc90Min.toFixed(1)} / ${res.overallMinFc90Min.toFixed(2)} fc.`
    return { overlay, summary, pass: res.coverage.status === 'pass' }
  }

  if (mode === 'surfaces') {
    const res = evaluateNormalPhotometrics(model, {
      ...(levelId ? { level: levelId } : {}),
      gridSpacingFt: 2,
      calculationMode: 'surfaces',
      includeTaskSurfaces: true,
      interReflectance: true,
    })
    const cells: ScalarHeatmapCell[] = []
    let maxFc = 50
    for (const sf of res.surfaceSummaries) {
      if (sf.maxFc > maxFc) maxFc = sf.maxFc
      for (const pt of sf.gridPoints) {
        const sz = pt.cellSizeMm ?? 290
        cells.push({
          xMm: pt.xMm,
          yMm: pt.yMm,
          zMm: pt.zMm,
          widthMm: sz,
          depthMm: sz,
          ...(pt.rotationDeg !== undefined ? { rotationDeg: pt.rotationDeg } : {}),
          value: pt.fc,
          fail: pt.fail,
        })
      }
    }
    for (const st of res.stairSummaries) {
      if (st.maxFc > maxFc) maxFc = st.maxFc
      for (const pt of st.gridPoints) {
        const sz = pt.cellSizeMm ?? 340
        cells.push({
          xMm: pt.xMm,
          yMm: pt.yMm,
          zMm: pt.zMm,
          widthMm: sz,
          depthMm: sz,
          ...(pt.rotationDeg !== undefined ? { rotationDeg: pt.rotationDeg } : {}),
          value: pt.fc,
          fail: pt.fail,
        })
      }
    }
    const overlay: ScalarHeatmapOverlay | null =
      cells.length > 0
        ? {
            cells,
            minValue: 0,
            maxValue: maxFc,
            palette: 'viridis',
            opacity: 0.84,
          }
        : null
    const surfPass = res.surfaceSummaries.filter((s) => s.pass).length
    const stairPass = res.stairSummaries.filter((s) => s.pass).length
    const totalCount = res.surfaceSummaries.length + res.stairSummaries.length
    const allPass = surfPass === res.surfaceSummaries.length && stairPass === res.stairSummaries.length
    const summary =
      totalCount === 0
        ? 'Task surfaces 3D heatmap: no counters, worktables, vanities, or stairs found on this level.'
        : `Task surfaces & 3D stairs (${allPass ? 'PASS' : 'FAIL'}): ${surfPass}/${res.surfaceSummaries.length} surfaces & ${stairPass}/${res.stairSummaries.length} stairs pass.`
    return { overlay, summary, pass: allPass }
  }

  const isSimplified = mode === 'normal_simplified'
  const res = evaluateNormalPhotometrics(model, {
    ...(levelId ? { level: levelId } : {}),
    gridSpacingFt: 2,
    calculationMode: isSimplified ? 'simplified' : 'detailed',
    includeTaskSurfaces: !isSimplified,
    interReflectance: true,
  })
  const defaultCellMm = res.gridSpacingFt * MM_PER_FT
  const allPts = isSimplified
    ? res.gridPoints
    : [...res.gridPoints, ...res.stairSummaries.flatMap((st) => st.gridPoints)]
  const cells: ScalarHeatmapCell[] = allPts.map((pt) => {
    const sz = pt.cellSizeMm ?? defaultCellMm * 0.96
    return {
      xMm: pt.xMm,
      yMm: pt.yMm,
      zMm: pt.zMm,
      widthMm: sz,
      depthMm: sz,
      ...(pt.rotationDeg !== undefined ? { rotationDeg: pt.rotationDeg } : {}),
      value: pt.fc,
      fail: pt.fail,
    }
  })
  const overlay: ScalarHeatmapOverlay | null =
    cells.length > 0
      ? {
          cells,
          minValue: 0,
          maxValue: Math.max(50, res.overallMaxFc),
          palette: 'viridis',
          opacity: 0.72,
        }
      : null
  const modeLabel = isSimplified ? 'Simplified space plane' : 'Detailed (materials + furniture + 3D stairs)'
  const summary =
    res.spaces.length === 0
      ? `Normal 3D heatmap (${modeLabel}): no active rooms or spaces on this level.`
      : res.status === 'not_checked'
        ? `Normal 3D heatmap — ${modeLabel} (NOT CHECKED): ${res.uncheckedSpaces} space(s) use inferred photometry. Preview only.`
        : `Normal 3D heatmap — ${modeLabel} (${res.pass ? 'PASS' : 'FAIL'}): ${res.passingSpaces}/${res.spaces.length} spaces pass — avg ${res.overallAvgFc.toFixed(1)} fc, min ${res.overallMinFc.toFixed(1)} fc, LPD ${res.overallLpdWPerSqFt.toFixed(2)} W/sf.`
  return { overlay, summary, pass: res.pass }
}
