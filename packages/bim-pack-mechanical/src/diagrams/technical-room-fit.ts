// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  fineLengthText, paperTextWidth, technicalRoomFitSchedule, unitSystemOf,
  type TechnicalRoomFitSpec, type Vec2, type ViewGraphicsContext, type ViewGraphicsRow,
} from "@permitzip/bim-kernel";

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    readonly technicalRoomFit?: { readonly spec: TechnicalRoomFitSpec; readonly option: number };
  }
}

const key = z.string().trim().min(1);
const hintsSchema = z.strictObject({
  option: z.number().int().min(0).max(1),
  spec: z.strictObject({
    equipmentId: key, drawingBasisIds: z.array(key).min(1).max(16),
    inletIds: z.array(key).min(1).max(32), clearanceIds: z.array(key).max(64),
    variants: z.array(z.strictObject({
      name: key, regionId: key, removal: z.strictObject({
        doorId: key, hinge: z.enum(["start", "end"]), swingsTo: z.enum(["left", "right"]),
        path: z.array(z.strictObject({ x: z.number(), y: z.number() })).min(2).max(64),
      }).optional(),
    })).length(2),
  }),
});

/** Print from the live comparison on every redraw. No cached verdict survives a change of basis. */
function draw(ctx: ViewGraphicsContext, raw: unknown): void {
  if (raw === undefined || ctx.view.viewType !== "floor_plan") return;
  const { model, window, prims, toPaper } = ctx;
  const text = (row: number, label: string) => {
    const size = 2.3, bold = row === 0;
    const width = window.max.x - window.min.x - 4;
    const y = window.max.y - 19 + row * 5;
    if (y < window.min.y + size || width <= 0) return;
    const value = paperTextWidth(label, size, bold) <= width ? label : row === 0 ? "Way out NOT CHECKED" : "See fit report";
    if (paperTextWidth(value, size, bold) <= width) prims.push({
      kind: "text", text: value, at: { x: window.min.x + 2, y }, size, bold, anchor: "start", mask: true,
    });
  };
  const hints = hintsSchema.safeParse(raw);
  if (!hints.success) return text(0, "Way out NOT CHECKED");
  const { spec, option } = hints.data;
  let fit: ReturnType<typeof technicalRoomFitSchedule>;
  try {
    fit = technicalRoomFitSchedule(model, spec);
  } catch {
    return text(0, "Way out NOT CHECKED");
  }
  const variant = fit.variants[option], path = spec.variants[option]?.removal?.path;
  const removal = variant?.removal;
  if (!variant || !path || !removal) return text(0, "Way out NOT CHECKED");

  const line = (points: readonly Vec2[], closed: boolean) => {
    points.forEach((p, i) => {
      const q = points[i + 1] ?? (closed ? points[0] : undefined);
      if (q) prims.push({ kind: "line", a: toPaper(p), b: toPaper(q), pen: closed ? "medium" : "wide", dash: [2, 1] });
    });
  };
  if (variant.outline) line(variant.outline, true);
  line(path, false);
  line(removal.swing, true);
  const firstId = removal.blockedBy === "not_checked" ? undefined : removal.blockedBy[0];
  const first = firstId ? model.elements[firstId] : undefined;
  const type = first?.kind === "part" ? model.elements[first.typeId] : undefined;
  const blocker = first?.kind === "part" && type?.kind === "part_type" ? `: ${type.definition.familyName.toLowerCase()} ${first.mark || first.id}` : "";
  const status = removal.status === "not_checked" ? "NOT CHECKED" : removal.status.toUpperCase();
  const summary = `Way out ${status}`;
  text(0, paperTextWidth(summary + blocker, 2.3, true) <= window.max.x - window.min.x - 4 ? summary + blocker : summary);
  const length = (mm: number | null) => mm === null ? "unknown" : fineLengthText(mm, unitSystemOf(model));
  text(1, `Door ${length(removal.doorWidthMm)}  /  equipment ${length(removal.equipmentWidthMm)}`);
  const fitWord = (s?: string) => s === "inside_plan" ? "inside" : s === "crosses_plan" ? "exceeds" : "unknown";
  text(2, `Footprint ${fitWord(variant.footprint.status)}  /  service ${fitWord(variant.clearances.find(c => c.id === "service")?.status)}`);
  text(3, removal.swingSweeps.parts === "not_checked" ? "Leaf sweep not checked"
    : `Leaf sweep: ${removal.swingSweeps.parts.length} parts, ${removal.swingSweeps.clearances.length} clearances`);
}

export const ROOM_FIT_GRAPHICS: ViewGraphicsRow = {
  id: "mechanical.technical_room_fit", label: "Technical room fit and removal", hintsKey: "technicalRoomFit",
  order: 43, hintsSchema, draw,
};
