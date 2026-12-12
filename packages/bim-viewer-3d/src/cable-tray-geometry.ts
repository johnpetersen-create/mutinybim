/**
 * Pure 3D solid builders for rectangular profile runs (`domain === "profile"`):
 * - Open-wall ladder cable trays (`openWallMm !== undefined`): twin C-channel
 *   side rails plus evenly spaced bottom-flange cross rungs.
 * - Enclosed industrial busway / feeder runs (`openWallMm === undefined`):
 *   recessed main housing plus top and bottom extruded cooling-fin flange rails.
 *
 * Pure and deterministic (no Three.js dependency); every solid uses the exact
 * `YXZ` Euler frame (`[0, yaw, pitch]`) from `solid-pose.ts` and `coords.ts`.
 */
import type { RunPoint, RunSegment } from "@permitzip/bim-kernel";
import { kernelToScene, MM, planAngleToSceneYaw, type Vec3Tuple } from "./coords";
import type { RenderGroup, Solid } from "./native-geometry";

const MIN_SIDE_RAIL_THICKNESS_MM = 12;
const RUNG_SPACING_MM = 300;
const RUNG_WIDTH_MM = 25;
const RUNG_HEIGHT_MM = 18;
const RUNG_BOTTOM_FLANGE_OFFSET_MM = 4;

/**
 * Emit detailed box solids for a rectangular `profile` run segment (ladder cable
 * tray or enclosed industrial busway) between `from` and `to` (kernel mm above
 * `floorMm`). Returns `[]` for zero-length or non-rectangular-profile segments.
 */
export function buildProfileRunSolids(
  el: RunSegment,
  from: RunPoint,
  to: RunPoint,
  floorMm: number,
  group: RenderGroup,
  materialId: string | undefined,
): Solid[] {
  if (el.domain !== "profile" || el.size.shape !== "rect") return [];

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const planLen = Math.hypot(dx, dy);
  const len = Math.hypot(planLen, dz);
  if (!Number.isFinite(len) || len <= 1e-6) return [];

  const width = el.size.width;
  const height = el.size.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const isVertical = planLen < 0.01;
  const yaw = isVertical ? 0 : planAngleToSceneYaw(dx, dy);
  const pitch = isVertical
    ? dz >= 0
      ? Math.PI / 2
      : -Math.PI / 2
    : Math.abs(dz) > 1e-6
      ? Math.atan2(dz, planLen)
      : 0;

  const midScene = kernelToScene(
    (from.x + to.x) * 0.5,
    (from.y + to.y) * 0.5,
    floorMm + (from.z + to.z) * 0.5,
  );

  // Orthonormal scene basis matching `rotation.set(0, yaw, pitch, "YXZ")` (`R_y(yaw) * R_z(pitch)`):
  //   local +X (length along travel)
  //   local +Y (tray height / perpendicular up)
  //   local +Z (tray width / horizontal across travel)
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);

  const exX = cosY * cosP;
  const exY = sinP;
  const exZ = -sinY * cosP;

  const eyX = -cosY * sinP;
  const eyY = cosP;
  const eyZ = sinY * sinP;

  const ezX = sinY;
  const ezY = 0;
  const ezZ = cosY;

  const offsetCenter = (lxMm: number, lyMm: number, lzMm: number): Vec3Tuple => {
    const lx = lxMm * MM;
    const ly = lyMm * MM;
    const lz = lzMm * MM;
    return [
      midScene[0] + exX * lx + eyX * ly + ezX * lz,
      midScene[1] + exY * lx + eyY * ly + ezY * lz,
      midScene[2] + exZ * lx + eyZ * ly + ezZ * lz,
    ];
  };

  const makeBox = (
    lxMm: number,
    lyMm: number,
    lzMm: number,
    sizeXMm: number,
    sizeYMm: number,
    sizeZMm: number,
  ): Solid => ({
    elementId: el.id,
    version: el.version,
    group,
    shape: "box",
    center: offsetCenter(lxMm, lyMm, lzMm),
    size: [sizeXMm * MM, sizeYMm * MM, sizeZMm * MM],
    yaw,
    ...(pitch !== 0 ? { pitch } : {}),
    ...(materialId !== undefined ? { materialId } : {}),
  });

  if (el.size.openWallMm !== undefined) {
    // Ladder cable tray: 2 parallel side-rail C-channel walls + bottom-flange cross rungs.
    const railThicknessMm = Math.min(
      Math.max(el.size.openWallMm, MIN_SIDE_RAIL_THICKNESS_MM),
      width * 0.45,
    );
    const railOffsetZ = width * 0.5 - railThicknessMm * 0.5;
    const innerWidthMm = width - 2 * railThicknessMm;

    const solids: Solid[] = [
      makeBox(0, 0, -railOffsetZ, len, height, railThicknessMm),
      makeBox(0, 0, railOffsetZ, len, height, railThicknessMm),
    ];

    if (innerWidthMm > 1) {
      const rungWidthMm = Math.min(RUNG_WIDTH_MM, len);
      const rungHeightMm = Math.min(RUNG_HEIGHT_MM, height * 0.6);
      const bottomClearMm = Math.min(
        RUNG_BOTTOM_FLANGE_OFFSET_MM,
        Math.max(0, (height - rungHeightMm) * 0.1),
      );
      const rungLyMm = -height * 0.5 + rungHeightMm * 0.5 + bottomClearMm;

      const MAX_LADDER_RUNGS = 64;
      const rawRungCount = Math.max(1, Math.floor(len / RUNG_SPACING_MM));
      const rungCount = Math.min(rawRungCount, MAX_LADDER_RUNGS);
      const spacingMm = rungCount > 1 ? Math.max(RUNG_SPACING_MM, len / rungCount) : RUNG_SPACING_MM;
      const firstLx = -((rungCount - 1) * spacingMm) * 0.5;
      for (let i = 0; i < rungCount; i++) {
        const lx = firstLx + i * spacingMm;
        solids.push(makeBox(lx, rungLyMm, 0, rungWidthMm, rungHeightMm, innerWidthMm));
      }
    }

    return solids;
  }

  // Enclosed busway / feeder: recessed main housing + top & bottom cooling-fin flange rails.
  const flangeHeightMm = Math.min(Math.max(height * 0.14, 10), height * 0.24);
  const bodyHeightMm = Math.max(height - 2 * flangeHeightMm, height * 0.5);
  const bodyWidthMm = width * 0.86;
  const flangeOffsetY = height * 0.5 - flangeHeightMm * 0.5;

  return [
    makeBox(0, 0, 0, len, bodyHeightMm, bodyWidthMm),
    makeBox(0, flangeOffsetY, 0, len, flangeHeightMm, width),
    makeBox(0, -flangeOffsetY, 0, len, flangeHeightMm, width),
  ];
}
