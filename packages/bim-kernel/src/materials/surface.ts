import { NETWORK_ADAPTER_POINT } from "../connections/adapter-point";
import { activePackSet } from "../packs/scope";
import type { PartCategory } from "../parts";
import type { ClassSolidPart } from "../kinds/class-solids-point";
import type { KindSolidShape } from "../registry/kind-row-faces";
import { colourNumber, styleOfSystemId } from "../routing/system-graphics";
import type { RunFitting, RunSegment } from "../routing/types";
import type { BimElement, ModelState } from "../types";
import type { MaterialDef } from "./contract";
import { linearLight, parseHexColor } from "./luminance";
import { partOwnMaterial } from "./part-materials";
import { instanceMaterial, materialIn, materialOf, resolveElementFaceMaterials, resolveElementSurfaceMaterial } from "./registry";
import { wallExteriorSide } from "./wall-side";

/**
 * The color a surface shows, decided once for the 3D editor, a shaded drawing
 * and an exported 3D file, so all three agree.
 *
 * `elementSurfaces` names the surface of each piece of an element's body: the
 * finish set on the element, else the piece's own (a storefront's bars), the
 * wall or floor side's, the run's usual metal or plastic, else the type's or
 * its outer layer's; with a system's color over a run. `surfaceLook` turns
 * that into a color, how it takes light and how see-through it is.
 */

/** What a body is made as, for a piece with no material of its own. Hosts can draw one batch per group. */
export type SurfaceGroup = keyof typeof SURFACE_GROUP_LOOK | (string & {});

export interface SurfaceLook {
  /** 0xRRGGBB. */
  readonly color: number;
  readonly roughness: number;
  readonly metalness: number;
  /** Absent: opaque. */
  readonly opacity?: number;
}

/** How each group looks with no material. */
export const SURFACE_GROUP_LOOK = {
  pipe: { color: 0x2ea86b, roughness: 0.4, metalness: 0.3 },
  wall: { color: 0xdedbd5, roughness: 0.9, metalness: 0 },
  slab: { color: 0xc9c6c0, roughness: 0.95, metalness: 0 },
  structure: { color: 0x9aa3ab, roughness: 0.8, metalness: 0.1 },
  ground: { color: 0x9aa3ab, roughness: 0.8, metalness: 0.1 },
  riser: { color: 0x7a5bd8, roughness: 0.45, metalness: 0.3 },
  furnishing: { color: 0xb59a7a, roughness: 0.85, metalness: 0 },
  insulation: { color: 0xe8d9a8, roughness: 0.95, metalness: 0, opacity: 0.35 },
  mounting_plane: { color: 0x8fb3d9, roughness: 0.9, metalness: 0, opacity: 0.25 },
  filler: { color: 0x3c3a37, roughness: 0.42, metalness: 0.32 },
  closure: { color: 0xb7b1a6, roughness: 0.5, metalness: 0 },
  translucent: { color: 0xb8c0c8, roughness: 0.78, metalness: 0.05, opacity: 0.28 },
  glazing: { color: 0x7ba9c4, roughness: 0.06, metalness: 0.28, opacity: 0.36 },
} as const satisfies Readonly<Record<string, SurfaceLook>>;

/** What a group is made of where the picture is meant to look real. The colors above tell systems apart in a drawing. Absent: the same in both. */
const REALISTIC_LOOK: Readonly<Partial<Record<string, SurfaceLook>>> = {
  pipe: { color: 0xe6e8e6, roughness: 0.28, metalness: 0 },
  riser: { color: 0xb4babd, roughness: 0.42, metalness: 0.85 },
};

/** A finish group an adapter brings. `realistic`: its look in a realistic view, where that differs. */
export interface NetworkSurfaceGroup extends SurfaceLook {
  readonly label: string;
  readonly realistic?: SurfaceLook;
}

/** A network owns the rendering of its routes; an unregistered route still has a body. */
interface RouteSurface {
  readonly segment: SurfaceGroup;
  readonly fitting?: SurfaceGroup;
  readonly useSystemColor?: boolean;
  readonly material: (run: RunSegment | RunFitting) => string | undefined;
}

export interface NetworkSurfaces {
  readonly groups?: Readonly<Record<string, NetworkSurfaceGroup>>;
  readonly roles?: Readonly<Record<string, SurfaceGroup>>;
  readonly parts?: Partial<Record<PartCategory, SurfaceGroup>>;
  readonly runs?: Readonly<Record<string, RouteSurface>>;
  readonly insulation?: Readonly<Record<string, string>>;
}

/** What is wrong with the default finishes an adapter brings, in words (pack conformance). `groups`: every group any installed adapter brings. */
export function networkSurfaceProblems(surfaces: NetworkSurfaces, groups: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const share = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;
  for (const [name, group] of Object.entries(surfaces.groups ?? {})) {
    if (Object.hasOwn(SURFACE_GROUP_LOOK, name)) out.push(`surface group "${name}" is the kernel's own; choose another name`);
    if (typeof group.label !== "string" || !group.label.trim()) out.push(`surface group "${name}" has no label`);
    const looks: readonly (readonly [string, SurfaceLook])[] = [["", group], ...(group.realistic ? [["realistic ", group.realistic] as const] : [])];
    for (const [which, { color, roughness, metalness, opacity }] of looks) {
      if (!Number.isInteger(color) || color < 0 || color > 0xffffff) out.push(`surface group "${name}": ${which}color must be a number from 0 to 0xFFFFFF`);
      if (!share(roughness) || !share(metalness) || !share(opacity ?? 1)) out.push(`surface group "${name}": ${which}roughness, metalness and opacity must be from 0 to 1`);
    }
  }
  const named = [...Object.values(surfaces.roles ?? {}), ...Object.values(surfaces.parts ?? {}), ...Object.values(surfaces.runs ?? {}).flatMap((run) => [run.segment, run.fitting ?? run.segment])];
  for (const name of new Set(named)) if (!Object.hasOwn(SURFACE_GROUP_LOOK, name) && !groups.has(name)) out.push(`no installed adapter brings the surface group "${name}"`);
  for (const [domain, run] of Object.entries(surfaces.runs ?? {})) if (typeof run.material !== "function") out.push(`runs "${domain}": material must be a function`);
  return out;
}

/** Build the lookup once per installed pack set, never once per face. */
function palette() {
  const set = activePackSet();
  return set.memo("kernel.surface.palette", () => {
    const groups = new Map<string, NetworkSurfaceGroup>();
    const roles = new Map<string, SurfaceGroup>();
    const parts = new Map<string, SurfaceGroup>();
    const runs = new Map<string, RouteSurface>();
    const insulation = new Map<string, string>();
    // Resolve collisions in installation order. A later add-on cannot repaint an existing domain.
    for (const { surfaces } of [...set.items(NETWORK_ADAPTER_POINT)].reverse()) {
      if (!surfaces) continue;
      for (const [key, look] of Object.entries(surfaces.groups ?? {})) groups.set(key, look);
      for (const [key, group] of Object.entries(surfaces.roles ?? {})) roles.set(key, group);
      for (const [key, group] of Object.entries(surfaces.parts ?? {})) parts.set(key, group);
      for (const [key, run] of Object.entries(surfaces.runs ?? {})) runs.set(key, run);
      for (const [key, id] of Object.entries(surfaces.insulation ?? {})) insulation.set(key, id);
    }
    return { groups, parts, roles, runs, insulation };
  });
}

/** How a group looks with no material. `realistic`: in a view meant to look real. */
export function surfaceGroupLook(group: SurfaceGroup, realistic = false): SurfaceLook {
  if (Object.hasOwn(SURFACE_GROUP_LOOK, group)) return (realistic ? REALISTIC_LOOK[group] : undefined) ?? SURFACE_GROUP_LOOK[group as keyof typeof SURFACE_GROUP_LOOK];
  const brought = palette().groups.get(group);
  return (realistic ? brought?.realistic : undefined) ?? brought ?? SURFACE_GROUP_LOOK.furnishing;
}

export function networkSurfaceName(group: SurfaceGroup): string | undefined {
  return palette().groups.get(group)?.label;
}

export function surfaceGroupOfPart(category: PartCategory): SurfaceGroup {
  return palette().parts.get(category) ?? "furnishing";
}

export function surfaceGroupOfRun(el: RunSegment | RunFitting): SurfaceGroup {
  const route = palette().runs.get(el.domain);
  return (el.kind === "run_fitting" ? route?.fitting : undefined) ?? route?.segment ?? "pipe";
}

/** The group of an element's body, for a piece that doesn't say its own. Null: the body its kind draws says (`surfaceGroupOfShape`). */
export function elementSurfaceGroup(model: Pick<ModelState, "elements">, el: BimElement): SurfaceGroup | null {
  switch (el.kind) {
    case "wall":
      return "wall";
    case "slab":
    case "ceiling":
      return "slab";
    case "column":
    case "beam":
      return "structure";
    case "run_segment":
    case "run_fitting":
      return surfaceGroupOfRun(el);
    case "load_point":
      return "pipe";
    case "component":
      return "furnishing";
    case "part_type":
      return surfaceGroupOfPart(el.definition.category);
    case "part": {
      const type = model.elements[el.typeId];
      return type?.kind === "part_type" ? surfaceGroupOfPart(type.definition.category) : null;
    }
    default:
      return null;
  }
}

/** The group of a body an add-on's kind draws, from what it says the body is. */
export function surfaceGroupOfShape(shape: { readonly category?: string | null; readonly role?: string }): SurfaceGroup {
  if (shape.category === "walls") return "wall";
  const role = shape.role;
  return !role || role === "mep" ? "pipe" : palette().roles.get(role) ?? "structure";
}

/** The material a body's own triangles name (an imported mesh, a site surface). */
export function shapeMaterial(shape: KindSolidShape): string | undefined {
  return shape.form === "mesh" ? shape.materialId : undefined;
}

/** The group of one part of a class body. */
export function surfaceGroupOfClassPart(part: ClassSolidPart): SurfaceGroup {
  if (part.look === "glazing" || part.look === "closure" || part.look === "translucent") return part.look;
  // A part of a wall with its own finish is a frame in it (a storefront's bars), not the wall's face.
  if (part.shape.role === "mep") return "pipe";
  const group = palette().roles.get(part.shape.role);
  if (group) return group;
  return part.shape.category === "walls" && !part.materialId ? "wall" : "filler";
}

/** One surface, by name: what a renderer batches and an exporter lists. */
export interface Surface {
  readonly group: SurfaceGroup;
  /** A material's id. Absent: the group's look. */
  readonly materialId?: string;
  /** The material itself, when a part type brings its own: no registry or model holds it. */
  readonly finish?: MaterialDef;
  /** 0xRRGGBB: the run's system color, shown over its material. */
  readonly tint?: number;
}

/** A piece of a body, and what it says of itself. */
export interface SurfacePiece {
  readonly group: SurfaceGroup;
  /** The material named on this piece alone (a frame beside its glass). */
  readonly materialId?: string;
  /** Which way this part of a wall or floor faces, where its sides are finished differently. */
  readonly side?: "left" | "right" | "top" | "bottom";
}

/** The usual material of a run nobody gave a finish, where an installed add-on has it. */
export function usualRunMaterial(el: RunSegment | RunFitting): string | undefined {
  const id = palette().runs.get(el.domain)?.material(el);
  return id && materialOf(id) ? id : undefined;
}

function runInsulationMaterial(el: RunSegment | RunFitting): string | undefined {
  const id = palette().insulation.get(el.domain);
  return id && materialOf(id) ? id : undefined;
}

/** A wall's or floor's finish on one side. */
function sideMaterial(model: Pick<ModelState, "elements">, el: BimElement): ((side: SurfacePiece["side"]) => string | undefined) | null {
  if (el.kind !== "wall" && el.kind !== "slab") return null;
  const faces = resolveElementFaceMaterials(model, el);
  if (el.kind === "slab") {
    const { top, bottom } = faces;
    return (side) => (side === "bottom" ? (bottom ?? top) : (top ?? bottom))?.id;
  }
  const { exterior, interior } = faces;
  if (!exterior || !interior || exterior.id === interior.id) return () => (exterior ?? interior)?.id;
  let outside: "left" | "right" | undefined;
  return (side) => {
    if (side !== "left" && side !== "right") return exterior.id;
    outside ??= wallExteriorSide(model, el);
    return side === outside ? exterior.id : interior.id;
  };
}

/** The surface of each piece of one element's body. Call it inside the model's add-on scope (`withModelPacks`). */
export function elementSurfaces(model: Pick<ModelState, "elements">, el: BimElement): (piece: SurfacePiece) => Surface {
  const run = el.kind === "run_segment" || el.kind === "run_fitting" ? el : null;
  const style = run && palette().runs.get(run.domain)?.useSystemColor !== false ? styleOfSystemId(model.elements, run.systemId) : null;
  const tint = style ? { tint: colourNumber(style.colour) } : {};
  const usual = run ? usualRunMaterial(run) : undefined;
  const own = resolveElementSurfaceMaterial(model, el);
  // A finish set on this element covers its parts' own; a wall's or floor's covers one side at a time.
  const covers = own !== null && el.kind !== "wall" && el.kind !== "slab" && instanceMaterial(model, el) !== null;
  const sided = sideMaterial(model, el);
  const type = el.kind === "part" ? model.elements[el.typeId] : el;
  const brings = (ref: string | undefined) => (type?.kind === "part_type" ? partOwnMaterial(type.definition, ref) : null);
  return (piece) => {
    const { group } = piece;
    if (group === "insulation" && run) {
      const wrap = piece.materialId ?? runInsulationMaterial(run);
      return wrap ? { group, materialId: wrap } : { group };
    }
    // Glass stays glass whatever its frame is finished in, and an envelope still shows what is in it.
    if (group === "glazing" || group === "translucent" || group === "insulation") return piece.materialId ? { group, materialId: piece.materialId } : { group };
    if (covers) return { group, materialId: own.id };
    const brought = brings(piece.materialId);
    if (brought) return { group, materialId: brought.id, finish: brought };
    const materialId = piece.materialId ?? sided?.(piece.side) ?? usual ?? own?.id;
    return { group, ...(materialId ? { materialId } : {}), ...tint };
  };
}

/**
 * How much of a color can be bare metal, 0 to 1. Metal has no color but its
 * reflection, and every bare one throws back about half the light or more.
 * What is darker is paint, anodizing, primer or rust over it, which has a color
 * of its own and white highlights. Taken as metal it is black in any room.
 */
export function bareMetal(rgb: number): number {
  const brightest = Math.max(linearLight(((rgb >> 16) & 0xff) / 255), linearLight(((rgb >> 8) & 0xff) / 255), linearLight((rgb & 0xff) / 255));
  const t = Math.min(1, Math.max(0, (brightest - 0.15) / 0.3));
  return t * t * (3 - 2 * t);
}

/**
 * What a surface looks like. `material`: its definition, when it names one the
 * model has. `realistic`: in a view meant to look real, where a system's pipe
 * is copper and not the color that tells it apart in a drawing, and a dark metal
 * is the coat on it (`bareMetal`), unless a picture says where it is bare.
 */
export function surfaceLook(surface: Pick<Surface, "group" | "tint">, material: MaterialDef | null, realistic = false): SurfaceLook {
  const base = surfaceGroupLook(surface.group, realistic);
  const opacity = material?.opacity ?? base.opacity;
  const color = (realistic ? undefined : surface.tint) ?? (material ? parseHexColor(material.color) : null) ?? base.color;
  const metalness = material?.metalness ?? base.metalness;
  const pictured = Boolean(material?.textures?.metalness ?? material?.textures?.paint?.shine);
  return {
    color,
    roughness: material?.roughness ?? base.roughness,
    metalness: realistic && !pictured ? metalness * bareMetal(color) : metalness,
    ...(opacity !== undefined ? { opacity } : {}),
  };
}

/** `surfaceLook`, with the material read from the model. */
export function lookOfSurface(model: Pick<ModelState, "elements">, surface: Surface, realistic = false): SurfaceLook {
  return surfaceLook(surface, surface.finish ?? (surface.materialId ? materialIn(model.elements, surface.materialId) : null), realistic);
}
