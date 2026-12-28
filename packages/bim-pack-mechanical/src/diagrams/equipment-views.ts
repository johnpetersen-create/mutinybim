// SPDX-License-Identifier: Apache-2.0
import {
  meshFileIdsOf, oneLineItemsExtent, partModelReady, partViewEdges,
  type DiagramGraphDef, type DiagramLayoutRow, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { Drawing } from "../automation/drawing-paper";

/** One saved type, in its own frame. The view stores the type id as its only root. */
const kind = "mechanical.equipment_views";

export const EQUIPMENT_VIEWS_GRAPH: DiagramGraphDef = {
  kind,
  ui: { emptyMessage: "Choose one saved equipment type." },
  build(elements, hints) {
    const id = hints.roots?.length === 1 ? hints.roots[0] : undefined;
    const type = id ? elements[id] : undefined;
    if (type?.kind !== "part_type") return { roots: [], warnings: [], reads: [] };
    const name = `${type.definition.familyName} · ${type.definition.typeName}`;
    return {
      roots: [{ id: type.id, elementId: type.id, kind, labelKind: "equipment", name, lines: [], levelId: null, service: "", children: [] }],
      warnings: [],
      reads: [type.id, ...meshFileIdsOf(type.definition)].sort(),
    };
  },
};

// A part faces +X. Its side view and plan share the horizontal X axis.
const views = ["plan", "isometric", "side", "front"] as const;

/** Keep the same magnification in all four views. Visible edges come from the part editor's projector. */
function draw(paper: Drawing, def: PartTypeDefinition, width: number): void {
  const half = width / 2;
  const height = half * 0.75;
  const projections = partViewEdges(def, views, def.typeValues);
  if (projections.every((projection) => !projection.visible.length)) {
    paper.text(3, 22, "No edges are visible. Check the type’s solid model.", 3, "left", width - 6);
    return;
  }
  const scale = Math.min(...projections.flatMap(({ min, max }) => [
    (half - 8) / Math.max(1, max.u - min.u), (height - 12) / Math.max(1, max.v - min.v),
  ]));
  projections.forEach(({ min, max, visible, view }, i) => {
    const cx = (i % 2 + 0.5) * half;
    const cy = 16 + (Math.floor(i / 2) + 0.5) * height;
    const at = ({ u, v }: { u: number; v: number }): [number, number] =>
      [cx + (u - (min.u + max.u) / 2) * scale, cy - (v - (min.v + max.v) / 2) * scale];
    for (const { a, b } of visible) paper.line(...at(a), ...at(b), "medium");
    paper.text(cx, cy + height / 2, view.toUpperCase(), 3, "center", half - 4, true);
  });
}

export const EQUIPMENT_VIEWS_LAYOUT: DiagramLayoutRow = {
  kind,
  label: "Equipment type views",
  serviceSections: false,
  check: () => null,
  layout: () => ({ refused: "Equipment views need a saved part type." }),
  layoutGraph({ elements, roots, hints }) {
    const [root] = roots;
    const type = root ? elements[root.id] : undefined;
    if (!root || type?.kind !== "part_type") return { refused: "Choose one saved equipment type." };
    const width = hints.maxWidthMm ?? 300;
    const paper = new Drawing(root.id);
    // Viewport size is stored at placement. Reserve the same frame on hosts still
    // loading the mesh and after replacing a type with a different size.
    paper.box(0, 0, width, width * 0.75 + 23);
    paper.text(width / 2, 5, root.name, 4, "center", width - 6, true);
    paper.text(width / 2, 12, "TYPE REVIEW   /   NTS", 3, "center", width - 6);
    if (!type.definition.model) paper.text(3, 22, "This type has no solid model.", 3, "left", width - 6);
    else if (!partModelReady(type.definition)) paper.text(3, 22, "Waiting for the geometry engine.", 3, "left", width - 6);
    else {
      try {
        draw(paper, type.definition, width);
      } catch {
        paper.text(3, 22, "Could not draw this type. Check its geometry and files.", 3, "left", width - 6);
      }
    }
    const extent = oneLineItemsExtent(paper.items);
    const center = { x: (extent.min.x + extent.max.x) / 2, y: (extent.min.y + extent.max.y) / 2 };
    return {
      items: paper.items, extent, nodes: [{ id: root.id, name: root.name, kind, depth: 0, center }],
      ranges: { [root.id]: [0, paper.items.length] },
    };
  },
};
