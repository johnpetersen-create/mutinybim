// SPDX-License-Identifier: Apache-2.0
import { elementPlacementOf, type BimElement, type Vec2 } from "@permitzip/bim-kernel";

/** The instructions used to place a sweep on one face of a straight wall. */
export const SWEEP_WALL_BINDING_KEY = "architecture.sweep_wall_binding";
export interface SweepWallBinding {
  readonly wallId: string;
  readonly side: "left" | "right" | "exterior";
  /** Height above the wall base, mm. Null follows the wall's top. */
  readonly heightMm: number | null;
  readonly extendMm: number;
}

export function encodeSweepWallBinding(binding: SweepWallBinding): string {
  return JSON.stringify(binding);
}

/** Stored values may come from imported or older models. */
export function sweepWallBindingOf(el: BimElement): SweepWallBinding | null {
  const raw = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[SWEEP_WALL_BINDING_KEY] : undefined;
  if (typeof raw !== "string") return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.wallId !== "string" || !v.wallId.trim() ||
    (v.side !== "left" && v.side !== "right" && v.side !== "exterior") ||
    (v.heightMm !== null && (typeof v.heightMm !== "number" || !Number.isFinite(v.heightMm))) ||
    typeof v.extendMm !== "number" || !Number.isFinite(v.extendMm)) return null;
  return { wallId: v.wallId, side: v.side, heightMm: v.heightMm as number | null, extendMm: v.extendMm };
}

type Elements = Readonly<Record<string, BimElement>>;
export type SweepWallFrame =
  | { readonly status: "ready"; readonly levelId: string; readonly side: "left" | "right"; readonly points: readonly [Vec2, Vec2]; readonly baseMm: number }
  | { readonly status: "unknown"; readonly reason: string };

/** The same placement calculation is used to create trim and to check it later. */
export function sweepWallFrame(elements: Elements, binding: SweepWallBinding): SweepWallFrame {
  const wall = elements[binding.wallId];
  if (!wall || wall.kind !== "wall") return { status: "unknown", reason: `"${binding.wallId}" is not a wall in the model.` };
  const view = elementPlacementOf(elements, wall);
  const placement = view?.placement;
  if (!view?.levelKnown || placement?.kind !== "line") return { status: "unknown", reason: "The wall's straight placement or level is not available." };
  if (![placement.startOffsetMm, placement.endOffsetMm, wall.thickness, binding.heightMm ?? wall.height, binding.extendMm].every(Number.isFinite) || wall.thickness <= 0) {
    return { status: "unknown", reason: "The wall height, thickness or placement is invalid." };
  }
  if (Math.abs(placement.startOffsetMm - placement.endOffsetMm) > 0.5) return { status: "unknown", reason: "The wall's base slopes." };
  const side = binding.side === "exterior" ? wall.values?.["material.exterior_side"] : binding.side;
  if (side !== "left" && side !== "right") return { status: "unknown", reason: "The wall does not state which face is exterior." };
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 1) return { status: "unknown", reason: "The wall has no usable length." };
  const ux = dx / length;
  const uy = dy / length;
  const half = wall.thickness / 2 * (side === "left" ? 1 : -1);
  const at = (p: Vec2, along: number): Vec2 => ({ x: p.x + ux * along - uy * half, y: p.y + uy * along + ux * half });
  return {
    status: "ready", levelId: placement.levelId, side,
    points: [at(wall.start, -binding.extendMm), at(wall.end, binding.extendMm)],
    baseMm: placement.startOffsetMm + (binding.heightMm ?? wall.height),
  };
}
