import type { Primitive } from "../drawing/sheet";
import { NETWORK_KINDS } from "../schedules/engine/session";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import type { ChartReads } from "./contract";
import { evaluateChart } from "./evaluate";
import { drawChart } from "./layout";

/** A chart view in its frame on a sheet, its top-left corner at `at`. */
export function chartViewPrimitives(model: ModelState, view: ViewElement, at: Vec2, size: Vec2): Primitive[] {
  const def = view.props?.chart;
  return drawChart(def ? evaluateChart(model, def) : { refused: "This chart has no definition. Edit it to pick what it shows.", reads: {} }, at, size);
}

/** Whether a changed element reaches a chart that read `reads`. Absent: removed and its kind isn't known, so it reaches any chart that read a kind. */
export function chartReadsChange(reads: ChartReads): (elementId: string, el: BimElement | undefined) => boolean {
  if (reads.whole) return () => true;
  const ids = new Set(reads.ids);
  const kinds = new Set(reads.kinds);
  const network = reads.connections === true;
  return (elementId, el) => ids.has(elementId) || (el ? kinds.has(el.kind) || (network && NETWORK_KINDS.has(el.kind)) : network || kinds.size > 0);
}
