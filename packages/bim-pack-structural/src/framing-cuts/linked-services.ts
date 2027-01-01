// SPDX-License-Identifier: Apache-2.0
import { asElementId, linkedBodyBounds, linkedServiceKind, type BimElement, type LinkedServiceKind, type LinkedStraightBody, type LinkedSurfaceSource, type UnitSystem } from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, type Aabb } from "@permitzip/bim-pack/runtime";
import { codeRecordIds } from "../code-record";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { cutBoxesOf, isWoodFramingSet, memberSolids, type FramingService } from "./framing-cuts";
import { readHoleRules } from "./hole-rules";
import { CONTACT_ORDER, serviceContactsOf, type ServiceContact, type ServiceContactOptions } from "./service-contacts";
import { isWoodTruss, trussPiecesOf } from "./truss-contacts";

/**
 * Pipes, ducts and conduits of a linked IFC file against this model's wood
 * framing and trusses, in the same words as our own (`service-contacts.ts`).
 *
 * The host places a linked file's bodies in this model's millimetres: the
 * file's units and the link's shift and turn are applied once, there. A
 * straight run comes with its own axis and size, fitted to its faces, and is
 * read exactly as one of ours is. A bend, a fitting or a unit comes as the
 * box round it: where that box reaches a member the answer is that it can't
 * be told, never that it clashes.
 *
 * Nothing linked is written to the model, and a service is named by its
 * GlobalId and its link, which stay the same from one version to the next.
 */
type Elements = Readonly<Record<string, BimElement>>;
type Run = Extract<BimElement, { kind: "run_segment" }>;
export interface LinkedServiceRef { readonly modelId: string; readonly globalId: string; readonly name: string; readonly ifcClass: string }
export interface LinkedServiceContact extends Omit<ServiceContact, "serviceId" | "systemId"> {
  readonly linked: LinkedServiceRef;
  readonly service: LinkedServiceKind;
}
export interface LinkedServiceContactsRead {
  readonly contacts: readonly LinkedServiceContact[];
  readonly links: readonly { readonly modelId: string; readonly label: string; readonly revision: string | null; readonly services: number; readonly measured: number; /** Services whose bounds reach a host, so were read. */ readonly near: number }[];
  readonly notChecked: readonly string[];
}

/** Only profiles our native service reader can measure, even for services outside the host search. */
function linkedSection(body: LinkedStraightBody): Pick<Run, "size" | "widthAxis"> | null {
  if (body.shape === "round") return { size: { shape: "round", diameter: body.widthMm } };
  const [x, y, z] = body.side ?? [0, 0, 1];
  const dx = body.to[0] - body.from[0], dy = body.to[1] - body.from[1], dz = body.to[2] - body.from[2];
  const plumb = Math.hypot(dx, dy) < 1e-3 * Math.abs(dz);
  const width = body.widthMm, height = body.heightMm;
  if (plumb) {
    // The linked file already supplies the width axis in project coordinates.
    if (Math.abs(z) > 0.01 || Math.hypot(x, y) < 0.99) return null;
    return { size: { shape: "rect", width, height }, widthAxis: { x, y, z: 0 } };
  }
  if (Math.abs(z) < 0.01) return { size: { shape: "rect", width, height } };
  return Math.abs(Math.hypot(x, y) * Math.hypot(dx, dy) - Math.abs(x * dx + y * dy)) < 1 ? { size: { shape: "rect", width: height, height: width } } : null;
}

/** A linked run as one of ours, for the readers that take ours; null when its section is turned a way a run here can't be. It is in no model, and stands at project zero. */
export function linkedRun(id: string, body: LinkedStraightBody, ifcClass: string): Run | null {
  return runWithSection(id, body, linkedSection(body), ifcClass);
}
const PIPE_CLASS = "IFCPIPESEGMENT";
/** IFC2X3's one class for pipes, ducts and conduits alike. */
const ANY_RUN_CLASS = "IFCFLOWSEGMENT";
function runWithSection(id: string, body: LinkedStraightBody, section: ReturnType<typeof linkedSection>, ifcClass: string): Run | null {
  const point = ([x, y, z]: readonly [number, number, number]) => ({ x, y, z });
  const [start, end] = [point(body.from), point(body.to)];
  return section && {
    id: asElementId(id), version: 1, authoredRev: {}, kind: "run_segment", domain: ifcClass.toUpperCase() === PIPE_CLASS ? "pipe" : "duct", systemId: asElementId(id), levelId: asElementId("linked"),
    start, end, ...section, links: {}, branches: [], flow: 0,
  } as Run;
}

const reach = (elements: Elements, host: BimElement, units: UnitSystem): readonly { readonly key: string; readonly role: string; readonly size: string; readonly box: Aabb }[] => {
  if (isWoodTruss(elements, host)) {
    const read = trussPiecesOf(elements, host);
    return "problem" in read ? [] : read.pieces.map((p) => ({ key: p.id, role: p.kind, size: p.size, box: aabbOfPoints(p.solids.flatMap((s) => s.points)) }));
  }
  if (!isWoodFramingSet(host)) return [];
  const rules = readHoleRules(host).rules;
  return cutBoxesOf(elements, host, units).boxes.map((b) => ({ key: b.key, role: b.role, size: b.size, box: aabbOfPoints(memberSolids(b, rules).flatMap((s) => s.points)) }));
};
const around = (boxes: readonly Aabb[]): Aabb | null => boxes.reduce<Aabb | null>((a, b) => (a ? {
  min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) }, max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
} : b), null);

/** What one framing set or truss is, as far as a service meeting it can tell: its members where they stand, the maker's rows, and the code record. Changes when any of them does. */
export function contactHostState(elements: Elements, hostId: string, units: UnitSystem = "imperial"): unknown {
  const host = elements[hostId];
  if (!host) return null;
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const at = (b: Aabb) => [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map(tenth);
  const roof = isRoofFraming(host) ? roofFramingOf(elements, host, units)?.trusses.map((t) => t.partId) ?? [] : [];
  return {
    members: reach(elements, host, units).map((m) => [m.key, m.role, m.size, at(m.box)]), rules: isWoodFramingSet(host) ? readHoleRules(host).rules : [],
    trusses: roof.map((id) => { const t = elements[id]; return [id, t ? reach(elements, t, units).map((m) => [m.key, at(m.box)]) : null]; }),
    record: codeRecordIds(elements, "irc").map((id) => [id, elements[id]?.version ?? null]),
  };
}

/** Every meeting of the linked files' services with these framing sets and trusses, worst first. */
export function linkedServiceContactsOf(elements: Elements, hostIds: readonly string[], sources: readonly LinkedSurfaceSource[], units: UnitSystem = "imperial", options: Omit<ServiceContactOptions, "services"> = {}): LinkedServiceContactsRead {
  const clearance = Math.max(0, options.clearanceMm ?? 0);
  const far = Math.max(1, clearance);
  // A roof framed with trusses brings them.
  const ids = [...new Set(hostIds.flatMap((id) => { const el = elements[id]; return [id, ...(el && isRoofFraming(el) ? roofFramingOf(elements, el, units)?.trusses.map((t) => t.partId) ?? [] : [])]; }))];
  const hosts = ids.flatMap((id) => {
    const el = elements[id];
    if (!el) return [];
    const members = reach(elements, el, units).map((m) => ({ ...m, search: clearance ? growAabb(m.box, clearance) : m.box }));
    const box = around(members.map((m) => m.box));
    return box ? [{ id, members, box: growAabb(box, far) }] : [];
  });
  const whole = around(hosts.map((h) => h.box));
  const contacts: LinkedServiceContact[] = [], notChecked = new Set<string>();
  const runs = new Map<string, { readonly ref: LinkedServiceRef; readonly run: FramingService }>();
  const links = sources.map((source) => {
    let services = 0, measured = 0, near = 0;
    source.elements.forEach((el, i) => {
      const service = linkedServiceKind(el.ifcClass);
      if (!service) return;
      services++;
      const section = el.straight ? linkedSection(el.straight) : null;
      if (section) measured++;
      // A fitted pipe can reach a joist or its clearance beyond the mesh facets.
      const [x0, y0, z0, x1, y1, z1] = linkedBodyBounds(el), box: Aabb = { min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } };
      if (!whole || !aabbOverlap(whole, box)) return;
      near++;
      const ref: LinkedServiceRef = { modelId: source.modelId, globalId: el.globalId, name: el.name || el.ifcClass, ifcClass: el.ifcClass };
      let id = `linked:${source.modelId}:${i}:${el.globalId}`;
      while (elements[id] || runs.has(id)) id += ":";
      const run = el.straight && section ? runWithSection(id, el.straight, section, el.ifcClass) : null;
      if (run) { runs.set(run.id, { ref, run }); return; }
      const why = service === "run" ? "only the box round it could be read, and that box reaches this member or its required clearance" : `a linked ${service === "fitting" ? "fitting" : "unit"} is read by the box round it, and that box reaches this member or its required clearance`;
      for (const h of hosts) {
        if (!aabbOverlap(h.box, box)) continue;
        for (const m of h.members) if (aabbOverlap(m.search, box)) contacts.push({
          linked: ref, service, hostId: h.id, member: m.key, role: m.role, size: m.size, class: "insufficient", clause: "", why, missing: `the shape of ${ref.name} (${ref.globalId}): open the linked file, or ask its author`,
          approximation: "its box, not its shape", at: { x: (Math.max(m.box.min.x, x0) + Math.min(m.box.max.x, x1)) / 2, y: (Math.max(m.box.min.y, y0) + Math.min(m.box.max.y, y1)) / 2, z: (Math.max(m.box.min.z, z0) + Math.min(m.box.max.z, z1)) / 2 },
        });
      }
    });
    return { modelId: source.modelId, label: source.label, revision: source.revision ?? null, services, measured, near };
  });
  if (runs.size && hosts.length) {
    // Our own holes count toward the spacing between holes, so they are read too.
    const read = serviceContactsOf(elements, hosts.map((h) => h.id), units, { ...options, services: [...runs.values()].map((r) => r.run) });
    for (const n of read.notChecked) notChecked.add(n);
    for (const { serviceId, systemId: _own, ...c } of read.contacts) { const hit = runs.get(serviceId); if (hit) contacts.push({ ...c, linked: hit.ref, service: "run" }); }
  }
  // Count each linked run once even if it crosses many studs. Two records
  // sharing a GlobalId are still two runs, and neither proves a pipe class.
  const ambiguous = new Map<string, Set<LinkedServiceRef>>();
  for (const { linked, service } of contacts) {
    if (service !== "run" || linked.ifcClass.toUpperCase() !== ANY_RUN_CLASS) continue;
    const found = ambiguous.get(linked.modelId);
    if (found) found.add(linked);
    else ambiguous.set(linked.modelId, new Set([linked]));
  }
  for (const l of links) {
    const plain = ambiguous.get(l.modelId);
    if (plain?.size) notChecked.add(`${l.label}: ${plain.size} of its runs that meet the framing are typed IfcFlowSegment, which doesn't say pipe, duct or conduit, so whether they need shield plates (P2603.2.1) isn't judged`);
  }
  for (const l of links) if (l.services > l.measured) notChecked.add(`${l.label}: ${l.services - l.measured} of its ${l.services} services are known only by the box round them`);
  const rank = (c: ServiceContact["class"]) => CONTACT_ORDER.indexOf(c), key = (c: LinkedServiceContact) => `${c.linked.modelId}|${c.linked.globalId}|${c.hostId}|${c.member}`;
  contacts.sort((a, b) => rank(a.class) - rank(b.class) || (key(a) < key(b) ? -1 : 1));
  return { contacts, links, notChecked: [...notChecked] };
}
