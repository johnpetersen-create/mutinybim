import { type BimElement, type ModelState, type Primitive } from "@permitzip/bim-kernel";

export interface LayerSpec {
  readonly name: string;
  readonly aci: number;
}

const KIND_LAYER_MAP: Readonly<Record<string, LayerSpec>> = {
  wall: { name: "A-WALL", aci: 7 },
  opening: { name: "A-DOOR", aci: 3 },
  slab: { name: "A-FLOR", aci: 8 },
  ceiling: { name: "A-CLNG", aci: 9 },
  "architecture.roof": { name: "A-ROOF", aci: 6 },
  "architecture.stair": { name: "A-STRS", aci: 2 },
  "architecture.curtain_wall": { name: "A-GLAZ", aci: 4 },
  column: { name: "S-COLS", aci: 1 },
  beam: { name: "S-BEAM", aci: 1 },
  "structural.footing": { name: "S-FNDN", aci: 8 },
  run_segment: { name: "M-RUNS", aci: 5 },
  run_fitting: { name: "M-FITT", aci: 5 },
  duct_segment: { name: "M-DUCT", aci: 4 },
  part: { name: "G-EQPM", aci: 3 },
  grid: { name: "A-GRID", aci: 8 },
};

/** The layer an element's own linework and faces go on, the same in a drawing and in a 3D export. */
export function layerSpecForKind(kind: string): LayerSpec {
  const direct = KIND_LAYER_MAP[kind];
  if (direct) return direct;
  if (kind.startsWith("civil.")) return { name: "C-SITE", aci: 3 };
  if (kind.startsWith("structural.")) return { name: "S-FRAM", aci: 1 };
  if (kind.startsWith("architecture.")) return { name: "A-ARCH", aci: 7 };
  if (kind.startsWith("electrical.")) return { name: "E-POWR", aci: 1 };
  if (kind.startsWith("plumbing.")) return { name: "P-PIPE", aci: 5 };
  if (kind.startsWith("mechanical.")) return { name: "M-HVAC", aci: 4 };
  return { name: "G-MODL", aci: 7 };
}

export const LAYERS = {
  dimensions: { name: "G-ANNO-DIMS", aci: 2 },
  notes: { name: "G-ANNO-NOTE", aci: 2 },
  tags: { name: "G-ANNO-IDEN", aci: 2 },
  symbols: { name: "G-ANNO-SYMB", aci: 2 },
  revisions: { name: "G-ANNO-REVC", aci: 1 },
  text: { name: "G-ANNO-TEXT", aci: 2 },
  drafted: { name: "G-DETL", aci: 7 },
  lines: { name: "G-LINE", aci: 7 },
  fills: { name: "G-LINE-PATT", aci: 8 },
  tables: { name: "G-ANNO-SCHD", aci: 2 },
  masks: { name: "G-ANNO-MASK", aci: 8 },
  sheet: { name: "G-ANNO-TTLB", aci: 7 },
  viewports: { name: "G-ANNO-NPLT", aci: 8 },
} as const satisfies Readonly<Record<string, LayerSpec>>;

/** Placed annotations, by the shape the drafter picked. Anything else drafted by hand is detailing. */
const ITEM_LAYERS: Readonly<Record<string, LayerSpec>> = {
  dimension: LAYERS.dimensions,
  text: LAYERS.notes,
  tag: LAYERS.tags,
  callout: LAYERS.symbols,
  cloud: LAYERS.revisions,
  field_block: LAYERS.tables,
};

/** What linework is when nothing says: the sheet's own border and title block, a schedule or diagram, or a view's. */
export type Unclaimed = "sheet" | "table" | "view";

/**
 * The layer a printed line, shade or word goes on: its element's, with words on that discipline's text layer and
 * shading on a `-PATT` layer beside the lines, so each can be turned off alone.
 */
export function layerForPrimitive(prim: Primitive, model: ModelState, unclaimed: Unclaimed): LayerSpec {
  const { source } = prim;
  if (source?.item) return ITEM_LAYERS[source.item] ?? LAYERS.drafted;
  const element: BimElement | undefined = source?.elementId ? model.elements[source.elementId] : undefined;
  if (element) {
    const own = layerSpecForKind(element.kind);
    if (prim.kind === "text") return { name: `${own.name.slice(0, 1)}-ANNO-TEXT`, aci: 2 };
    return prim.kind === "fill" ? { name: `${own.name}-PATT`, aci: 8 } : own;
  }
  if (unclaimed !== "view") return unclaimed === "sheet" ? LAYERS.sheet : LAYERS.tables;
  if (prim.kind === "text") return LAYERS.text;
  return prim.kind === "fill" ? LAYERS.fills : LAYERS.lines;
}
