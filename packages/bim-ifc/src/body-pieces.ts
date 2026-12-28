import { shapeMaterial, surfaceGroupOfClassPart, surfaceGroupOfShape, type ClassSolidPart, type KindSolidShape, type PartMaterialMesh, type ResolvedPrimitive, type Vec2 } from "@permitzip/bim-kernel";
import type { PieceRef } from "@permitzip/bim-kernel/formats";

/**
 * What the shapes of a body are, so each can show its own colour. A body can go out as fewer shapes than the 3D editor
 * draws (a window as one box): it then shows the piece with the most surface, which is the one a person sees.
 */
export interface BodyPiece extends PieceRef {
  readonly areaMm2: number;
}

interface Prism {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
}

function prismArea({ outline, z0, z1 }: Prism): number {
  let twice = 0;
  let round = 0;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    twice += a.x * b.y - b.x * a.y;
    round += Math.hypot(b.x - a.x, b.y - a.y);
  });
  return Math.abs(twice) + round * Math.abs(z1 - z0);
}

function meshArea(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let sum = 0;
  const at = (corner: number, k: number) => positions[(indices[corner] ?? 0) * 3 + k] ?? 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const [ux, uy, uz] = [at(t + 1, 0) - at(t, 0), at(t + 1, 1) - at(t, 1), at(t + 1, 2) - at(t, 2)];
    const [vx, vy, vz] = [at(t + 2, 0) - at(t, 0), at(t + 2, 1) - at(t, 1), at(t + 2, 2) - at(t, 2)];
    sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return sum;
}

/** A class body's pieces, one per block, as the writer lays them out. */
export function classPieces(parts: readonly ClassSolidPart[]): BodyPiece[] {
  return parts.flatMap((part) => {
    const { shape } = part;
    const is = { group: surfaceGroupOfClassPart(part), materialId: shapeMaterial(shape) ?? part.materialId };
    if (shape.form === "prism") return [{ ...is, areaMm2: prismArea(shape) }];
    if (shape.form === "prisms") return shape.blocks.map((b) => ({ ...is, areaMm2: prismArea(b) }));
    return [{ ...is, areaMm2: shape.form === "mesh" ? meshArea(shape.positionsMm, shape.indices) : 0 }];
  });
}

/** An add-on kind's body: one surface, however many blocks. */
export function kindPiece(shape: KindSolidShape): BodyPiece {
  return { group: surfaceGroupOfShape(shape), materialId: shapeMaterial(shape), areaMm2: 0 };
}

/** A part's solids, one piece each. */
export function primitivePieces(prims: readonly ResolvedPrimitive[]): BodyPiece[] {
  const boxArea = (x: number, y: number, z: number) => 2 * (x * y + y * z + z * x);
  return prims.map((p) => ({
    materialId: p.material,
    areaMm2: p.kind === "box" ? boxArea(...p.size)
      : p.kind === "cylinder" ? 2 * Math.PI * p.radius * (p.radius + p.height)
        : p.kind === "extrusion" ? prismArea({ outline: p.profile, z0: 0, z1: p.height })
          : prismArea({ outline: p.section.map(({ y, z }) => ({ x: y, y: z })), z0: 0, z1: p.length }),
  }));
}

/** A modeled part's body, whose finishes are joined in one mesh per moving piece: the finish with the most surface. */
export function modeledPiece(finishes: readonly PartMaterialMesh[]): BodyPiece {
  const pieces = finishes.map((f) => ({ materialId: f.material, areaMm2: finishes.length > 1 ? meshArea(f.mesh.positions, f.mesh.indices) : 0 }));
  return largestPiece(pieces);
}

/** The piece with the most surface. The first of equals; an element with none shows as its kind does. */
export function largestPiece(pieces: readonly BodyPiece[]): BodyPiece {
  return pieces.reduce<BodyPiece>((best, p) => (p.areaMm2 > best.areaMm2 ? p : best), pieces[0] ?? { areaMm2: 0 });
}
