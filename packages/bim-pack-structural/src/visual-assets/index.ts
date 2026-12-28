// SPDX-License-Identifier: Apache-2.0
import {
  BUILTIN_LIBRARY_VERSION, localBounds, PART_VISUAL_PARAM, partTypeDefinitionSchema, resolveGeometry,
  type BuiltinPartTypeRow, type ParamDef, type PartTypeDefinition, type PartVisualDef, type PartVisualSource, type VisualAssetDef,
} from "@permitzip/bim-kernel";
import { ENGINEERED_PIECES } from "./engineered";
import { HARDWARE_PIECES } from "./hardware";
import { LUMBER_PIECES } from "./lumber";
import { planGap, planMid, type Piece } from "./piece";
import { dataUri, Sculpture, type V3 } from "./sculpt";
import { COLD_FORMED_PIECES } from "./cold-formed";
import { MASONRY_PIECES, REINFORCEMENT_PIECES } from "./masonry";
import { FOUNDATION_PIECES, STEEL_PIECES } from "./steel-and-concrete";
import { TRUSS_PIECES } from "./trusses";

/**
 * The structural visual library. Each piece is a built-in part type with its own plain geometry, which every check,
 * quantity, drawing and export reads, and a detailed mesh for 3D drawn from the same sizes the first time it is seen.
 *
 * Every piece is a generic illustration made here in code. None is a maker's product, none gives a capacity, and none
 * is read by a structural check.
 */
export const STRUCTURAL_VISUAL_PIECES: readonly Piece[] = [...LUMBER_PIECES, ...ENGINEERED_PIECES, ...TRUSS_PIECES, ...HARDWARE_PIECES, ...STEEL_PIECES, ...FOUNDATION_PIECES, ...MASONRY_PIECES, ...REINFORCEMENT_PIECES, ...COLD_FORMED_PIECES];

export const structuralVisualId = (slug: string): string => `structural.${slug.replace(/-/g, "_")}`;
export const structuralPartTypeId = (slug: string): string => `builtin:struct-${slug}@1`;

interface Drawn {
  readonly uri: string;
  readonly bounds: { readonly min: V3; readonly max: V3 };
  readonly triangles: number;
  readonly bytes: number;
}

/** Enough for every piece once and a building's worth of odd lengths. The oldest goes when it is full. */
const KEPT = 160;
const kept = new Map<string, Drawn | null>();

function names(piece: Piece): string[] {
  return [...piece.params.map((p) => p.name), ...(piece.also ?? [])];
}

/** The piece's mesh at a part's size, or null when that size can't be drawn. The same size is made once. */
export function drawStructuralPiece(piece: Piece, source: PartVisualSource): Drawn | null {
  const values = names(piece).map((name) => source.value(name));
  if (piece.params.some((_, i) => { const v = values[i]; return typeof v !== "number" || !Number.isFinite(v); })) return null;
  // To a hundredth of a millimetre: two lengths that look the same share one mesh.
  const key = `${piece.slug}|${values.map((v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)).join("|")}`;
  const had = kept.get(key);
  if (had !== undefined) {
    kept.delete(key);
    kept.set(key, had);
    return had;
  }
  const made = make(piece, source);
  kept.set(key, made);
  const oldest = kept.size > KEPT ? kept.keys().next().value : undefined;
  if (oldest !== undefined) kept.delete(oldest);
  return made;
}

function make(piece: Piece, source: PartVisualSource): Drawn | null {
  // A size outside what the piece was drawn for keeps its plain body.
  const fits = piece.params.every((p) => { const v = source.value(p.name); return typeof v === "number" && v >= p.min - 1e-6 && v <= p.max + 1e-6; });
  if (!fits) return null;
  const s = new Sculpture();
  try {
    piece.draw(s, (name) => { const v = source.value(name); if (typeof v !== "number") throw new Error(`${piece.name} has no ${name}.`); return v; }, source);
  } catch {
    // The sizes don't go together (an opening taller than its web). The plain body still shows them.
    return null;
  }
  const bytes = s.toGlb(piece.name);
  return { uri: dataUri(bytes), bounds: s.bounds(), triangles: s.triangleCount, bytes: bytes.length };
}

function definitionOf(piece: Piece): PartTypeDefinition {
  const marked = (def: PartTypeDefinition): PartTypeDefinition => ({
    ...def,
    familyName: piece.category === "Trusses" && piece.definition ? "Truss (illustration)" : piece.category,
    typeName: piece.name,
    description: piece.description,
    typeParams: [...def.typeParams, { ...PART_VISUAL_PARAM }],
    typeValues: { ...def.typeValues, [PART_VISUAL_PARAM.name]: structuralVisualId(piece.slug) },
    source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
  });
  if (piece.definition) return partTypeDefinitionSchema.parse({ ...marked(piece.definition), typeMark: undefined, tagFields: ["mark"] });
  const def = (p: Piece["params"][number]): ParamDef => ({
    name: p.name, label: p.label, kind: p.kind, ...(p.kind === "length" ? { unit: "mm" as const } : {}), min: p.min, max: p.max, default: p.value,
  });
  const own = piece.params.filter((p) => !p.each);
  const [x0, x1, y0, y1] = piece.plan;
  return partTypeDefinitionSchema.parse(marked({
    familyName: "", typeName: "", category: "generic", hosting: piece.hosting,
    typeParams: own.map(def), typeValues: Object.fromEntries(own.map((p) => [p.name, p.value])), instanceParams: piece.params.filter((p) => p.each).map(def),
    connectors: [], geometry: [...piece.body],
    symbol: [{ kind: "rect", center: [planMid(x0, x1), planMid(y0, y1)], size: [planGap(x0, x1), planGap(y0, y1)] }],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
  }));
}

export const STRUCTURAL_VISUAL_PART_TYPES: readonly BuiltinPartTypeRow[] = STRUCTURAL_VISUAL_PIECES.map((piece) => ({ entry: { id: structuralPartTypeId(piece.slug), definition: definitionOf(piece) } }));

export const STRUCTURAL_PART_VISUALS: readonly PartVisualDef[] = STRUCTURAL_VISUAL_PIECES.map((piece) => ({
  id: structuralVisualId(piece.slug),
  label: piece.name,
  reads: names(piece),
  draw: (part) => { const made = drawStructuralPiece(piece, part); return made && { format: "glb", uri: made.uri }; },
  bounds: (part) => drawStructuralPiece(piece, part)?.bounds ?? null,
}));

/** A piece at the sizes its part type starts with. */
function asBuilt(definition: PartTypeDefinition): PartVisualSource {
  const start = new Map([...definition.typeParams, ...definition.instanceParams].map((p) => [p.name, definition.typeValues[p.name] ?? p.default]));
  return { definition, value: (name) => start.get(name) };
}

const SWATCH = { "Dimensional lumber": "#d9bd8c", "Engineered wood": "#c4945e", Trusses: "#cfae7a", "Connection hardware": "#b4bbc0", Steel: "#6b737a", Foundations: "#b6b3ab", Masonry: "#a9a69e", Reinforcement: "#6c4f43", "Cold-formed steel": "#aeb6bc" } as const;

/**
 * The same pieces as asset browsers list them. Each mesh is made when its picture is first asked for. Listing, filtering
 * and searching make none, and neither does reading any field but `uri`.
 */
export const STRUCTURAL_VISUAL_ASSETS: readonly VisualAssetDef[] = STRUCTURAL_VISUAL_PIECES.map((piece, i) => {
  const definition = STRUCTURAL_VISUAL_PART_TYPES[i]?.entry.definition;
  if (!definition) throw new Error(`${piece.name} has no part type.`);
  const source = asBuilt(definition);
  const built = (from: PartVisualSource) => {
    const made = drawStructuralPiece(piece, from);
    if (!made) throw new Error(`${piece.name} can't be drawn at its own starting size.`);
    return made.uri;
  };
  const { preview } = piece;
  return {
    id: structuralVisualId(piece.slug), name: piece.name, domain: "structural", category: piece.category, componentType: piece.component, catalogKind: "item",
    description: piece.description, tags: piece.tags, materialIds: piece.materials, previewColor: SWATCH[piece.category], origin: piece.origin,
    ...(piece.featured ? { featured: true } : {}),
    format: "glb", license: "Apache-2.0", author: "MutinyBIM", source: "builtin", dimensionBasis: "illustrative",
    partTypeId: structuralPartTypeId(piece.slug), partVisualId: structuralVisualId(piece.slug),
    get uri() { return built(source); },
    get previewUri() { return preview && built({ definition, value: (name) => preview[name] ?? source.value(name) }); },
    get boundsMm() {
      const { min, max } = localBounds(resolveGeometry(definition));
      return { widthMm: max[0] - min[0], depthMm: max[1] - min[1], heightMm: max[2] - min[2] };
    },
  };
});
