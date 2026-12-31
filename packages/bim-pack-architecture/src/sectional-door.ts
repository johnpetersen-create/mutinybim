import { elementTypeValue, type BimElement, type ClassSolidPart, type ClassSolidsRow, type KindSolidContext } from "@permitzip/bim-kernel";
import { box, frame, holeOf } from "./opening-body";
import { sectionalBackroomMm, SECTIONAL_TRACK, SECTIONAL_TRACK_WIDTH_MM, verticalSectionalTrack } from "./opening-dimensions";


function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function sectionalBody(el: BimElement, ctx: KindSolidContext): readonly ClassSolidPart[] | null {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== "arch.sectional_door") return null;
  const host = ctx.elements[el.hostId];
  if (host?.kind !== "wall") return null;
  const h = holeOf(el, ctx, "lining");
  if (!h) return null;
  const wallHalf = h.wallMm / 2;
  const vertical = verticalSectionalTrack(el, ctx.elements);
  const sectionCount = Math.max(1, Math.min(32, Math.round(positive(elementTypeValue(ctx.elements, el, "architecture.sectional_section_count"), Math.ceil(el.height / 450)))));
  const panels: ClassSolidPart[] = [];
  frame(h, h.lo, panels);
  const panelHeight = el.height / sectionCount;
  const headroom = positive(elementTypeValue(ctx.elements, el, "architecture.keep_out_headroom_mm"), 450);
  // The roller follows a quarter circle after the straight lift. A required
  // clearance is independent of that path. Retain the old estimate when
  // earlier doors have no explicit high-lift track dimensions.
  const lift = positive(elementTypeValue(ctx.elements, el, "architecture.sectional_high_lift_mm"), 0);
  const radius = positive(elementTypeValue(ctx.elements, el, "architecture.sectional_track_radius_mm"), 0);
  const specified = elementTypeValue(ctx.elements, el, "architecture.sectional_lift_type") === "high_lift" && lift > 0 && radius > 0;
  const trackTop = h.hi + (specified ? lift + radius + SECTIONAL_TRACK.rollerInsetMm : Math.max(0, headroom - 270));
  const trackBase = trackTop - SECTIONAL_TRACK.depthMm;
  // Walk turns each section along the horizontal track. Report the rise of
  // the bottom hinge from its half-gap above the sill to the track centre.
  const rise = vertical ? el.height : (trackBase + trackTop) / 2 - (h.lo + SECTIONAL_TRACK.panelGapMm / 2);
  const openMotion = { shiftMm: { x: 0, y: 0, z: rise } };
  const inside = el.values?.["host.side"] === -1 ? -1 : 1;
  const near = vertical ? inside * (wallHalf + vertical.near) : -wallHalf;
  const far = vertical ? inside * (wallHalf + vertical.far) : wallHalf;
  for (let index = 0; index < sectionCount; index += 1) {
    const low = h.lo + index * panelHeight + SECTIONAL_TRACK.panelGapMm / 2;
    const high = h.lo + (index + 1) * panelHeight - SECTIONAL_TRACK.panelGapMm / 2;
    if (high > low) panels.push({ ...box(h, h.a, h.b, Math.min(near, far), Math.max(near, far), low, high, "closure"), openMotion });
  }
  // Same side as the fixed keep-out zones. Keep prism outlines counterclockwise on either face.
  const width = vertical?.width ?? SECTIONAL_TRACK_WIDTH_MM;
  for (const at of [h.a - width, h.b]) {
    const track = (depth: number, bottom: number, top: number, from = 0) => {
      const near = inside * (wallHalf + from);
      const far = inside * (wallHalf + from + depth);
      return box(h, at, at + width, Math.min(near, far), Math.max(near, far), bottom, top);
    };
    if (vertical) panels.push(track(vertical.depth, h.lo, h.hi + SECTIONAL_TRACK.verticalRiseMm(el.height)));
    // The rollers run through the middle of the channel, so the whole channel moves out with them.
    else panels.push(track(SECTIONAL_TRACK.depthMm, h.lo, trackBase, positive(elementTypeValue(ctx.elements, el, "architecture.sectional_track_standoff_mm"), SECTIONAL_TRACK.rollerInsetMm) - SECTIONAL_TRACK.rollerInsetMm), track(sectionalBackroomMm(el, ctx.elements), trackBase, trackTop));
  }
  return panels;
}

export const SECTIONAL_DOOR_BODY: ClassSolidsRow = {
  classId: "arch.sectional_door",
  label: "Sectional door panels and track envelope",
  solids: sectionalBody,
};
