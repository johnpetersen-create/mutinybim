import { elementSurfaceGroup, elementSurfaces, lookOfSurface, surfaceGroupOfShape, type Surface, type SurfaceLook, type SurfacePiece } from "../materials/surface";
import { greyOfColor } from "../materials/luminance";
import type { RunPoint } from "../routing/types";
import type { BimElement, ModelState } from "../types";
import type { Face, Projector } from "./projection";
import { TONE_GREY, type Tone } from "./sheet";
import type { ElementSolid } from "./solids";

/**
 * What a shaded drawing fills a face with: the color the 3D editor shows there
 * (`elementSurfaces`), lit so a box's sides read apart, see-through where the
 * surface is, and lighter for a background trade. Every fill also says its
 * gray, from the same color's lightness, for a view or a print in gray.
 */

/** A face's fill. `color`: absent in a gray view. */
export interface FaceInk {
  readonly color?: string;
  readonly grey: number;
  /** Absent: opaque. */
  readonly opacity?: number;
}

/** The darkest gray a surface prints in, so black lines still show on it, and the lightest, so it doesn't pass for bare paper or a white mask. */
const DARKEST = 0.3;
const LIGHTEST = 0.94;
/** The least light a face gets, facing away. */
const AMBIENT = 0.75;

/** The gray a surface of this color is filled with: the color's own (`greyOfColor`), over the range that keeps lines readable. */
export function surfaceGrey(rgb: number): number {
  return DARKEST + (LIGHTEST - DARKEST) * greyOfColor(rgb);
}

const sum = (a: RunPoint, ka: number, b: RunPoint, kb: number, c: RunPoint, kc: number): RunPoint => ({ x: a.x * ka + b.x * kb + c.x * kc, y: a.y * ka + b.y * kb + c.y * kc, z: a.z * ka + b.z * kb + c.z * kc });
const dot = (a: RunPoint, b: RunPoint) => a.x * b.x + a.y * b.y + a.z * b.z;
function unit(a: RunPoint): RunPoint {
  const long = Math.sqrt(dot(a, a)) || 1;
  return { x: a.x / long, y: a.y / long, z: a.z / long };
}

/** How the numbers a projector gives change along x, y and z in the model. */
function gradients(projector: Projector): { readonly u: RunPoint; readonly v: RunPoint; readonly near: RunPoint } {
  const o = projector.project({ x: 0, y: 0, z: 0 });
  const x = projector.project({ x: 1, y: 0, z: 0 });
  const y = projector.project({ x: 0, y: 1, z: 0 });
  const z = projector.project({ x: 0, y: 0, z: 1 });
  const along = (read: "u" | "v" | "near"): RunPoint => ({ x: x[read] - o[read], y: y[read] - o[read], z: z[read] - o[read] });
  return { u: along("u"), v: along("v"), near: along("near") };
}

type Side = NonNullable<SurfacePiece["side"]>;

/** Which side of a wall or floor a face is on; an end or a top of a wall is neither side. */
function sideOf(el: BimElement, normal: RunPoint): Side | undefined {
  if (el.kind === "slab") return normal.z > 0.5 ? "top" : "bottom";
  if (el.kind !== "wall") return undefined;
  const dx = el.end.x - el.start.x;
  const dy = el.end.y - el.start.y;
  const out = (normal.y * dx - normal.x * dy) / (Math.hypot(dx, dy) || 1);
  return out > 0.7 ? "left" : out < -0.7 ? "right" : undefined;
}

const hex2 = (c: number) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0");

/** Context nobody models here (a linked building). */
const CONTEXT: SurfacePiece = { group: "wall" };

/** The surfaces of one drawing's elements. `gray`: the view shows no color. `realistic`: it shows what things are made of, not their systems' colors. */
export class SurfaceInks {
  private readonly surfaceOf = new Map<string, (piece: SurfacePiece) => Surface>();
  private readonly looks = new Map<string, SurfaceLook>();
  /** What an element's solid is, for the faces that don't say. */
  private readonly own = new Map<string, SurfacePiece>();

  constructor(private readonly model: ModelState, private readonly gray: boolean, private readonly realistic = false) {}

  /** The look of a face of `solid`; `normal` decides only for a wall or floor finished differently on each side. */
  private look(face: Face, solid: ElementSolid | undefined, normal: () => RunPoint): SurfaceLook {
    const el = this.model.elements[face.owner];
    const says = face.surface ?? solid?.surface ?? (el && solid ? this.ownOf(el, solid) : CONTEXT);
    const side = el && (el.kind === "wall" || el.kind === "slab") ? sideOf(el, normal()) : undefined;
    const key = `${face.owner}|${says.group}|${says.materialId ?? ""}|${side ?? ""}`;
    let look = this.looks.get(key);
    if (!look) {
      let of = this.surfaceOf.get(face.owner);
      if (!of && el) this.surfaceOf.set(face.owner, (of = elementSurfaces(this.model, el)));
      const piece: SurfacePiece = side ? { ...says, side } : says;
      this.looks.set(key, (look = lookOfSurface(this.model, of ? of(piece) : piece, this.realistic)));
    }
    return look;
  }

  private ownOf(el: BimElement, solid: ElementSolid): SurfacePiece {
    let own = this.own.get(el.id);
    if (!own) this.own.set(el.id, (own = { group: elementSurfaceGroup(this.model, el) ?? surfaceGroupOfShape(solid) }));
    return own;
  }

  /** How faces drawn through `projector` are filled. `solidOf`: the solid each is on. */
  through(projector: Projector, solidOf: (owner: string) => ElementSolid | undefined): { readonly seeThrough: (face: Face) => boolean; readonly ink: (face: Face, tone: Tone) => FaceInk } {
    const { u, v, near } = gradients(projector);
    // The way out of a face in the model, from its plane on the drawing.
    const facing = (f: Face) => unit(sum(near, 1, u, -f.a, v, -f.b));
    // Light from over the viewer's left shoulder: a top is brighter than a side, and two sides differ.
    const light = unit(sum(unit(near), 1, unit(v), 0.6, unit(u), -0.4));
    return {
      seeThrough: (face) => (this.look(face, solidOf(face.owner), () => facing(face)).opacity ?? 1) < 1,
      ink: (face, tone) => {
        const normal = facing(face);
        const { color, opacity } = this.look(face, solidOf(face.owner), () => normal);
        const lit = AMBIENT + (1 - AMBIENT) * Math.max(0, dot(normal, light));
        const see = opacity !== undefined && opacity < 1 ? { opacity } : {};
        const grey = surfaceGrey(color) * lit;
        if (this.gray) return { grey, ...see };
        const paler = TONE_GREY[tone];
        const channel = (shift: number) => {
          const c = ((color >> shift) & 0xff) * lit;
          return hex2(c + (255 - c) * paler);
        };
        return { color: `#${channel(16)}${channel(8)}${channel(0)}`, grey, ...see };
      },
    };
  }
}
