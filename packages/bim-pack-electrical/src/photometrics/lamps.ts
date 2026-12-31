import {
  extractVerticalCandelaCurve,
  localBounds,
  normalizePhotometricDistribution,
  partToWorld,
  placedGeometry,
  type Lamp,
  type LampSourceRow,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
  type PhotometricDistribution,
  type PhotometricSymmetry,
} from "@permitzip/bim-kernel";
import { ELECTRICAL_MATERIAL } from "../materials";
import { placedLuminaire, type PlacedLuminaire } from "./calc";
import { siteLens } from "./site-lens";
import { sampleCandela } from "./ies-parser";
import { isOnEmergencyCircuit, photometricCatalogFor } from "./parameters";

/** Estimate the IES half-maximum beam cone angle (full angle in degrees) & penumbra softness from a luminaire's candela web. */
function deriveBeamFromWeb(lum: PlacedLuminaire): { readonly beamAngleDeg: number; readonly penumbra: number; readonly peakCd: number } {
  const web = lum.photo.web;
  const scale = lum.photo.lumenScale * lum.photo.llf * lum.tiltFactor;
  let peakCd = 0;
  let peakTheta = 0;
  for (let th = 0; th <= 85; th += 5) {
    const cd = sampleCandela(web, th, 0) * scale;
    if (cd > peakCd) {
      peakCd = cd;
      peakTheta = th;
    }
  }
  if (peakCd <= 1) return { beamAngleDeg: 110, penumbra: 0.7, peakCd: Math.max(100, lum.photo.web.totalLumens * lum.photo.lumenScale * lum.photo.llf * 0.32) };
  let halfMaxTheta = 55;
  let fieldTheta = 75;
  for (let th = peakTheta; th <= 90; th += 5) {
    const cd = sampleCandela(web, th, 0) * scale;
    if (cd <= peakCd * 0.5 && halfMaxTheta === 55) halfMaxTheta = th;
    if (cd <= peakCd * 0.1) {
      fieldTheta = th;
      break;
    }
  }
  const beamAngleDeg = Math.max(36, Math.min(150, halfMaxTheta * 2));
  const spreadRatio = Math.max(0.35, Math.min(0.92, (fieldTheta - halfMaxTheta) / Math.max(15, fieldTheta) + 0.45));
  return { beamAngleDeg, penumbra: spreadRatio, peakCd };
}

interface LocalFixtureBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  /** Tightest lens footprint on the lowest optical surface of the housing. */
  readonly lensCenter: readonly [number, number, number];
  readonly lensSizeXY: readonly [number, number];
  readonly isRound: boolean;
}

/** Derive exact physical diffuser placement and local X/Y aperture from a luminaire's actual 3D part geometry. */
function resolveFixtureLocalBounds(part: PartInstance, type: PartTypeElement, lum: PlacedLuminaire): LocalFixtureBox | null {
  const prims = placedGeometry(type, part);

  const boxes: Array<{ minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; isCylinderZ: boolean; diffuser: boolean }> = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const pr of prims) {
    let bx0: number, bx1: number, by0: number, by1: number, bz0: number, bz1: number;
    let isCylinderZ = false;
    if (pr.kind === "box") {
      bx0 = pr.center[0] - pr.size[0] * 0.5;
      bx1 = pr.center[0] + pr.size[0] * 0.5;
      by0 = pr.center[1] - pr.size[1] * 0.5;
      by1 = pr.center[1] + pr.size[1] * 0.5;
      bz0 = pr.center[2] - pr.size[2] * 0.5;
      bz1 = pr.center[2] + pr.size[2] * 0.5;
    } else if (pr.kind === "cylinder") {
      bx0 = pr.center[0] - pr.radius;
      bx1 = pr.center[0] + pr.radius;
      by0 = pr.center[1] - pr.radius;
      by1 = pr.center[1] + pr.radius;
      bz0 = pr.center[2] - pr.height * 0.5;
      bz1 = pr.center[2] + pr.height * 0.5;
      isCylinderZ = pr.axis === "z";
    } else if (pr.kind === "lying_extrusion") {
      // Stood on its side: its box, as it was drawn here before.
      const b = localBounds([pr])
      ;[bx0, by0, bz0] = b.min
      ;[bx1, by1, bz1] = b.max;
    } else {
      const xs = pr.profile.map((q) => q.x);
      const ys = pr.profile.map((q) => q.y);
      if (xs.length === 0) continue;
      bx0 = Math.min(...xs);
      bx1 = Math.max(...xs);
      by0 = Math.min(...ys);
      by1 = Math.max(...ys);
      bz0 = pr.z;
      bz1 = pr.z + pr.height;
    }
    const diffuser = pr.material === ELECTRICAL_MATERIAL.luminaireDiffuser;
    boxes.push({ minX: bx0, maxX: bx1, minY: by0, maxY: by1, minZ: bz0, maxZ: bz1, isCylinderZ, diffuser });
    if (bx0 < minX) minX = bx0;
    if (bx1 > maxX) maxX = bx1;
    if (by0 < minY) minY = by0;
    if (by1 > maxY) maxY = by1;
    if (bz0 < minZ) minZ = bz0;
    if (bz1 > maxZ) maxZ = bz1;
  }
  const [first] = boxes;
  if (!first || !Number.isFinite(minX)) return null;

  // Choose the optical bottom lens primitive:
  // - For floor-hosted site light poles, pick the TOP luminaire head (highest maxZ) so the lens hugs the 18 ft shoebox head, not the concrete footing!
  // - For pathway bollards, pick the top cylinder and place the optical emitter collar just below the cap (~120 mm down from maxZ).
  // - For wall sconces, pick the projecting luminaire body (largest maxY projection off the wall) so the lens hugs the sconce bottom, not the thin backplate.
  // - For ceiling/pendant fixtures, prefer the lower diffuser, even behind a bezel or louvers.
  let lensPrim = first;
  let lensZMm: number;
  const siteFace = lum.mountKind === "pole" || lum.mountKind === "bollard" ? siteLens(prims) : undefined;
  if (siteFace) {
    lensPrim = siteFace;
    lensZMm = siteFace.minZ - 4;
  } else if (lum.mountKind === "pole") {
    lensPrim = boxes.reduce((best, cur) => (cur.maxZ > best.maxZ ? cur : best), first);
    lensZMm = lensPrim.minZ - 4;
  } else if (lum.mountKind === "bollard") {
    lensPrim = boxes.reduce((best, cur) => (cur.maxZ > best.maxZ ? cur : best), first);
    lensZMm = lensPrim.maxZ - 120;
  } else if (lum.mountKind === "wall") {
    const projecting = boxes.filter((b) => b.maxY - b.minY >= 50);
    const pool = projecting.length > 0 ? projecting : boxes;
    lensPrim = pool.reduce((best, cur) => (cur.minZ < best.minZ ? cur : best), pool[0] ?? first);
    lensZMm = lensPrim.minZ - 2;
  } else {
    const footprint = (b: (typeof boxes)[number]) => (b.maxX - b.minX) * (b.maxY - b.minY);
    let lowest: typeof first | undefined;
    for (const b of boxes) {
      if (!b.diffuser) continue;
      if (!lowest || b.minZ < lowest.minZ || (b.minZ === lowest.minZ && footprint(b) > footprint(lowest))) lowest = b;
    }
    // A pendant can have just an uplight. Reject a face hidden from below by
    // a housing covering most of it. Thin rails, louvers and the suspension
    // height should not decide which side the light is on.
    const blocked = (face: (typeof boxes)[number]) => boxes.some((b) => {
      if (b.minZ >= face.minZ) return false;
      const x = Math.min(b.maxX, face.maxX) - Math.max(b.minX, face.minX);
      const y = Math.min(b.maxY, face.maxY) - Math.max(b.minY, face.minY);
      return x > 0 && y > 0 && x * y > footprint(face) / 2;
    });
    const lens = lowest && !blocked(lowest) ? lowest : undefined;
    lensPrim = lens ?? boxes.filter((b) => b.minZ - minZ < 1).reduce((best, cur) => (footprint(cur) > footprint(best) ? cur : best));
    // Keep a recessed face just clear of its lens but behind the trim. Flush
    // lenses and unmarked fixtures keep the existing 4 mm stand-off.
    const recess = lens ? lens.minZ - minZ : 0;
    lensZMm = recess > 0 ? lensPrim.minZ - Math.min(0.25, recess / 2) : minZ - 4;
  }

  // Just inside the lens, so a dark lens shows no lit rim round it.
  const inset = 2;
  const lx = Math.max(48, lensPrim.maxX - lensPrim.minX - inset);
  const ly = Math.max(48, lensPrim.maxY - lensPrim.minY - inset);
  return {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    lensCenter: [(lensPrim.minX + lensPrim.maxX) * 0.5, (lensPrim.minY + lensPrim.maxY) * 0.5, lensZMm],
    lensSizeXY: [lx, ly],
    isRound: lensPrim.isCylinderZ || (lum.mountKind === "ceiling" && Math.abs(lx - ly) < 30 && lx < 300),
  };
}

function mapIesSymmetry(sym: PlacedLuminaire["photo"]["web"]["symmetry"]): PhotometricSymmetry {
  if (sym === "axial" || sym === "quadrant" || sym === "asymmetric") return sym;
  return "bilateral";
}

function photometricDistributionFromLuminaire(lum: PlacedLuminaire): PhotometricDistribution | undefined {
  const web = lum.photo.web;
  if (web.verticalAngles.length === 0 || web.candela.length === 0 || web.maxCandela <= 0) return undefined;
  const scale = web.candelaScale * lum.photo.lumenScale * lum.photo.llf;
  const scaledGrid = web.candela.map((row) => row.map((cd) => Math.max(0, cd * scale)));
  return normalizePhotometricDistribution({
    symmetry: mapIesSymmetry(web.symmetry),
    verticalAnglesDeg: web.verticalAngles,
    horizontalAnglesDeg: web.horizontalAngles.length > 0 ? web.horizontalAngles : [0],
    candelaGrid: scaledGrid,
    peakCandela: Math.max(1e-6, web.maxCandela * lum.photo.lumenScale * lum.photo.llf),
    yawOffsetDeg: lum.rotationDeg,
  });
}

/**
 * The lamps of one placed fixture: its photometric web, where its housing
 * holds the lens, its normal and emergency lumens
 * (`electrical.emergency_lumens`) and how far a battery fades in 90 minutes.
 */
function lampsOf(elements: ModelState["elements"], part: PartInstance, type: PartTypeElement): readonly Lamp[] {
  const { definition } = type;
  const onEmergency = new Set(isOnEmergencyCircuit(elements, part) ? [part.id] : []);
  const lum = placedLuminaire(elements, part, definition, photometricCatalogFor(elements, part, definition), onEmergency);
  const box = resolveFixtureLocalBounds(part, type, lum);
  const out: Lamp[] = [];
  const { beamAngleDeg, penumbra, peakCd } = deriveBeamFromWeb(lum);
  const web = lum.photo.web;
  const photometricDistribution = photometricDistributionFromLuminaire(lum);
  const candelaCurve = photometricDistribution ? extractVerticalCandelaCurve(photometricDistribution, 19) : undefined;

  const toWorldPos = (lx: number, ly: number, lz: number): readonly [number, number, number] => {
    const w = partToWorld(part, { x: lx, y: ly });
    return [w.x, w.y, lum.levelElevationMm + (part.offsetMm ?? 0) + lz];
  };
  const shape = {
    ...(candelaCurve ? { candelaCurve } : {}),
    ...(photometricDistribution ? { photometricDistribution } : {}),
    ...(lum.photo.fromFile ? { shapeFromFile: true as const } : {}),
  };

  // 1. Pure exit signs & exit/emergency combo sign housings always display a flush red LED EXIT face (never a floating white tilted plane!)
  const isExitUnit = lum.photo.hasExitLegend || lum.photo.isEmergencyOnly;
  if (isExitUnit) {
    const signW = box ? Math.max(160, box.maxX - box.minX - 24) : 280;
    const signH = box ? Math.max(70, box.maxZ - box.minZ - 24) : 96;
    const signD = box ? Math.max(40, box.maxY - box.minY) : 54;
    const signCenter = box
      ? toWorldPos((box.minX + box.maxX) * 0.5, (box.minY + box.maxY) * 0.5, (box.minZ + box.maxZ) * 0.5)
      : ([lum.xMm, lum.yMm, lum.zMm + 60] as const);

    if (lum.photo.hasExitLegend) {
      out.push({
        id: `${lum.id}:sign`,
        elementId: lum.id,
        positionMm: signCenter,
        direction: [0, 0, -1],
        intensityCandela: 0,
        lumens: 0,
        colorHex: 0xff2b2b, // crisp LED red EXIT legend face
        beamAngleDeg: 120,
        penumbra: 0.8,
        rangeMm: 500,
        apertureMm: [signW, signH],
        apertureShape: "rect",
        plane: "vertical_double_face",
        signDepthMm: signD,
        rotationDeg: lum.rotationDeg,
        mountKind: "wall",
        emitterRole: "sign",
        activeInNormal: true,
        activeInBlackout: true,
        blackoutScale: 1,
        blackout90MinScale: 1,
      });
    }

    // Pure exit signs (EX-1) emit signage glow only — no floor floodlight in either normal or blackout mode
    if (lum.photo.isExitSignOnly) return out;

    // Standalone and combo emergency flood heads stay OFF in normal mode, snap ON at emergency_lumens in Blackout!
    const floodPos = box ? toWorldPos(box.lensCenter[0], box.lensCenter[1], box.minZ - 4) : ([lum.xMm, lum.yMm, lum.zMm - 4] as const);
    const emScale = lum.photo.emergencyScale;
    out.push({
      id: `${lum.id}:em-heads`,
      elementId: lum.id,
      positionMm: floodPos,
      direction: [0, 0, -1],
      intensityCandela: peakCd,
      lumens: lum.photo.web.totalLumens * lum.photo.lumenScale * lum.photo.llf,
      colorHex: 0xfff3d4,
      beamAngleDeg,
      penumbra,
      rangeMm: Math.max(4000, Math.min(5800, Math.max(2000, lum.zMm - lum.levelElevationMm) * 1.55)),
      floorElevationMm: lum.levelElevationMm,
      apertureMm: [Math.min(260, signW * 0.7), 64],
      apertureShape: "rect",
      plane: "horizontal",
      rotationDeg: lum.rotationDeg,
      mountKind: "ceiling",
      emitterRole: "emergency_only",
      activeInNormal: false,
      activeInBlackout: lum.photo.isEmergency && emScale > 0,
      blackoutScale: emScale,
      blackout90MinScale: emScale * lum.photo.endOfDischargeFactor,
      ...shape,
    });
    return out;
  }

  // 2. Standard ceiling, pendant & architectural wall sconce luminaires
  //    Aperture uses exact housing local X (length) & local Y (width) — matches native-geometry.ts part boxes at every rotation!
  const fallbackLengthMm = web.lengthM > 0.02 ? web.lengthM * 1000 : 300;
  const fallbackWidthMm = web.widthM > 0.02 ? web.widthM * 1000 : fallbackLengthMm;
  const apertureMm: readonly [number, number] = box ? box.lensSizeXY : [fallbackLengthMm, fallbackWidthMm];
  const isRound = box ? box.isRound : lum.mountKind === "ceiling" && Math.abs(fallbackLengthMm - fallbackWidthMm) < 40 && fallbackLengthMm < 350;
  const emitterPos = box ? toWorldPos(box.lensCenter[0], box.lensCenter[1], box.lensCenter[2]) : ([lum.xMm, lum.yMm, lum.zMm - 4] as const);

  // Aim direction in kernel coordinates:
  // Ceiling/pendant fixtures point straight down [0, 0, -1] (with optional tilt).
  // Wall-mounted sconces / exterior wall packs project forward along local +Y and down at ~52°.
  let dir: readonly [number, number, number];
  if (lum.mountKind === "wall") {
    const outX = -lum.sinRot * 0.56;
    const outY = lum.cosRot * 0.56;
    dir = [outX, outY, -0.828];
  } else if (lum.sinTilt !== 0) {
    const tx = lum.sinTilt * lum.cosRot;
    const ty = lum.sinTilt * lum.sinRot;
    dir = [tx, ty, -lum.cosTilt];
  } else {
    dir = [0, 0, -1];
  }

  // Architectural CCT tints: 3500K warm architectural downlights/pendants, 4000K clean commercial troffers & area poles, 3000K exterior sconces/bollards
  const profileKey = lum.photo.profileId.toLowerCase();
  const colorHex =
    profileKey.includes("troffer")
      ? 0xfff8ee
      : lum.mountKind === "pole"
        ? 0xfff1d6
        : profileKey.includes("exterior") || lum.mountKind === "wall" || lum.mountKind === "bollard"
          ? 0xffe4b8
          : 0xfff0d9;

  // Size SpotLight reach from actual emitter head elevation so tall 18 ft exterior site poles reach
  // across parking stalls (~16–18 m) while interior ceiling fixtures stay bounded to their storey (~1.65x mount height).
  const headHeightMm = Math.max(900, emitterPos[2] - lum.levelElevationMm);
  const mountingHeightMm = lum.mountKind === "pole" || lum.mountKind === "bollard" ? headHeightMm : Math.max(2000, lum.zMm - lum.levelElevationMm);
  const rangeMm =
    lum.mountKind === "pole"
      ? Math.max(12000, Math.min(22000, mountingHeightMm * 3.1))
      : lum.mountKind === "bollard"
        ? Math.max(3200, Math.min(5500, mountingHeightMm * 4.5))
        : lum.mountKind === "wall"
          ? Math.max(3600, Math.min(5800, mountingHeightMm * 1.8))
          : Math.max(4200, Math.min(6400, mountingHeightMm * 1.65));

  const emScale = lum.photo.isEmergency ? lum.photo.emergencyScale : 0;
  out.push({
    id: lum.id,
    elementId: lum.id,
    positionMm: emitterPos,
    direction: dir,
    intensityCandela: peakCd,
    lumens: lum.photo.web.totalLumens * lum.photo.lumenScale * lum.photo.llf,
    colorHex,
    beamAngleDeg,
    penumbra,
    rangeMm,
    floorElevationMm: lum.levelElevationMm,
    apertureMm,
    apertureShape: isRound ? "round" : "rect",
    plane: "horizontal",
    rotationDeg: lum.rotationDeg,
    mountKind: lum.mountKind,
    emitterRole: "standard",
    activeInNormal: true,
    activeInBlackout: lum.photo.isEmergency && emScale > 0,
    blackoutScale: emScale,
    blackout90MinScale: emScale * lum.photo.endOfDischargeFactor,
    ...shape,
  });
  return out;
}

/** The lighting fixtures of a model as lamps. Everything a lamp depends on is looked up from its own part. */
export const ELECTRICAL_LAMPS: LampSourceRow = {
  id: "electrical.fixtures",
  label: "Lighting fixtures",
  kinds: ["part"],
  read(record, elements) {
    if (record.kind !== "part" || record.planned) return null;
    const type = elements[record.typeId];
    return type?.kind === "part_type" && type.definition.category === "lighting_fixture" ? lampsOf(elements, record, type) : null;
  },
};
