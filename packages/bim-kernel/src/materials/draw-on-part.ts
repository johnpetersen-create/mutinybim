import { simplifyStroke } from "../annotation/markups";
import type { Command } from "../commands";
import type { ClearanceFace } from "../part-model/faces";
import type { PartTypeDefinition } from "../parts";
import { elementsOfKind } from "../store";
import type { BimElement, Vec2 } from "../types";
import { MATERIAL_ID_KEY, type MaterialDef } from "./contract";
import { MATERIAL_FIELDS } from "./material-fields";
import { PAINT_LIMITS, paintingCost, type Painting, type PaintMark } from "./painting";
import { partMaterialSchema, partMaterialsSchema, partOwnMaterial, paintPart, type PartMaterial } from "./part-materials";
import { materialIn } from "./registry";

/**
 * Drawing on a part by hand: a line somebody drew becomes a mark, and a set
 * of marks becomes the same edit a script's `parts.paint` makes. Any host
 * with something to draw on (an editor, a walk) goes through here, so all of
 * them keep strokes alike and a script can read and change every one.
 */

/** What a line is drawn with, in the painting's own units. */
export interface PaintBrush {
  readonly color: string;
  readonly width: number;
  /** Takes away what is under the line, down to the material's own colour. */
  readonly erase?: boolean;
}

/** How far, in pixels of the painting, a kept line may be from the one drawn. */
const STROKE_TOLERANCE = 0.35;
/** The most points one line keeps. A longer scribble is drawn a little more roughly. */
const STROKE_POINTS = 2000;

/** A line somebody drew, as a mark. One point is a dot. Null for none. Grows with n log n of its points, once. */
export function strokeMark(points: readonly Vec2[], brush: PaintBrush): PaintMark | null {
  if (points.length === 0) return null;
  const kept = simplifyStroke(points, STROKE_TOLERANCE, STROKE_POINTS);
  const all = kept.flatMap(({ x, y }) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  return { kind: "path", points: all, stroke: brush.color, strokeWidth: brush.width, ...(brush.erase ? { erase: true as const } : {}) };
}

/** What a part's solids and the surfaces of its skins wear: a material's id or name, or null for those with none of their own. In the order they are met. */
export function partFinishes({ geometry, model }: PartTypeDefinition): (string | null)[] {
  const out = new Set<string | null>();
  for (const solid of geometry) out.add(solid.material?.trim() || null);
  for (const f of model?.features ?? []) {
    if (!("operation" in f) || f.operation !== "join") continue;
    if (f.kind !== "skin") out.add(f.material?.trim() || null);
    // A skin's own finish is what its patches wear that name none.
    else for (const patch of f.patches) for (const { material } of [patch, ...(patch.materials ?? [])]) out.add(material?.trim() || f.material?.trim() || null);
  }
  return [...out];
}

type Elements = Readonly<Record<string, BimElement>>;

/** How a solid with no finish looks, for a host that doesn't say how it shows one. */
const BARE: BareLook = { color: "#d3d6d9" };
type BareLook = Pick<MaterialDef, "color" | "roughness" | "metalness">;

/** The material a finish of a part names now, wherever it is kept; for the solids with none of their own, what the type gives them. Null for one nothing knows. */
export function partFinish(elements: Elements, definition: PartTypeDefinition, finish: string | null): MaterialDef | null {
  const ref = finish ?? definition.typeValues?.[MATERIAL_ID_KEY];
  return typeof ref === "string" && ref ? partOwnMaterial(definition, ref) ?? materialIn(elements, ref) : null;
}

/** A word no other material of the part goes by. */
function freeId(definition: PartTypeDefinition, from: string): string {
  const word = from.toLowerCase().replace(/^.*\./, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "drawing";
  const taken = new Set([...(definition.materials ?? []).map((m) => m.id), ...partFinishes(definition)]);
  for (let n = 1; ; n++) {
    const id = `part.${word}${n === 1 ? "" : `_${n}`}`;
    if (!taken.has(id)) return id;
  }
}

/** The finish as a material of the part's own, ready to be drawn on: itself when it already is one, else a copy. */
function ownCopy(elements: Elements, definition: PartTypeDefinition, finish: string | null, bare: BareLook): PartMaterial {
  const own = definition.materials?.find((m) => m.id === finish);
  if (own) return own;
  const def = partFinish(elements, definition, finish);
  const fields = Object.fromEntries(Object.entries(def ?? {}).filter(([key, value]) => key in MATERIAL_FIELDS && value !== undefined));
  const plain = { ...(def ? {} : bare), ...fields, id: freeId(definition, def?.name ?? "drawing"), name: def ? def.name.slice(0, 120) : "Drawing", color: def?.color ?? bare.color };
  const whole = partMaterialSchema.safeParse(plain);
  const read = whole.success ? whole : partMaterialSchema.safeParse({ ...plain, textures: undefined });
  // A look no record may hold keeps its colour.
  return read.success ? read.data : { id: freeId(definition, "drawing"), name: "Drawing", color: bare.color };
}

/** What somebody drew on one finish of a part. */
export interface PartDrawing {
  /** The finish drawn on (`partFinishes`). */
  readonly finish: string | null;
  /** The sheet the marks were drawn on. A finish that has a painting is drawn on at that painting's size. */
  readonly sheet: Pick<Painting, "width" | "height">;
  /** New marks, over what is there. */
  readonly marks: readonly PaintMark[];
  /** Take away what was there first. */
  readonly fresh?: boolean;
  /** The sides that show it, for a painting laid once on each. Absent: as it was, or all. */
  readonly faces?: readonly ClearanceFace[];
  /** How this host shows solids with no finish, so drawing on them leaves the rest as it looked. */
  readonly bare?: BareLook;
}

/** What is painted on a finish now, in colour. */
export function finishPainting(elements: Elements, definition: PartTypeDefinition, finish: string | null): Painting | null {
  return partFinish(elements, definition, finish)?.textures?.paint?.color ?? null;
}

type Drawn = { readonly definition: PartTypeDefinition } | { readonly problem: string };

/**
 * The part type with a drawing on one of its finishes, laid over what that
 * finish has at this moment, so what others changed meanwhile stays. Says
 * plainly why when it can't be.
 */
export function drawOnPart(elements: Elements, definition: PartTypeDefinition, drawing: PartDrawing): Drawn {
  const { finish, sheet, marks, fresh, faces, bare = BARE } = drawing;
  if (!partFinishes(definition).includes(finish)) return { problem: "This part doesn't have that finish any more. Pick another one to draw on." };
  const own = ownCopy(elements, definition, finish, bare);
  const had = finishPainting(elements, definition, finish);
  if (had && (had.width !== sheet.width || had.height !== sheet.height)) return { problem: "Someone changed the size of this painting while you drew. Open it again to draw on the new one." };
  const kept = fresh ? [] : (had?.marks ?? []);
  const all = [...kept, ...marks];
  const { paint: before, fit, faces: hadFaces, ...rest } = own.textures ?? {};
  const { color: _color, ...layers } = before ?? {};
  const paint = { ...layers, ...(all.length > 0 ? { color: { width: sheet.width, height: sheet.height, marks: all } } : {}) };
  const laid = fit ?? (before ? "repeat" : "once");
  const on = laid === "once" ? (faces ?? hadFaces) : undefined;
  const textures = Object.keys(paint).length > 0 ? { ...rest, paint, fit: laid, ...(on && on.length > 0 ? { faces: [...on] } : {}) } : rest;
  const { textures: _textures, ...plain } = own;
  const read = partMaterialSchema.safeParse({ ...plain, ...(Object.keys(textures).length > 0 ? { textures } : {}) });
  if (!read.success) return { problem: read.error.issues[0]?.message ?? "The drawing can't be kept as it is." };
  const painted = paintPart(definition, read.data, { replaces: finish });
  if (!painted) return { problem: "This part doesn't have that finish any more. Pick another one to draw on." };
  const total = partMaterialsSchema.safeParse(painted.materials);
  return total.success ? { definition: painted } : { problem: total.error.issues[0]?.message ?? "The part can't hold that much drawing." };
}

/** Whether `marks` still fit on a sheet with `spent` on it, and what is spent then. Costs what the new marks do. */
export function paintRoom(sheet: Pick<Painting, "width" | "height">, spent: ReturnType<typeof paintingCost>, marks: readonly PaintMark[]): { readonly fits: boolean; readonly spent: ReturnType<typeof paintingCost> } {
  const more = paintingCost({ ...sheet, marks: [...marks] });
  const next = { marks: spent.marks + more.marks, coords: spent.coords + more.coords, drawn: spent.drawn + more.drawn, filled: spent.filled + more.filled, pictures: spent.pictures + more.pictures };
  const fits = next.marks <= PAINT_LIMITS.marks && next.coords <= PAINT_LIMITS.coords && next.drawn <= PAINT_LIMITS.drawn && next.pictures <= PAINT_LIMITS.pictures && next.filled <= PAINT_LIMITS.covered * sheet.width * sheet.height;
  return { fits, spent: next };
}

/** Which placed parts take a drawing: all that share the type, or one, which then gets a type of its own by this name. */
export type DrawnFor = "all" | { readonly partId: string; readonly typeName: string };

/**
 * The one edit that saves a drawing, and one undo takes back:
 * `save_part_types` for every copy, or with it `set_part_type` for one. The
 * same commands `parts.paint` and `equipment.changeType` make.
 */
export function drawingCommand(elements: Elements, typeId: string, drawing: PartDrawing, on: DrawnFor): { readonly command: Command; readonly typeId: string } | { readonly problem: string } {
  const type = elements[typeId];
  if (type?.kind !== "part_type") return { problem: "Someone deleted this part's type while you drew." };
  const drawn = drawOnPart(elements, type.definition, drawing);
  if ("problem" in drawn) return drawn;
  if (on === "all") return { command: { type: "save_part_types", label: `Draw on ${type.definition.typeName}`.slice(0, 160), types: [{ typeId, definition: drawn.definition }] }, typeId };
  const part = elements[on.partId];
  if (part?.kind !== "part") return { problem: "Someone deleted this part while you drew." };
  if (part.typeId !== typeId) return { problem: "Someone changed this part to another type while you drew." };
  const typeName = on.typeName.trim();
  if (!typeName) return { problem: "Give the new type a name." };
  const family = type.definition.familyName.trim().toLowerCase();
  const clash = elementsOfKind(elements, "part_type").some((e) => e.definition.familyName.trim().toLowerCase() === family && e.definition.typeName.trim().toLowerCase() === typeName.toLowerCase());
  if (clash) return { problem: `There is already a ${type.definition.familyName} called "${typeName}". Give this one another name.` };
  const word = typeName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "drawn";
  // A type drawn on is the project's own: it doesn't keep the prefix of the library it came from.
  const base = `${typeId.slice(typeId.indexOf(":") + 1).slice(0, 80)}-${word}`;
  let id = base;
  for (let n = 2; elements[id]; n++) id = `${base}-${n}`;
  const label = `Draw on ${part.mark.trim() || typeName}`.slice(0, 160);
  return {
    command: {
      type: "batch_edits",
      label,
      commands: [
        { type: "save_part_types", label, types: [{ typeId: id, definition: { ...drawn.definition, typeName } }] },
        { type: "set_part_type", label, partIds: [part.id], typeId: id },
      ],
    },
    typeId: id,
  };
}

/** A name for one part's own type that no other type of its family has. */
export function ownTypeName(elements: Elements, typeId: string, mark: string): string {
  const type = elements[typeId];
  if (type?.kind !== "part_type") return mark.trim() || "Drawn on";
  const { familyName, typeName } = type.definition;
  const taken = new Set(elementsOfKind(elements, "part_type").flatMap((e) => (e.definition.familyName === familyName ? [e.definition.typeName.trim().toLowerCase()] : [])));
  const base = `${typeName}, ${mark.trim() ? `drawn on ${mark.trim()}` : "drawn on"}`.slice(0, 110);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
