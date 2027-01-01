// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, fineLengthText, organizationOf, phasesCoexist, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, measurePair, type P3 } from "@permitzip/bim-pack/runtime";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { shieldEdgeWords } from "./cutting-rules";
import { cutBoxesOf, framingCutsOf, isWoodFramingSet, memberSolids, serviceBodyOf, type FramingCut, type FramingCutGroup, type FramingCutOptions, type FramingService } from "./framing-cuts";
import { readHoleRules, type HoleRule } from "./hole-rules";
import { isWoodTruss, trussContactsOf, trussPieceWords, type TrussContactsRead } from "./truss-contacts";

/**
 * One word for every meeting of a service and wood framing, worked out in one
 * place, so the checks, the kit and the sheet never call the same pipe two
 * things:
 *
 * - `intended`: it touches the member and cuts nothing (it bears on it, or is fixed to it).
 * - `permitted`: a hole or a notch within a limit the code or the maker states, or an open web passed with the stated clearance.
 * - `physical_clash`: it runs along inside the member, or stands in it.
 * - `prohibited_cut`: past a limit, right through, into an I-joist's flange, or any contact with a truss's member or plate.
 * - `clearance`: nothing is cut, and it is nearer than the clearance stated.
 * - `review`: allowed only with something the model doesn't show.
 * - `insufficient`: what it takes to judge isn't stated; `missing` names it.
 *
 * Nothing here works out a member's strength with the hole in it.
 */
export type ServiceContactClass = "prohibited_cut" | "physical_clash" | "insufficient" | "review" | "clearance" | "permitted" | "intended";
/** Worst first. */
export const CONTACT_ORDER: readonly ServiceContactClass[] = ["prohibited_cut", "physical_clash", "insufficient", "review", "clearance", "permitted", "intended"];
export const CONTACT_LABELS: Readonly<Record<ServiceContactClass, string>> = {
  prohibited_cut: "Prohibited cut", physical_clash: "Physical clash", insufficient: "Insufficient information", review: "Review required",
  clearance: "Clearance problem", permitted: "Permitted penetration", intended: "Intended bearing or attachment",
};
export const NOT_CHECKED = "The strength of a member with the hole in it is not worked out.";
export interface ServiceContact {
  readonly serviceId: string;
  readonly systemId: string;
  /** The framing set, or the placed truss. */
  readonly hostId: string;
  readonly member: string;
  readonly role: string;
  readonly size: string;
  readonly class: ServiceContactClass;
  readonly clause: string;
  readonly why: string;
  readonly at: P3;
  readonly missing?: string;
  readonly approximation?: string;
  /** Who made the truss, and its drawing. */
  readonly supplier?: string;
  readonly gapMm?: number;
  /** The cut it makes, where it goes through a framing member that isn't a truss's. */
  readonly cut?: Pick<FramingCut, "shape" | "inMember" | "axes">;
}
type Elements = Readonly<Record<string, BimElement>>;

export function classOfCut(c: FramingCut): ServiceContactClass {
  if (c.shape === "stands_in" || c.shape === "lengthwise") return "physical_clash";
  if (c.status === "over") return "prohibited_cut";
  if (c.status === "insufficient" || c.status === "not_checked") return "insufficient";
  if (c.status === "review") return "review";
  // The code gives a bottom plate no limit, so a hole that leaves some of it stands; nothing speaks for the rest.
  if (c.status === "not_covered") return c.role === "bottom_plate" && c.shape !== "severed" ? "permitted" : "review";
  return "permitted";
}
const rank = (c: ServiceContactClass) => CONTACT_ORDER.indexOf(c);
export const worstClass = (g: FramingCutGroup): ServiceContactClass => g.cuts.map(classOfCut).sort((a, b) => rank(a) - rank(b))[0] ?? "permitted";

export const trussContactsAsContacts = (r: TrussContactsRead, units: UnitSystem, clearanceMm?: number): ServiceContact[] => r.contacts.map((c) => {
  const piece = trussPieceWords(c.piece, units, c.gapMm);
  const judged: { class: ServiceContactClass; why: string } = c.gapMm === null
    ? { class: "prohibited_cut", why: `it touches ${piece}${c.also.length ? ` and ${c.also.length} more` : ""} of truss ${r.mark}. A truss member or plate is not cut or moved: ask ${r.supplier}` }
    : clearanceMm === undefined ? { class: "review", why: `through the open web of truss ${r.mark}, nearest ${piece}: no clearance is stated to compare that with` }
      : c.gapMm < clearanceMm - 1e-6 ? { class: "clearance", why: `through the open web of truss ${r.mark}, nearest ${piece}: ${fineLengthText(clearanceMm, units)} is the clearance stated` }
        : { class: "permitted", why: `through the open web of truss ${r.mark}, nearest ${piece} (${fineLengthText(clearanceMm, units)} stated)` };
  return { serviceId: c.serviceId, systemId: c.systemId, hostId: r.trussId, member: c.piece.id, role: c.piece.kind, size: c.piece.size, clause: "", at: c.at, supplier: r.supplier, ...judged, ...(c.gapMm !== null ? { gapMm: c.gapMm } : {}), ...(c.approximation ? { approximation: c.approximation } : {}) };
});

export interface ServiceContactOptions extends FramingCutOptions {
  /** Clear space a service keeps from a member it doesn't cut, mm. Unstated: no clearance is judged. */
  readonly clearanceMm?: number;
  /** Services already measured and found clear of every one of these hosts. They aren't measured again. One that was changed since is another object, so it is. */
  readonly knownClear?: ReadonlySet<BimElement>;
}
export interface ServiceContactsRead {
  readonly contacts: readonly ServiceContact[];
  /** What can be done about one service in one host, and whose it is to do. */
  readonly options: readonly { readonly serviceId: string; readonly hostId: string; readonly owner: "trade" | "structural"; readonly text: string }[];
  /** What could not be read, in words. */
  readonly notChecked: readonly string[];
  readonly dependsOn: readonly string[];
}

/** A fitting or a modeled box can meet the framing even before any run is drawn.
 * Structural parts (including the saved framing itself) are not service bodies. */
export function hasFramingServices(elements: Elements): boolean {
  return elementsOfKind(elements, "run_segment").length > 0 || elementsOfKind(elements, "run_fitting").length > 0
    || elementsOfKind(elements, "part").some((part) => serviceBodyOf(elements, part) !== null);
}

/** Every meeting of the services with these framing sets and trusses, worst first. A roof framed with trusses brings its trusses. */
export function serviceContactsOf(elements: Elements, hostIds: readonly string[], units: UnitSystem = "imperial", options: ServiceContactOptions = {}): ServiceContactsRead {
  const contacts: ServiceContact[] = [];
  const notChecked: string[] = [NOT_CHECKED];
  const dependsOn = new Set<string>();
  // A selection limits the answer, never the set of cuts affecting a hole.
  const every = [...elementsOfKind(elements, "run_segment"), ...elementsOfKind(elements, "run_fitting"), ...elementsOfKind(elements, "part")];
  const { knownClear } = options;
  const nearby = knownClear ? every.filter((s) => !knownClear.has(s)) : every;
  // Linked runs are supplied in model coordinates but are never model elements.
  // Check their holes together with every native hole before filtering the result.
  const services = options.services ?? nearby;
  for (const service of options.services ?? []) if (!elements[service.id]) nearby.push(service);
  const selected = options.services && new Set<string>(options.services.map((s) => s.id));
  const clear = options.clearanceMm;
  const advice: { serviceId: string; hostId: string; owner: "trade" | "structural"; text: string }[] = [];
  const hosts = new Set(hostIds.flatMap((id) => { const el = elements[id]; return [id, ...(el && isRoofFraming(el) ? roofFramingOf(elements, el, units)?.trusses.map((t) => t.partId) ?? [] : [])]; }));
  for (const id of hosts) {
    const host = elements[id];
    if (!host) { notChecked.push(`${id} is not in the model`); continue; }
    dependsOn.add(id);
    const truss = trussContactsOf(elements, host, services);
    if (truss) {
      if ("problem" in truss) notChecked.push(truss.problem);
      else {
        const found = trussContactsAsContacts(truss, units, clear);
        contacts.push(...found);
        for (const c of found) if (c.class === "prohibited_cut" || c.class === "clearance") advice.push({ serviceId: c.serviceId, hostId: id, owner: "trade", text: "route it through the open web, or clear of the truss" }, { serviceId: c.serviceId, hostId: id, owner: "structural", text: `ask ${truss.supplier} before any change to the truss` });
      }
      continue;
    }
    const read = isWoodFramingSet(host) ? framingCutsOf(elements, host, units, { ...options, services: nearby }) : null;
    if (!read) { notChecked.push(`${id} is not wood framing or a wood truss`); continue; }
    for (const g of read.groups) dependsOn.add(g.runId);
    for (const d of read.dependsOn) dependsOn.add(d);
    if (read.stale) notChecked.push(`${id} was saved as parts and has changed since: this reads the framing as it would be now, not the saved parts`);
    for (const g of read.groups) for (const o of g.options) advice.push({ serviceId: g.runId, hostId: id, ...o });
    for (const g of read.groups) for (const c of g.cuts) contacts.push({ serviceId: g.runId, systemId: g.systemId, hostId: id, member: c.member, role: c.role, size: c.size, class: classOfCut(c), cut: { shape: c.shape, inMember: c.inMember, axes: c.axes }, clause: c.clause, why: c.shieldPlate ? `${c.why}; under ${shieldEdgeWords(units)} from its edge, so a steel shield plate unless cast iron or galvanized (P2603.2.1)` : c.why, at: c.at, ...(c.missing ? { missing: c.missing } : {}), ...(c.approximation ? { approximation: c.approximation } : {}) });
    contacts.push(...besideMembers(elements, host, units, services, new Set([...read.groups.map((g) => g.runId), ...read.folded]), clear, options.holeRules ?? readHoleRules(host).rules));
  }
  for (const contact of contacts) dependsOn.add(contact.serviceId);
  contacts.sort((a, b) => rank(a.class) - rank(b.class) || (a.serviceId < b.serviceId ? -1 : a.serviceId > b.serviceId ? 1 : a.member < b.member ? -1 : 1));
  return { contacts: selected ? contacts.filter((c) => selected.has(c.serviceId)) : contacts, options: selected ? advice.filter((o) => selected.has(o.serviceId)) : advice, notChecked: [...new Set(notChecked)], dependsOn: [...dependsOn] };
}

/** Services that cut nothing in a set, and touch a member or come within the stated clearance: each one's nearest member. */
function besideMembers(elements: Elements, set: BimElement, units: UnitSystem, services: readonly FramingService[], cutting: ReadonlySet<string>, clearanceMm: number | undefined, rules: readonly HoleRule[]): ServiceContact[] {
  const org = organizationOf({ elements, connections: [] });
  const far = Math.max(1, clearanceMm ?? 0);
  const solids = cutBoxesOf(elements, set, units).boxes.map((box) => {
    const solid = memberSolids(box, rules);
    return { box, solid, aabb: aabbOfPoints(solid.flatMap((s) => s.points)) };
  });
  return services.flatMap((service): ServiceContact[] => {
    if (!phasesCoexist(org, set, service)) return [];
    const body = cutting.has(service.id) ? null : serviceBodyOf(elements, service);
    if (!body) return [];
    const near = solids.filter((s) => aabbOverlap(growAabb(s.aabb, far), body.box)).map((s) => { const m = measurePair(body.pieces(), s.solid, far + 1); return { ...s, gap: m.kind === "overlap" ? 0 : m.gapMm }; }).sort((a, b) => a.gap - b.gap)[0];
    if (!near || near.gap > far) return [];
    const touches = near.gap <= 1e-6 && !clearanceMm;
    if (!touches && (clearanceMm === undefined || near.gap >= clearanceMm - 1e-6)) return [];
    const at = { x: (Math.max(near.aabb.min.x, body.box.min.x) + Math.min(near.aabb.max.x, body.box.max.x)) / 2, y: (Math.max(near.aabb.min.y, body.box.min.y) + Math.min(near.aabb.max.y, body.box.max.y)) / 2, z: (Math.max(near.aabb.min.z, body.box.min.z) + Math.min(near.aabb.max.z, body.box.max.z)) / 2 };
    return [{
      serviceId: service.id, systemId: body.systemId, hostId: set.id, member: near.box.key, role: near.box.role, size: near.box.size, clause: "", at, gapMm: near.gap, ...(body.approximation ? { approximation: body.approximation } : {}),
      ...(touches ? { class: "intended" as const, why: "it touches the member and cuts nothing: read as bearing on it or fixed to it" } : { class: "clearance" as const, why: `${fineLengthText(near.gap, units)} from the member: ${fineLengthText(clearanceMm ?? 0, units)} is the clearance stated` }),
    }];
  });
}

/** Everything a service can meet here: wood framing sets, and placed wood trusses. */
export const isContactHost = (elements: Elements, el: BimElement | undefined): el is BimElement => el !== undefined && (isWoodFramingSet(el) || isWoodTruss(elements, el));
