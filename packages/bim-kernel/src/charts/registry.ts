import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { defineChartSpace, type ChartSource, type ChartSpace } from "./contract";
import { SCHEDULE_CHART_SOURCE, TABLE_CHART_SOURCE } from "./sources";

/** Where a chart's rows come from (`kernel.chart_source`, v1). */
export const CHART_SOURCE_POINT = defineExtensionPoint<ChartSource>({
  id: "kernel.chart_source",
  version: 1,
  label: "Chart data sources",
  idOf: (s) => s.id,
  builtins: () => [SCHEDULE_CHART_SOURCE, TABLE_CHART_SOURCE],
});

/** The ordinary chart: two axes that fit the data. Contributed like any other, so the kernel has no private way to draw one. */
export const XY_CHART_SPACE: ChartSpace = defineChartSpace({
  id: "xy",
  label: "X–Y chart",
  positions: [[{ id: "x", label: "Across" }, { id: "y", label: "Up" }]],
  frame: () => ({}),
});

/** The axis systems a chart is drawn on (`kernel.chart_space`, v1). */
export const CHART_SPACE_POINT = defineExtensionPoint<ChartSpace>({
  id: "kernel.chart_space",
  version: 1,
  label: "Chart coordinate spaces",
  idOf: (s) => s.id,
  builtins: () => [XY_CHART_SPACE],
});

/** The chart source with this id among the add-ons in force, or null. */
export function chartSource(id: string): ChartSource | null {
  return activePackSet().items(CHART_SOURCE_POINT).find((s) => s.id === id) ?? null;
}

/** The chart space with this id among the add-ons in force, or null. */
export function chartSpace(id: string): ChartSpace | null {
  return activePackSet().items(CHART_SPACE_POINT).find((s) => s.id === id) ?? null;
}

export function chartSources(): readonly ChartSource[] {
  return activePackSet().items(CHART_SOURCE_POINT);
}

export function chartSpaces(): readonly ChartSpace[] {
  return activePackSet().items(CHART_SPACE_POINT);
}
