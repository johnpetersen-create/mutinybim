import type { DiagramNode } from "@permitzip/bim-kernel";

/** Water and drain terminals put their mark first, then their own load.
 * Filter only the drawing text, so totals and pipe labels still use the full graph. */
export function fixtureLines(node: DiagramNode, showLoads: boolean | undefined, limit = 2): DiagramNode["lines"] {
  return node.lines.slice(0, showLoads === false ? 1 : limit);
}
