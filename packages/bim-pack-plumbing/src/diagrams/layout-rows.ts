import { riserLevels, visitDiagramNodes } from "@permitzip/bim-kernel";
import type { DiagramGraphLayoutInput, DiagramGraphLayoutResult, DiagramLayoutRow, RiserLevel } from "@permitzip/bim-kernel";
import type { PackRefusal } from "@permitzip/bim-kernel/packs";
import { riserBandOf, RISER_GAS_TOLERANCE_MM, RISER_PIPE_TOLERANCE_MM, trimRiserLevelsBelow } from "./riser-bands";
import { isFuelGasKind } from "./gas-riser-layout";
import { filterRiserLevels } from "./crossing-breaks";
import { layoutPipingIsometric, type IsometricOptions } from "./isometric-layout";
import { layoutPipingRiser, type PipingLayout } from "./piping-layout";

/**
 * Plumbing's diagram layout rows (`kernel.diagram_layout`, contract 1.12.0):
 * the plumbing riser and the plumbing isometric, drawn from the graph
 * `plumbingDiagramGraph` builds. Both draw one line across systems (hot water
 * leaving the heater on the cold line), so only the engineer's own section
 * boxes are drawn. The views store only their kind and hints; there is no
 * stored spec for `layout` to read.
 */

const NO_STORED_SPEC = (label: string): PackRefusal => ({ refused: `A ${label.toLowerCase()} is drawn from the model's piping, not from a stored spec` });

function asGraphLayout(layout: PipingLayout): DiagramGraphLayoutResult {
  const { pipes, ...rest } = layout;
  return { ...rest, pieces: pipes };
}

function labelsOf(input: DiagramGraphLayoutInput) {
  return input.hints.pipeLabels ? { labels: input.hints.pipeLabels } : {};
}

function riserOptionsOf(input: DiagramGraphLayoutInput) {
  return {
    ...labelsOf(input),
    showFixtureLoads: input.hints.showLoads ?? input.hints.detail !== "schematic",
    ...(input.hints.pins ? { pins: input.hints.pins } : {}),
    ...(input.hints.showCapacity ? { showCapacity: true } : {}),
    ...(input.hints.highlightCriticalPath ? { highlightCriticalPath: true } : {}),
    ...(input.hints.maxWidthMm !== undefined ? { maxWidthMm: input.hints.maxWidthMm } : {}),
    ...(input.hints.compact ? { compact: true } : {}),
    ...(input.units ? { units: input.units } : {}),
    elements: input.elements,
  };
}

function isometricOptionsOf(input: DiagramGraphLayoutInput): IsometricOptions {
  const { azimuth, showFloorDatums } = input.hints;
  return {
    ...labelsOf(input),
    ...(azimuth ? { azimuth } : {}),
    ...(input.units ? { units: input.units } : {}),
    ...(showFloorDatums ? { levels: isometricLevelsOf(input), showFloorDatums: true } : {}),
    ...(input.hints.maxWidthMm !== undefined ? { maxWidthMm: input.hints.maxWidthMm } : {}),
  };
}

/** The model's levels, less the ceilings unless the view shows them. */
function levelsOf(input: DiagramGraphLayoutInput): RiserLevel[] {
  const all = riserLevels(input.elements);
  if (input.hints.showCeilingLevels) return all;
  const nonStoryIds = new Set<string>();
  for (const level of all) {
    const el = input.elements[level.id];
    if (el?.kind === "level" && el.buildingStory === false) nonStoryIds.add(el.id);
  }
  return filterRiserLevels(all, input.roots, nonStoryIds);
}

/** An isometric's floors only mark its pipes, so a hidden one is left off even where a pipe passes it. */
function isometricLevelsOf(input: DiagramGraphLayoutInput): RiserLevel[] {
  const hidden = new Set(input.hints.hidden);
  return levelsOf(input).filter((l) => !hidden.has(l.id));
}

function filteredRiserLevelsOf(input: DiagramGraphLayoutInput): RiserLevel[] {
  const tolerance = input.roots.every((r) => isFuelGasKind(r.service)) ? RISER_GAS_TOLERANCE_MM : RISER_PIPE_TOLERANCE_MM;
  // Never draw empty levels below the lowest level any plotted pipe or fixture actually reaches.
  const levels = trimRiserLevelsBelow(levelsOf(input), input.roots, input.graph.pipes ?? [], tolerance);
  const hidden = new Set(input.hints.hidden);
  if (!hidden.size || !levels.some(l => hidden.has(l.id))) return levels;

  // Show every storey crossed by the visible network, even if a previously
  // empty floor in the hidden list has since gained a pipe. A bend need
  // not have its own diagram node, so include actual segment endpoints.
  const occupied = new Set<string>();
  let low = Infinity;
  let high = -Infinity;
  visitDiagramNodes({ roots: input.roots }, node => {
    if (node.levelId) occupied.add(node.levelId);
    if (node.at) {
      low = Math.min(low, node.at.z);
      high = Math.max(high, node.at.z);
    }
  });
  for (const pipe of input.graph.pipes ?? []) {
    low = Math.min(low, pipe.a.z, pipe.b.z);
    high = Math.max(high, pipe.a.z, pipe.b.z);
  }
  let first = levels.length, last = -1;
  if (low <= high) {
    // A gas main hung in the ceiling belongs to the supply floor. Reusing
    // the drain allowance would keep the next storey even when it is empty.
    first = riserBandOf(levels, high, null, tolerance);
    last = riserBandOf(levels, low, null, tolerance);
  }
  levels.forEach((l, i) => {
    if (occupied.has(l.id)) {
      first = Math.min(first, i);
      last = Math.max(last, i);
    }
  });
  if (last < first) return levels;
  return levels.filter((l, i) => !hidden.has(l.id) || (first <= i && i <= last));
}

const RISER_LABEL = "Plumbing riser diagram";
const ISOMETRIC_LABEL = "Plumbing isometric";

export const PLUMBING_DIAGRAM_LAYOUT_ROWS: readonly DiagramLayoutRow[] = [
  {
    kind: "plumbing_riser",
    label: RISER_LABEL,
    serviceSections: false,
    check: () => null,
    layout: () => NO_STORED_SPEC(RISER_LABEL),
    layoutGraph: (input) => asGraphLayout(layoutPipingRiser(input.roots, filteredRiserLevelsOf(input), riserOptionsOf(input))),
  },
  {
    kind: "plumbing_isometric",
    label: ISOMETRIC_LABEL,
    serviceSections: false,
    check: () => null,
    layout: () => NO_STORED_SPEC(ISOMETRIC_LABEL),
    layoutGraph: (input) => asGraphLayout(layoutPipingIsometric(input.roots, input.graph.pipes ?? [], isometricOptionsOf(input))),
  },
];
