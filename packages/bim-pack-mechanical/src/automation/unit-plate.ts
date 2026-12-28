// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, oneLineItemsExtent, type BimElement, type DiagramGraphDef, type DiagramLayoutRow, type ElementId, type PartInstance } from "@permitzip/bim-kernel";
import { Drawing } from "./drawing-paper";

/**
 * A live drawing of one placed unit that fills a 36 × 24 sheet: a title strip,
 * the drawing, and a line of advice at the foot. It is drawn again from the
 * model each time, so nothing on it is typed.
 */
export type UnitPlateElements = Readonly<Record<string, BimElement>>;

export interface UnitPlate<Data> {
  readonly kind: string;
  readonly label: string;
  /** The title strip: the drawing's name beside the unit's mark, and a few words at the right. */
  readonly title: string;
  readonly aside: string;
  readonly foot: string;
  readonly emptyMessage: string;
  readonly refusals: { readonly notAUnit: string; readonly noUnit: string; readonly noData?: string };
  /** Records it prints from, besides the unit and its type. */
  reads?(elements: UnitPlateElements, unit: PartInstance): Iterable<ElementId>;
  read(elements: UnitPlateElements, unit: PartInstance): Data | null;
  /** Between the title strip (y 24) and the foot (y 505), 770 wide. */
  draw(paper: Drawing, data: Data): void;
}

function unitOf(elements: UnitPlateElements, id: string | undefined): PartInstance | null {
  const unit = id === undefined ? undefined : elements[id];
  return unit?.kind === "part" && isLiveElement(unit) ? unit : null;
}

export function unitPlate<Data>(plate: UnitPlate<Data>): { readonly graph: DiagramGraphDef; readonly layout: DiagramLayoutRow } {
  const { kind } = plate;
  return {
    graph: {
      kind,
      ui: { schematicHints: false, emptyMessage: plate.emptyMessage },
      build(elements, hints) {
        const unit = unitOf(elements, hints.roots?.[0]);
        if (!unit) return { roots: [], warnings: [], reads: [] };
        const reads = new Set<ElementId>([unit.id, unit.typeId, ...(plate.reads?.(elements, unit) ?? [])].filter((id) => elements[id] !== undefined));
        return {
          roots: [{ id: unit.id, elementId: asElementId(unit.id), kind, labelKind: "equipment", name: unit.mark || unit.id, lines: [], levelId: unit.levelId, service: "automation", children: [] }],
          warnings: [], reads: [...reads].sort(),
        };
      },
    },
    layout: {
      kind, label: plate.label, serviceSections: false,
      check: () => null,
      layout: () => ({ refused: plate.refusals.notAUnit }),
      layoutGraph({ elements, roots }) {
        const unit = unitOf(elements, roots[0]?.id);
        if (!unit) return { refused: plate.refusals.noUnit };
        const data = plate.read(elements, unit);
        if (!data) return { refused: plate.refusals.noData ?? plate.refusals.noUnit };
        const mark = unit.mark || unit.id;
        const p = new Drawing(unit.id);
        p.line(0, 0, 770, 0, "heavy");
        p.text(0, 12, `${mark}    /    ${plate.title}`, 7, "left", 560, true);
        p.text(770, 12, plate.aside, 4.1, "right", 200, true);
        p.line(0, 24, 770, 24, "heavy");
        plate.draw(p, data);
        p.line(0, 505, 770, 505, "heavy");
        p.text(0, 512.5, plate.foot, 3.5, "left", 760, true);
        p.line(0, 520, 770, 520, "medium");
        return {
          items: p.items, extent: oneLineItemsExtent(p.items),
          nodes: [{ id: unit.id, name: mark, kind, depth: 0, center: { x: 373.45, y: 252.2 } }],
          ranges: { [unit.id]: [0, p.items.length] },
        };
      },
    },
  };
}
