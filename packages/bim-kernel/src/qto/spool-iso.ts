// SPDX-License-Identifier: Apache-2.0
import { geometryAt } from "../math/geometry-index";
import { organizationOf, phaseCreatedOf } from "../organization/model";
import { boxAabb, elementsAabb, printedBodiesInCrops, type Aabb3 } from "../view3d";
import type { ModelState } from "../types";
import { spoolMembers } from "./spools";

/**
 * The isometric on a spool sheet (#2293): a saved 3D view of the spool alone,
 * drawn from the model like any other view, never lines drawn in its place.
 *
 * The view looks from the south-west, orthographic, at fine detail (pipe
 * double-line with fitting bodies), as of the latest phase any of the spool
 * is built in, so a spool in new work is not left out of the picture. Its 3D crop box is fitted round the
 * spool's pipe and the fittings that go with it, with a little room. Anything
 * else whose body reaches into that box (the next spool's pipe, a wall, a
 * hanger) is hidden in this view only, so the shop sees the spool on its own.
 *
 * The spool's own pipe and fittings draw from the model at every print. The
 * crop box and the hidden list are set when the sheet is drawn: a spool that
 * later grows past its box, or something new placed inside it, shows when the
 * sheet is drawn again.
 */

/** A 3D crop box as `create_3d_view` takes it, model mm. */
export interface SpoolIsoCropBox {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly halfSize: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotationDeg: number;
}

/** Where on the sheet the picture goes: a cell in paper mm (x, y its top-left corner). */
export interface SpoolIsoCell {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One spool's isometric: the view to make and where it sits on the sheet. */
export interface SpoolIsoPicture {
  /** The view's name: the spool and the sheet number, so a second set of sheets does not collide. */
  readonly name: string;
  readonly cropBox: SpoolIsoCropBox;
  /** Model units per paper unit: prefer a usual scale that fits the isometric in its cell. */
  readonly scale: number;
  /** The viewport's centre on the sheet, paper mm. */
  readonly center: { readonly x: number; readonly y: number };
  /** The spool's pipe and fittings, by id. */
  readonly memberIds: readonly string[];
  /** Everything else with a body inside the crop box, hidden in this view only. */
  readonly hiddenElementIds: readonly string[];
  /** The phase the view shows the model as of: the latest any member is built in. Absent when the model has no phases. */
  readonly phaseId?: string;
}

/** Room round the spool inside the crop box, model mm. */
const PAD_MM = 300;
const PICTURE_SCALES = [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192] as const;

/**
 * The cell a spool's isometric takes on a sheet with drawing area `area`: the
 * right part of the sheet, beside the live block (which starts at the left).
 */
export function spoolIsoCell(area: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } }): SpoolIsoCell {
  const width = area.max.x - area.min.x;
  const x = area.min.x + width * 0.55;
  return { x, y: area.min.y, width: area.max.x - x, height: area.max.y - area.min.y };
}

interface SpoolForPicture {
  readonly number: string;
  readonly segmentIds: readonly string[];
  readonly fittingIds: readonly string[];
}

/** Fit all the pictures before reading other printed bodies, so one pass isolates the entire set. */
export function spoolIsoPictures(
  model: ModelState,
  requests: readonly { readonly spool: string | SpoolForPicture; readonly sheetNumber: string }[],
  cell: SpoolIsoCell,
): readonly (SpoolIsoPicture | null)[] {
  const frames = requests.map(({ spool, sheetNumber }) => {
    if (typeof spool !== "string") return fitPicture(model, spool, sheetNumber, cell);
    const { segments, fittings } = spoolMembers(model.elements, spool);
    return fitPicture(model, { number: spool, segmentIds: segments.map((s) => s.id), fittingIds: fittings.map((f) => f.id) }, sheetNumber, cell);
  });
  const hits = printedBodiesInCrops(model, frames.flatMap((p) => p ? [boxAabb(p.cropBox)] : []), "fine");
  let at = 0;
  return frames.map((frame) => {
    if (!frame) return null;
    const members = new Set(frame.memberIds);
    const hiddenElementIds = geometryAt(hits, at++).filter((id) => !members.has(id)).sort();
    return { ...frame, hiddenElementIds };
  });
}

/**
 * The isometric for spool `number` on sheet `sheetNumber`, placed in `cell`,
 * or null when no segment carries the number, nothing in it has a body to
 * draw, or no legal viewport scale will fit the cell.
 */
export function spoolIsoPicture(model: ModelState, number: string, sheetNumber: string, cell: SpoolIsoCell): SpoolIsoPicture | null {
  return spoolIsoPictures(model, [{ spool: number, sheetNumber }], cell)[0] ?? null;
}

/**
 * The same picture for a spool given by its members (`proposeSpools` gives
 * them), for a model where the number is not stored yet.
 */
export function spoolIsoPictureOf(
  model: ModelState,
  spool: SpoolForPicture,
  sheetNumber: string,
  cell: SpoolIsoCell,
): SpoolIsoPicture | null {
  return spoolIsoPictures(model, [{ spool, sheetNumber }], cell)[0] ?? null;
}

function fitPicture(model: ModelState, spool: SpoolForPicture, sheetNumber: string, cell: SpoolIsoCell): Omit<SpoolIsoPicture, "hiddenElementIds"> | null {
  const { number } = spool;
  const memberIds = [...new Set([...spool.segmentIds, ...spool.fittingIds])];
  if (spool.segmentIds.length === 0) return null;
  const box = elementsAabb(model, memberIds, { printedDetail: "fine" });
  if (!box) return null;
  const crop: Aabb3 = {
    min: { x: box.min.x - PAD_MM, y: box.min.y - PAD_MM, z: box.min.z - PAD_MM },
    max: { x: box.max.x + PAD_MM, y: box.max.y + PAD_MM, z: box.max.z + PAD_MM },
  };
  const cropBox: SpoolIsoCropBox = {
    center: { x: Math.round((crop.min.x + crop.max.x) / 2), y: Math.round((crop.min.y + crop.max.y) / 2), z: Math.round((crop.min.z + crop.max.z) / 2) },
    halfSize: { x: Math.round((crop.max.x - crop.min.x) / 2), y: Math.round((crop.max.y - crop.min.y) / 2), z: Math.round((crop.max.z - crop.min.z) / 2) },
    rotationDeg: 0,
  };
  // An isometric of the box: (x + y) across at cos 30°, (x + y) sin 30° plus z high.
  const across = 2 * (cropBox.halfSize.x + cropBox.halfSize.y);
  const width = across * Math.cos(Math.PI / 6);
  const height = across * Math.sin(Math.PI / 6) + 2 * cropBox.halfSize.z;
  if (![cell.x, cell.y, cell.width, cell.height].every(Number.isFinite) || cell.width <= 0 || cell.height <= 0) return null;
  const needed = Math.max(width / (cell.width * 0.9), height / (cell.height * 0.8));
  // A long spool can still overrun its cell at 1:192. Use a whole denominator
  // within the range accepted by both set_view_properties and place_viewport.
  if (!Number.isFinite(needed) || needed > 100000) return null;
  const scale = PICTURE_SCALES.find((s) => s >= needed) ?? Math.ceil(needed);

  const org = organizationOf(model);
  let phaseId: string | undefined;
  for (const id of memberIds) {
    const el = model.elements[id];
    if (!el) continue;
    const phase = phaseCreatedOf(org, el);
    const at = org.phaseIndex.get(phase);
    if (at !== undefined && (phaseId === undefined || at > (org.phaseIndex.get(phaseId) ?? -1))) phaseId = phase;
  }

  return {
    name: `Spool ${number} isometric (${sheetNumber.trim()})`.slice(0, 120),
    cropBox,
    scale,
    center: { x: Math.round(cell.x + cell.width / 2), y: Math.round(cell.y + cell.height / 2) },
    memberIds: [...memberIds].sort(),
    ...(phaseId !== undefined ? { phaseId } : {}),
  };
}
