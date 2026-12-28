// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { PanelCheck, PanelMethod } from "./panel-construction";

/**
 * How a braced wall panel is joined to the floor or roof above and below
 * (IRC 2021 R602.10.8) and what stands under it (R602.10.9). All of it is as
 * the engineer states it: the walls don't show the joists' blocking or the
 * plate nailing. An item not stated is "missing", never taken as met. The
 * reinforcement of a stem wall is by a figure that isn't in here, so whether
 * it follows the figure is the engineer's word. Pure: inches.
 */
const inches = (max: number) => z.number().finite().positive().max(max);

const floor = z.strictObject({
  to: z.literal("floor"),
  /** The joists' run against the panel's. */
  joists: z.enum(["perpendicular", "parallel"]),
  /** What backs the panel: a rim or band joist, a joist along it directly in line, or blocking between joists. */
  member: z.enum(["rim_or_band", "joist_in_line", "blocking", "none"]),
  /** Blocking: along the panel's whole length, and full depth at a spacing. */
  blocking: z.strictObject({ wholeLength: z.boolean(), fullDepth: z.boolean(), spacingIn: inches(96).optional() }).optional(),
  /** The plate is fastened by Table R602.3(1). */
  platesByTable: z.boolean(),
});
const foundation = z.strictObject({ to: z.literal("foundation"), /** Anchored by R403.1.6, and R602.11.1 in SDC D0 to D2. */ anchoredByCode: z.boolean() });
const roof = z.strictObject({
  to: z.literal("roof"),
  rafters: z.enum(["perpendicular", "parallel"]),
  /** Top of the panel to the top of the rafters or trusses, at the wall. */
  heightIn: inches(120),
  /** A rafter or truss runs along the panel directly over it. */
  memberInLine: z.boolean().optional(),
  blocking: z.enum(["none", "between_rafters", "soffit_panels", "vertical_panels", "truss_maker_design", "designed"]),
  platesByTable: z.boolean(),
});
const support = z.discriminatedUnion("on", [
  z.strictObject({ on: z.literal("foundation") }), z.strictObject({ on: z.literal("floor") }),
  z.strictObject({ on: z.literal("cantilever"), cantileverIn: inches(48), joistDepthIn: inches(24), /** Sized by Table R502.3.3(1). */ byTable: z.boolean() }),
  z.strictObject({ on: z.literal("posts_or_piers"), /** Its design for the panel's lateral load. */ designed: z.string().trim().min(3).max(160).optional() }),
  z.strictObject({ on: z.enum(["masonry_stem", "concrete_stem"]), lengthIn: inches(1200), heightIn: inches(120), thicknessIn: inches(24), /** Reinforced as Figure R602.10.9 shows, or by R403.1 where it is longer. */ reinforced: z.boolean() }),
]);
export const panelConnectionSchema = z.strictObject({
  bottom: z.discriminatedUnion("to", [floor, foundation]).optional(),
  top: z.discriminatedUnion("to", [floor, roof]).optional(),
  support: support.optional(),
  /** 16d nails on each side of a top plate lap (R602.10.8.1, SDC D0 to D2). */
  lapNails16d: z.number().int().min(0).max(60).optional(),
  source: z.string({ error: "names its source" }).trim().min(3).max(160),
});
export type PanelConnection = z.infer<typeof panelConnectionSchema>;

/** R602.10.8.2's heights. */
export const ROOF_NO_BLOCKING_IN = 9.25;
export const ROOF_PLAIN_BLOCKING_IN = 15.25;
export const STEM_LENGTH_IN = 48;
const LAP_NAILS = 8;
const FLOOR_BLOCKING_IN = 16;
const DESIGNED_ROOF = new Set(["soffit_panels", "vertical_panels", "truss_maker_design", "designed"]);
const words = (s: string) => s.replace(/_/g, " ");
const n = (v: number) => String(Math.round(v * 1000) / 1000);

export function panelConnections(i: { readonly method: PanelMethod; readonly stated: PanelConnection | undefined; readonly sdc: string }): readonly PanelCheck[] {
  const { stated: c, sdc, method } = i;
  if (!c) return [];
  const strict = sdc.startsWith("D");
  const out: PanelCheck[] = [];
  const add = (key: string, what: string, need: string, have: string | null, ok: boolean | null, clause: string) =>
    void out.push({ group: "detailing", key, what, need, have, from: have === null ? null : "stated", status: ok === null || have === null ? "missing" : ok ? "met" : "not_met", clause });
  const toFloor = (end: "bottom" | "top", f: z.infer<typeof floor>) => {
    const b = f.blocking;
    const across = f.joists === "perpendicular";
    const ok = across
      ? f.member === "rim_or_band" || (f.member === "blocking" && (b ? b.wholeLength : null))
      : f.member === "rim_or_band" || f.member === "joist_in_line" || (f.member === "blocking" && (b ? (b.spacingIn === undefined ? null : b.fullDepth && b.spacingIn <= FLOOR_BLOCKING_IN + 0.01) : null));
    add(`${end}-floor`, `${end === "bottom" ? "floor under" : "floor over"} the panel`, across ? "a rim or band joist, or blocking along the whole panel" : "a rim, end or parallel joist in line, or full-depth blocking at 16 in",
      `${words(f.member)}${b ? `${b.wholeLength ? ", whole length" : ""}${b.fullDepth ? ", full depth" : ""}${b.spacingIn ? ` at ${n(b.spacingIn)} in` : ""}` : ""}, joists ${f.joists}`, ok, `R602.10.8 item ${across ? 1 : 2}`);
    add(`${end}-plate`, `${end} plate fastening`, "by Table R602.3(1)", f.platesByTable ? "by the table" : "not by the table", f.platesByTable, "R602.10.8");
  };
  if (!c.bottom) add("bottom", "connection below", "stated", null, null, "R602.10.8");
  else if (c.bottom.to === "floor") toFloor("bottom", c.bottom);
  else add("bottom-anchors", "anchorage to the foundation", strict ? "by R403.1.6 and R602.11.1" : "by R403.1.6", c.bottom.anchoredByCode ? "as asked" : "not as asked", c.bottom.anchoredByCode, strict ? "R602.10.8.1" : "R602.10.8 item 3");
  if (!c.top) add("top", "connection above", "stated", null, null, "R602.10.8");
  else if (c.top.to === "floor") toFloor("top", c.top);
  else {
    const t = c.top;
    const tall = t.heightIn > ROOF_PLAIN_BLOCKING_IN + 0.001;
    const none = !strict && t.heightIn <= ROOF_NO_BLOCKING_IN + 0.001;
    const inLine = t.rafters === "parallel" && t.memberInLine === true;
    const need = none ? "no blocking asked" : tall ? "soffit or vertical blocking panels, the truss maker's blocking, or a design" : "blocking between rafters or trusses";
    add("top-roof", "roof over the panel", inLine ? "a rafter or truss in line, in place of blocking" : need, `${n(t.heightIn)} in to the top of the rafters, ${inLine ? "a member in line" : `blocking: ${words(t.blocking)}`}`,
      inLine || none || (tall ? DESIGNED_ROOF.has(t.blocking) : t.blocking !== "none"), "R602.10.8.2");
    add("top-plate-fastening", "top plate fastening", "by Table R602.3(1)", t.platesByTable ? "by the table" : "not by the table", t.platesByTable, "R602.10.8");
  }
  if (strict) add("plate-lap", "top plate laps", `${LAP_NAILS}-16d each side`, c.lapNails16d === undefined ? null : `${c.lapNails16d}-16d`, c.lapNails16d === undefined ? null : c.lapNails16d >= LAP_NAILS, "R602.10.8.1");

  const s = c.support;
  if (!s) add("support", "support under the panel", "stated", null, null, "R602.10.9");
  else if (s.on === "cantilever") add("support", "cantilevered joists under the panel", "no farther out than the joists are deep, or by Table R502.3.3(1)", `${n(s.cantileverIn)} in out, joists ${n(s.joistDepthIn)} in${s.byTable ? ", by the table" : ""}`, s.byTable || s.cantileverIn <= s.joistDepthIn + 0.01, "R602.10.9 item 1, R502.3.3");
  else if (s.on === "posts_or_piers") add("support", "raised floor on posts or piers", "designed for the panel's load", s.designed ?? "no design named", s.designed !== undefined, "R602.10.9 item 2");
  else if (s.on === "masonry_stem" || s.on === "concrete_stem") {
    const masonry = s.on === "masonry_stem";
    const short = s.lengthIn <= STEM_LENGTH_IN + 0.01;
    // A concrete stem's figure is for one that is short, over 12 in tall and under 6 in thick.
    const byFigure = masonry ? short : short && s.heightIn > 12 && s.thicknessIn < 6;
    if (masonry && (method === "ABW" || method === "PFH")) add("support-method", `method ${method} on a masonry stem wall`, "not allowed", "stated", false, "R602.10.9 item 3");
    add("support", `${words(s.on)} wall under the panel`, byFigure ? "reinforced as Figure R602.10.9 shows" : "reinforced by R403.1", `${n(s.lengthIn)} x ${n(s.heightIn)} x ${n(s.thicknessIn)} in, ${s.reinforced ? "reinforced as asked" : "not reinforced as asked"}`, s.reinforced, `R602.10.9 item ${masonry ? 3 : 4}`);
  } else add("support", "support under the panel", "a foundation or floor", s.on, true, "R602.10.9");
  return out;
}
