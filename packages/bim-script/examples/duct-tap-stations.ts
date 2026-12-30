// SPDX-License-Identifier: Apache-2.0
/**
 * Compare positions for one straight side branch. The starting example on
 * Showcase M-203 points north at an occupied station on the exhaust riser.
 * Stations are distances from the selected segment's start, not elevations.
 * On a level trunk, left and right look from start to end. On a riser choose
 * a compass direction in model coordinates (+Y north, +X east).
 *
 * Try the requested station and four steps either way. Every trial is undone.
 * To preview one branch, set stationMm to the chosen distance and select
 * "Preview this station". A changed model never silently picks a substitute.
 */
import { defineScript, routes, scriptRefusalOf, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type"] },
  parameters: {
    trunk: { type: "text", label: "Duct segment ID", default: "m203-ea-riser-s1", maxLength: 150 },
    stationMm: { type: "number", label: "Distance from start (mm)", default: 2438, min: 0 },
    stepMm: { type: "number", label: "Search step (mm)", default: 200, min: 1 },
    face: { type: "choice", label: "Side of trunk", default: "north", choices: [
      { value: "left", label: "Left" }, { value: "right", label: "Right" },
      { value: "north", label: "North" }, { value: "south", label: "South" },
      { value: "east", label: "East" }, { value: "west", label: "West" },
    ] },
    widthMm: { type: "number", label: "Branch width (mm)", default: 100, min: 1 },
    heightMm: { type: "number", label: "Branch height (mm)", default: 100, min: 1 },
    lengthMm: { type: "number", label: "Branch length from trunk axis (mm)", default: 1200, min: 1 },
    action: { type: "choice", label: "Action", default: "compare", choices: [
      { value: "compare", label: "Compare positions only" }, { value: "preview", label: "Preview this station" },
    ] },
  },
  run(ctx, v) {
    const trunk = ctx.model.find(v.trunk.trim());
    if (!trunk) {
      if (v.action === "preview") throw new Error("The selected duct is missing. Choose a duct segment in this model.");
      ctx.report("Duct tap stations", {
        trunk: v.trunk, options: [], refused: [],
        next: "Select a rigid duct segment in this model. For the example, open Showcase M-203.",
      });
      return;
    }
    if (trunk.kind !== "run_segment" || trunk.domain !== "duct" || trunk.flex) throw new Error("Select one rigid duct segment.");
    const point = (p: unknown): p is { x: number; y: number; z: number } =>
      typeof p === "object" && p !== null && "x" in p && typeof p.x === "number" &&
      "y" in p && typeof p.y === "number" && "z" in p && typeof p.z === "number";
    const { start, end } = trunk;
    if (!point(start) || !point(end) || typeof trunk.systemId !== "string" || typeof trunk.levelId !== "string") {
      throw new Error("Read the duct's endpoints, system and level.");
    }
    const system = ctx.model.get(trunk.systemId);
    const level = ctx.model.get(trunk.levelId);
    if (system.kind !== "mep_system" || level.kind !== "level" || typeof system.systemKind !== "string") {
      throw new Error("Read the duct's system and level.");
    }
    const systemKind = system.systemKind;
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const length = Math.hypot(dx, dy, dz);
    const plumb = dx === 0 && dy === 0;
    if (!length || (!plumb && dz !== 0)) throw new Error("Choose a level duct or a vertical riser.");
    const direction: Record<string, [number, number]> = plumb
      ? { north: [0, 1], east: [1, 0], south: [0, -1], west: [-1, 0] }
      : { left: [-dy / length, dx / length], right: [dy / length, -dx / length] };
    const side = direction[v.face];
    if (!side) throw new Error(plumb ? "Choose north, south, east or west on a riser." : "Choose left or right looking along the duct.");
    const mm = units.mm;
    const attempt = (s: number) => {
      const x = start.x + dx * s / length, y = start.y + dy * s / length;
      return routes.branch(ctx, {
        trunk: trunk.id, level: level.id, domain: "duct", system: { id: system.id, kind: systemKind },
        size: routes.rect(mm(v.widthMm), mm(v.heightMm)), height: mm(start.z + dz * s / length),
        points: [{ x: mm(x), y: mm(y) }, { x: mm(x + side[0] * v.lengthMm), y: mm(y + side[1] * v.lengthMm) }],
      });
    };
    if (v.action === "preview") {
      if (v.stationMm > length) throw new Error("Choose a station on the segment.");
      const branch = attempt(v.stationMm);
      ctx.note({ publicNote: "Place the selected side branch on the duct. Check its open end and clearances." });
      ctx.report("Selected takeoff", { stationMm: v.stationMm, branch: branch.segment(1) });
      return;
    }
    const options = [], refused = [];
    for (const step of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
      const stationMm = v.stationMm + step * v.stepMm;
      if (stationMm < 0 || stationMm > length) {
        refused.push({ stationMm, reason: "Outside the selected segment." });
        continue;
      }
      ctx.history.begin();
      try {
        attempt(stationMm);
        options.push({ stationMm, moveMm: step * v.stepMm });
      } catch (err) {
        const refusal = scriptRefusalOf(err);
        if (!refusal) throw err;
        refused.push({ stationMm, code: refusal.kernel_code, reason: String(err) });
      } finally {
        ctx.history.undo();
      }
    }
    ctx.report("Duct tap stations", {
      trunk: trunk.id, face: v.face, options, refused,
      next: options.length ? "Set stationMm to a listed distance and preview that station. Check clashes, supports and the open end."
        : "No sampled position routed. Adjust the search step, side or branch size.",
    });
  },
});
