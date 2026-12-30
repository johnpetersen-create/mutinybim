import { lengthText, unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import { castInHost, pastHost, seatOf } from "../../cast-in";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

const MM_PER_IN = 25.4;

function check(ctx: RuleContext, el: BimElement): void {
  const hostId = castInHost(el);
  if (el.kind !== "part" || el.planned !== undefined || hostId === undefined) return;
  const body = ctx.body(el.id);
  if (!body) return;
  const name = ctx.name(el.id);
  const centre = { x: (body.box.min.x + body.box.max.x) / 2, y: (body.box.min.y + body.box.max.y) / 2, z: body.box.min.z };
  const emit = (at: { x: number; y: number; z: number }, elementIds: string[], message: string, hint: string) => ctx.emit({
    rule: "cast-in-host", severity: "error", elementIds,
    at: { level: ctx.levelNameOf(el), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(at.z) },
    message: clip(message), fix: { tool: "bim_run_script", hint: clip(hint, 120) },
  });
  if (!ctx.model.elements[hostId]) {
    emit(centre, [el.id], `${name} says it is cast into ${hostId}, which is gone`, "name the element it is cast into now, or null (equipment.castIn)");
    return;
  }
  const host = ctx.body(hostId);
  const hostName = ctx.name(hostId);
  if (!host) {
    emit(centre, [el.id, hostId], `${name} is cast into ${hostName}, which has no solid to hold it`, "name the element it is cast into (equipment.castIn)");
    return;
  }
  const tolerance = ctx.config.tolerance_in * MM_PER_IN;
  // A sleeve has to come out at both faces, so for one it is the other way round.
  const seat = seatOf(body.pieces(), host.pieces(), tolerance);
  if (seat) {
    if (!("fault" in seat)) return;
    const [message, hint] = seat.fault === "out" ? [`Sleeve ${name} is cast into ${hostName}, but none of it stands in its solid`, "move it into its host. In an opening cut for it nothing is cast round it: take castIn off"]
      : seat.fault === "partly" ? [`Sleeve ${name} is cast into ${hostName}, but part of it is past the edge of it`, "move it so its host goes all the way round it"]
      : [`Sleeve ${name} stops ${lengthText(seat.mm, unitSystemOf(ctx.model), { round: "up" })} short of the face of ${hostName}, the element it is cast into`, "lengthen or move the sleeve so it comes out at both faces"];
    emit(seat.at, [el.id, hostId], message, hint);
    return;
  }
  const past = pastHost(body.pieces(), host.pieces(), tolerance);
  if (!past) return;
  const units = unitSystemOf(ctx.model);
  emit(past.at, [el.id, hostId],
    past.whollyOut ? `${name} is cast into ${hostName}, but none of it stands in it` : `${name} stands ${lengthText(past.mm, units, { round: "up" })} out of ${hostName}, the element it is cast into`,
    past.whollyOut ? "move it into its host, or name the element it is cast into (equipment.castIn)" : "shorten or move it to stay in its host, or model the concrete it runs into");
}

/** A part cast into another element (a reinforcing cage in its pier) has to stand in it, and a sleeve has to go right through it. The clash rules leave that one pair to this. */
export const castInHostRule: RuleDef = {
  id: "cast-in-host",
  version: 2,
  pack: "coordination",
  hardClash: true,
  severity: "error",
  title: "A part cast into another element stands out of it by more than the tolerance (reinforcing in its pier), or a sleeve cast in doesn't go right through",
  scope: "element",
  kinds: ["part"],
  dependencyIds: (_, el) => {
    const id = castInHost(el);
    return id === undefined ? [] : [id];
  },
  // Asked with the cast-in part as the obstacle, since this rule runs on parts.
  settles: (_, part, host) => castInHost(part) === host.id,
  run: check,
};
