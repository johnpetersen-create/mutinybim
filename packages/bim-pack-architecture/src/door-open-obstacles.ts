// SPDX-License-Identifier: Apache-2.0
/**
 * Open-state plan obstacles for swinging doors (`kernel.opening_obstacle` v1).
 *
 * Supplies each open door leaf's exact 90-degree rotated rectangle polygon from
 * the same hinge, swing side, hand and leaf thickness that plan graphics and
 * door clearance read (`doorLeafSweeps`, `LEAF_MM`). Single, double,
 * double-acting and swing-with-fixed doors are all handled. Non-swinging doors
 * (sliding, pocket, folding, rolling, revolving) and cased openings emit no
 * projecting leaf. Any door whose operation, handing, swing direction, host
 * side or host geometry cannot be read is returned as `unread`, never guessed.
 */
import {
  convexHull2D,
  elementLevel,
  openingBottomOffsetMm,
  type OpeningObstacleOutcome,
  type OpeningObstaclePiece,
  type OpeningObstacleRow,
  type Vec2,
} from "@permitzip/bim-kernel";
import { doorLeafSweeps } from "./graphics";
import { LEAF_MM } from "./opening-dimensions";
import { DOOR_HANDINGS, DOOR_HANDING_KEY, DOOR_OPERATION_KEY, DOOR_SWING_DIRECTIONS, DOOR_SWING_KEY } from "./parameters";
import { valueOf } from "./values";

const HOST_SIDE_KEY = "host.side";
const EPS = 1e-6;

const KNOWN_OPERATIONS: ReadonlySet<string> = new Set([
  "SINGLE_SWING_LEFT",
  "SINGLE_SWING_RIGHT",
  "DOUBLE_DOOR_SINGLE_SWING",
  "DOUBLE_SWING_LEFT",
  "DOUBLE_SWING_RIGHT",
  "DOUBLE_DOOR_DOUBLE_SWING",
  "SLIDING_TO_LEFT",
  "SLIDING_TO_RIGHT",
  "DOUBLE_DOOR_SLIDING",
  "FOLDING_TO_LEFT",
  "FOLDING_TO_RIGHT",
  "DOUBLE_DOOR_FOLDING",
  "REVOLVING",
  "ROLLINGUP",
  "SWING_FIXED_LEFT",
  "SWING_FIXED_RIGHT",
]);
const KNOWN_HANDINGS: ReadonlySet<string> = new Set(DOOR_HANDINGS);
const KNOWN_SWINGS: ReadonlySet<string> = new Set(DOOR_SWING_DIRECTIONS);

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });

function hasUnreadableSwing(el: Parameters<OpeningObstacleRow["openObstacles"]>[1], elements: Parameters<OpeningObstacleRow["openObstacles"]>[0]["elements"]): boolean {
  const rawOp = valueOf(el, elements, DOOR_OPERATION_KEY);
  if (rawOp !== undefined && rawOp !== null) {
    if (typeof rawOp !== "string") return true;
    const op = rawOp.trim().toUpperCase();
    if (op !== "" && !KNOWN_OPERATIONS.has(op)) return true;
  }
  const rawHanding = valueOf(el, elements, DOOR_HANDING_KEY);
  if (rawHanding !== undefined && rawHanding !== null) {
    if (typeof rawHanding !== "string") return true;
    const handing = rawHanding.trim().toUpperCase();
    if (handing !== "" && !KNOWN_HANDINGS.has(handing)) return true;
  }
  const rawSwing = valueOf(el, elements, DOOR_SWING_KEY);
  if (rawSwing !== undefined && rawSwing !== null) {
    if (typeof rawSwing !== "string") return true;
    const swing = rawSwing.trim().toUpperCase();
    if (swing !== "" && !KNOWN_SWINGS.has(swing)) return true;
  }
  const rawSide = valueOf(el, elements, HOST_SIDE_KEY);
  if (rawSide !== undefined && rawSide !== null && rawSide !== 1 && rawSide !== -1) return true;
  return false;
}

export const DOOR_OPEN_OBSTACLE: OpeningObstacleRow = {
  id: "architecture.door_open_leaf",
  label: "Open door leaves",
  openObstacles(model, el, bandMm): OpeningObstacleOutcome {
    if (el.openingType !== "door") return null;
    if (el.classId === "arch.cased_opening") return { kind: "obstacles", pieces: [] };
    const { elements } = model;
    if (hasUnreadableSwing(el, elements)) return { kind: "unread" };
    if (!(el.width > 0 && el.height > 0)) return { kind: "unread" };
    const host = elements[el.hostId];
    const level = host ? elementLevel(elements, host) : null;
    if (!level) return { kind: "unread" };
    const sweeps = doorLeafSweeps(el, elements);
    if (!sweeps) return { kind: "unread" };
    if (sweeps.length === 0) return { kind: "obstacles", pieces: [] };
    const bottom = level.elevationMm + openingBottomOffsetMm(el, elements);
    const top = bottom + el.height;
    if (!(top > bandMm.bottom + EPS && bottom < bandMm.top - EPS)) {
      return { kind: "obstacles", pieces: [] };
    }
    const baseName = el.mark.trim() || el.id;
    const label = `${baseName} (open leaf)`;
    const pieces: OpeningObstaclePiece[] = [];
    for (const s of sweeps) {
      if (!(s.r > 0)) continue;
      const t = Math.min(LEAF_MM, s.r * 0.25);
      const p0 = s.hinge;
      const p1 = add(s.hinge, mul(s.toward, t));
      const p2 = add(p1, mul(s.out, s.r));
      const p3 = add(s.hinge, mul(s.out, s.r));
      const outline = convexHull2D([p0, p1, p2, p3]);
      if (outline.length >= 3) {
        pieces.push({ outline, grade: "exact", zMm: { bottom, top }, label });
      }
    }
    return { kind: "obstacles", pieces };
  },
};
