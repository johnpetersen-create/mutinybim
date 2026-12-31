// SPDX-License-Identifier: Apache-2.0
import { refuse, type AuthoredWrite } from "../command-core";
import { type TrackedReader, requireLivePartType } from "../model";
import type { BimElement, ElementId } from "../types";
import { add3, round3 } from "./geometry";
import { RunPropagator } from "./propagate";
import type { RunPoint, RunSegment } from "./types";

/**
 * A trim can carry one free inline part and the rigid pieces between it and
 * a named cap. A level part on a pitched run can have a short, steeper spool
 * after it. Translate the whole end by the host's displacement, without
 * regrading that spool or breaking a connection. Follow only reciprocal links.
 */
export function carryCappedEnd(
  reader: TrackedReader, working: Record<string, BimElement>, touched: Set<ElementId>,
  seg: RunSegment, end: "start" | "end", capId: string, delta: RunPoint,
): AuthoredWrite[] {
  const first = seg.links[end];
  const part = first && reader.get(first.elementId);
  if (!first || part?.kind !== "part" || part.host || part.planeId || part.planned || !part.links) {
    refuse("unsupported_geometry", "Carrying a cap needs a free inline part directly on the selected end", [seg.id]);
  }
  const type = requireLivePartType(reader.get(part.typeId), `carrying the capped end`);
  const back = part.links[first.port];
  const exits = Object.entries(part.links).filter(([port]) => port !== first.port);
  if (type.definition.connectors.length !== 2 ||
      back?.elementId !== seg.id || back.port !== end || exits.length !== 1 || !exits[0]) {
    refuse("unsupported_geometry", "The inline part must have exactly two connected ports", [seg.id, part.id]);
  }
  const [exit, link] = exits[0];
  let next = link;
  let previous = { elementId: part.id, port: exit };
  const ids = new Set<ElementId>();
  // Bound the read set even for damaged topology. Never pull a branch,
  // another inline part, or an unselected fitting through the cut.
  for (;;) {
    if (!next || ids.size >= 64 || ids.has(next.elementId) || next.elementId === seg.id) {
      refuse("unsupported_geometry", "Expected a connected end with at most 63 straight pieces and the named cap", [seg.id]);
    }
    const el = reader.get(next.elementId);
    if ((el.kind !== "run_segment" && el.kind !== "run_fitting") || el.systemId !== seg.systemId || el.domain !== seg.domain) {
      refuse("unsupported_geometry", "Only straight pieces on the same system can lead to the cap", [seg.id, el.id]);
    }
    ids.add(el.id);
    if (el.kind === "run_fitting") {
      const p = el.ports[0];
      if (el.id !== capId || el.fittingType !== "cap" || el.host || el.ports.length !== 1 ||
          p?.id !== next.port || p.link?.elementId !== previous.elementId || p.link.port !== previous.port) {
        refuse("unsupported_geometry", "The connected end does not terminate at the named cap", [seg.id, el.id]);
      }
      break;
    }
    const side = next.port;
    if (el.flex || el.branches.length || (side !== "start" && side !== "end") ||
        el.links[side]?.elementId !== previous.elementId || el.links[side]?.port !== previous.port) {
      refuse("unsupported_geometry", "The pieces leading to the cap must be rigid and have no takeoffs", [seg.id, el.id]);
    }
    const far = side === "start" ? "end" : "start";
    const out = el.links[far];
    if (!out) refuse("unsupported_geometry", "The connected end is open before the named cap", [el.id]);
    next = out;
    previous = { elementId: el.id, port: far };
  }
  const runs = new RunPropagator(reader, working, touched, ids);
  for (const id of ids) runs.moveWhole(id, delta);
  const { x, y, z: offsetMm } = round3(add3({ ...part.position, z: part.offsetMm }, delta));
  const position = { x, y };
  working[part.id] = { ...part, position, offsetMm };
  touched.add(part.id);
  return [
    { elementId: part.id, field: "position", value: position },
    { elementId: part.id, field: "offsetMm", value: offsetMm },
  ];
}
