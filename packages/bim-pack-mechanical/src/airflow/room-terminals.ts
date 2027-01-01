// SPDX-License-Identifier: Apache-2.0
import {
  spaceMeasure, spacesOnLevel, clipPolygonToConvex, elementsOfKind, isLiveElement, isPlaced, pointInPolygon,
  pointOutlineDistance, signedPolygonArea, spaceOutlines, type ModelState,
} from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import type { MechanicalPackRead } from "../agent-tools";
import { resolveAirTerminalFlow } from "../air-terminal-flow";
import { carriesAir } from "../kinds";
import { deriveRoomHVAC, type RoomHVACResult } from "./room-hvac";
import { extractRoomShell, roomLocalMToModelMm } from "./room-shell";
import { matchRoomTerminalFace, tangentAxes } from "./terminal-face";

export type { RoomHVACResult } from "./room-hvac";

export interface RoomTerminalFace {
  readonly id: string;
  readonly connectorId: string;
  readonly typeId: string;
  readonly surfaceId: string;
  readonly kind: "supply" | "return" | "exhaust";
  readonly patch: "xMin" | "xMax" | "yMin" | "yMax" | "zMin" | "zMax";
  readonly flowM3s: number;
  readonly flowSource: string;
  /** Nominal contact in metres from the minimum corner of the room, in ascending model axes excluding the patch normal. */
  readonly fromM: readonly [number, number];
  readonly toM: readonly [number, number];
}
export interface RoomTerminalsResult {
  readonly refused?: string;
  readonly mapping?: {
    readonly spaceId: string;
    readonly revision: number;
    readonly faces: readonly RoomTerminalFace[];
    readonly issues: readonly string[];
    readonly supplyM3s: number;
    readonly outletM3s: number;
  };
}

/** Surface contact establishes location and ownership. Resolve effective openings and supply temperature separately. */
export function roomTerminals(model: ModelState, spaceId: string): RoomTerminalsResult {
  const target = extractRoomShell(model, spaceId);
  const { shell } = target;
  if (!target.usable || !shell?.levelId || !shell.watertight) {
    return { refused: "Check the room shell and level. " + target.issues.slice(0, 3).map(i => i.message).join(" ") };
  }
  const { elements } = model;
  const space = elements[spaceId], level = elements[shell.levelId];
  if (space?.kind !== "space" || level?.kind !== "level") return { refused: "Select a space on a model level." };
  const outlines = spaceOutlines(elements, space);
  // Both drawn and wall-bounded rooms may own the plate. Shortlist by indexed extents once.
  const targetBox = spaceMeasure(elements, space.id)?.box;
  if (!targetBox) return { refused: "Check the selected room outline." };
  const nearby = spacesOnLevel(elements, shell.levelId).filter(other => {
    if (other.id === spaceId || other.phaseDemolished || !isLiveElement(other)) return false;
    const box = spaceMeasure(elements, other.id)?.box;
    return box && box.minX <= targetBox.maxX && box.maxX >= targetBox.minX &&
      box.minY <= targetBox.maxY && box.maxY >= targetBox.minY;
  }).flatMap(other => spaceOutlines(elements, other));
  const points = shell.surfaces.flatMap(s => s.verticesM);
  const min = (axis: 0 | 1 | 2) => Math.min(...points.map(p => p[axis]));
  const faces: RoomTerminalFace[] = [];
  const issues: string[] = [];
  let supplyM3s = 0, outletM3s = 0;
  for (const part of elementsOfKind(elements, "part", "terminal")) {
    if (!isLiveElement(part) || part.phaseDemolished) continue;
    if (faces.length + issues.length > 24) return { refused: "Review at most 24 air terminals in one room." };
    if (part.kind === "terminal") {
      if (carriesAir(part) && (!part.partition?.level || [level.name, level.id].includes(part.partition.level)) &&
          outlines.some(r => pointInPolygon(part.position, r) || pointOutlineDistance(part.position,r) <= 1)) {
        issues.push(part.id + " has no physical face. Verify its level and use a placed terminal.");
      }
      continue;
    }
    if (part.levelId !== shell.levelId || !isPlaced(part)) continue;
    const type = elements[part.typeId];
    if (type?.kind === "part_type" && isLiveElement(type) && type.definition.category !== "air_terminal") continue;
    const match = matchRoomTerminalFace(elements, part.id, [target]);
    if (match.status !== "matched") {
      if ((match.status === "blocked" && match.issue.surfaceIds.length) || outlines.some(r => pointInPolygon(part.position, r) || pointOutlineDistance(part.position,r) <= 1)) {
        issues.push(part.id + " " + (match.status === "blocked" ? match.issue.message : "Check the terminal position against the mounting surface."));
      }
      continue;
    }
    const { verticesM, surfaceId, connectorId, normal } = match.face;
    const [u,v] = tangentAxes(normal);
    const patch: RoomTerminalFace["patch"] = u === 1 ? normal[0] > 0 ? "xMin" : "xMax" :
      v === 2 ? normal[1] > 0 ? "yMin" : "yMax" : normal[2] > 0 ? "zMin" : "zMax";
    const x0 = min(u), y0 = min(v);
    const x = verticesM.map(p => p[u] - x0), y = verticesM.map(p => p[v] - y0);
    const fromM: [number, number] = [Math.min(...x), Math.min(...y)];
    const toM: [number, number] = [Math.max(...x), Math.max(...y)];
    if (verticesM.some(p => Math.min(Math.abs(p[u] - x0 - fromM[0]), Math.abs(p[u] - x0 - toM[0])) > 1e-8 ||
        Math.min(Math.abs(p[v] - y0 - fromM[1]), Math.abs(p[v] - y0 - toM[1])) > 1e-8)) {
      issues.push(part.id + " is rotated. Align the plate edges to the model axes.");
      continue;
    }
    const corners = verticesM.map(p => {
      const [a,b] = roomLocalMToModelMm(shell.originM, p);
      return { x:a, y:b };
    });
    // An upright plate has zero plan area. Test its whole span just inside
    // the served room. A room behind a shared wall cannot own that face.
    if (v === 2) {
      const axis = u === 1 ? 0 : 1;
      const outer = patch.endsWith("Min") ? min(axis) : Math.max(...points.map(p => p[axis]));
      if (verticesM.some(p => Math.abs(p[axis] - outer) > 0.001000001)) {
        issues.push(part.id + " is on an inset wall. Review the room patch before running.");
        continue;
      }
      const lo = Math.min(...corners.map(c => u === 1 ? c.y : c.x));
      const hi = Math.max(...corners.map(c => u === 1 ? c.y : c.x));
      const site = (t: number, step: number) => u === 1 ?
        {x:part.position.x+step*normal[0],y:t} : {x:t,y:part.position.y+step*normal[1]};
      corners.splice(0,4,site(lo,1.01),site(hi,1.01),site(hi,2),site(lo,2));
    }
    if (signedPolygonArea(corners) < 0) corners.reverse();
    if (nearby.some(r => Math.abs(signedPolygonArea(clipPolygonToConvex(r,corners))) > 1)) {
      issues.push(part.id + " touches more than one room. Check the plate and space boundaries.");
      continue;
    }
    const other = faces.find(f => f.patch === patch && f.fromM[0] < toM[0]-1e-8 && f.toM[0] > fromM[0]+1e-8 &&
      f.fromM[1] < toM[1]-1e-8 && f.toM[1] > fromM[1]+1e-8);
    if (other) issues.push(part.id + " overlaps " + other.id + ". Separate the plates.");
    const resolved = resolveAirTerminalFlow(elements, part.id);
    const neck = resolved.connectors[0];
    const role = neck?.role;
    const kind = role === "supply_air" ? "supply" : role === "return_air" ? "return" : role === "exhaust_air" ? "exhaust" : null;
    if (!resolved.usable || !kind || !neck?.flowM3s || !neck.flowSource || neck.connectorId !== connectorId || resolved.connectors.length !== 1) {
      issues.push(part.id + " Check the service and positive airflow on its neck. " + (resolved.issues[0]?.message ?? ""));
      continue;
    }
    const flowM3s = to(neck.flowM3s, "m3/s");
    if (kind === "supply") supplyM3s += flowM3s;
    else outletM3s += flowM3s;
    faces.push({ id: part.id, typeId: part.typeId, connectorId, surfaceId, kind, patch, fromM, toM,
      flowM3s, flowSource: neck.flowSource });
  }
  if (faces.length + issues.length > 24) return { refused: "Review at most 24 air terminals in one room." };
  if (!supplyM3s || !outletM3s || Math.abs(supplyM3s - outletM3s) > 1e-10) {
    issues.push("Balance supply against return and exhaust before requesting a coupled run.");
  }
  faces.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { mapping: { spaceId, revision: model.revision, faces, issues: issues.sort(), supplyM3s, outletM3s } };
}

/** Project-only CFD inputs. A partial model cannot establish ownership or service. */
export function roomHVAC(model: ModelState, spaceId: string): RoomHVACResult {
  return deriveRoomHVAC(model, roomTerminals(model, spaceId));
}

export const roomTerminalsRead: MechanicalPackRead = {
  id: "mechanical.room-terminals", label: "Review BIM air terminals for room CFD",
  run(model, input, scope) {
    if (!scope?.complete) return { refused: "Use reads.all on the complete model." };
    if (!input || typeof input !== "object" || !("spaceId" in input) || typeof input.spaceId !== "string") {
      return { refused: "Supply the space ID." };
    }
    const result = roomTerminals(model, input.spaceId);
    return { ...result, hvac: deriveRoomHVAC(model, result) };
  },
};
