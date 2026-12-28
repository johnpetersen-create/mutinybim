// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf } from "@permitzip/bim-kernel";
import {
  classOfCut, framingCutsOf, holeRowsFromCatalog, holeRulesOf, holeRulesSchema, holeRuleValues, isContactHost, isWoodFramingSet, serviceContactsOf,
  type FramingCutGroup, type FramingService, type HoleRule, type ServiceContact, type ServiceContactClass,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorkingIfAny } from "./working";

/**
 * structural.framingCuts: what the services cut out of the wood framing,
 * member by member, against the 2021 IRC's cutting, boring and notching
 * limits and the maker's stated hole rules.
 *
 * structural.serviceContacts: every meeting of a service with the framing and
 * the wood trusses under one word each (permitted, prohibited cut, …), the
 * same reading the model checks use.
 *
 * structural.holeRules: states the maker's hole rows on a framing set.
 * structural.catalogHoleRules: those rows from a wood product catalog's record.
 *
 * No run is moved and no member is cut.
 */
export interface FramingCutInfo {
  readonly run: string;
  readonly system: string;
  readonly framing: string;
  /** The worst of its cuts. over: past a limit. review: allowed only with something the model doesn't show. not_checked: no confirmed IRC 2021 record. not_covered: the code gives no limit. */
  readonly status: "ok" | "review" | "over" | "insufficient" | "not_covered" | "not_checked";
  readonly cuts: readonly {
    readonly member: string; readonly role: string; readonly size: string; readonly shape: "bore" | "notch" | "severed" | "lengthwise" | "stands_in";
    readonly cut: Measure; readonly depth: Measure; readonly edge: Measure; readonly at: { readonly x: Measure; readonly y: Measure; readonly elevation: Measure };
    readonly status: FramingCutInfo["status"]; readonly clause: string; readonly why: string; readonly shieldPlate: boolean;
    /** The same cut in the words of structural.serviceContacts. */
    readonly class: ServiceContactClass;
    /** What has to be stated before it can be judged: a maker's hole chart, a Code of Record. */
    readonly missing?: string;
    /** How the service's body was read, where that isn't exact. */
    readonly approximation?: string;
  }[];
  /** What can be done, and by whom: the trade moves its run, the structural engineer changes a member. */
  readonly options: readonly { readonly owner: "trade" | "structural"; readonly text: string }[];
}
const CONTACT_OPTIONS = knownOptionKeys<ServiceContactsOptions>({ hosts: true, services: true, clearance: true, holeRules: true });
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const info = (g: FramingCutGroup): FramingCutInfo => ({
  run: g.runId, system: g.systemId, framing: g.framingId, status: g.status, options: g.options,
  cuts: g.cuts.map((c) => ({ member: c.member, role: c.role, size: c.size, shape: c.shape, cut: mm(c.cutMm), depth: mm(c.depthMm), edge: mm(c.edgeMm), at: { x: mm(c.at.x), y: mm(c.at.y), elevation: mm(c.at.z) }, status: c.status, clause: c.clause, why: c.why, shieldPlate: c.shieldPlate, class: classOfCut(c), ...(c.missing ? { missing: c.missing } : {}), ...(c.approximation ? { approximation: c.approximation } : {}) })),
});

/** One row of a maker's hole chart, copied by the engineer. Lengths as measures. */
export interface HoleRuleSpec {
  /** The member labels it covers, as the framing states them ("SAMPLE 11-7/8 I-joist"). */
  readonly members: readonly string[];
  readonly shape: "round" | "rectangular";
  /** The largest diameter, or a rectangular hole's height. */
  readonly max: Measure;
  /** A rectangular hole's length along the member. */
  readonly maxLength?: Measure;
  /** From the face of the nearer support to the hole's edge. */
  readonly fromSupport: Measure;
  /** Clear wood to any other hole. */
  readonly spacing: Measure;
  /** An I-joist's flange depth. Without it no hole in an I-joist is judged. */
  readonly flange?: Measure;
  /** Where the whole hole must lie: shares (0 to 1) of the depth from the bottom, and of the member's length. */
  readonly zone?: { readonly depthFrom?: number; readonly depthTo?: number; readonly spanFrom?: number; readonly spanTo?: number };
  /** The maker's document, and its revision. */
  readonly source: string;
  readonly revision: string;
}
export interface CatalogHoleRulesSpec {
  /** The labels the framing gives the member. */
  readonly members: readonly string[];
  readonly depth: Measure;
  /** Its span. Rows that hold only up to a span are left out without it. */
  readonly span?: Measure;
  /** An I-joist's flange depth, which a hole table rarely gives. */
  readonly flange?: Measure;
}
export interface ServiceContactInfo {
  readonly service: string;
  readonly system: string;
  /** The framing set, or the placed truss. */
  readonly host: string;
  readonly member: string;
  readonly role: string;
  readonly size: string;
  readonly class: ServiceContactClass;
  readonly clause: string;
  readonly why: string;
  readonly at: { readonly x: Measure; readonly y: Measure; readonly elevation: Measure };
  /** To the member, when it doesn't touch. */
  readonly gap?: Measure;
  readonly missing?: string;
  readonly approximation?: string;
  readonly supplier?: string;
}
export interface ServiceContactsInfo {
  /** Worst first. */
  readonly contacts: readonly ServiceContactInfo[];
  readonly options: readonly { readonly service: string; readonly host: string; readonly owner: "trade" | "structural"; readonly text: string }[];
  /** What this doesn't check, and what it couldn't read. */
  readonly notChecked: readonly string[];
}
export interface ServiceContactsOptions {
  /** Framing sets and placed trusses. Default: every one in what the script reads. */
  readonly hosts?: readonly string[];
  /** Only these runs, fittings and parts. */
  readonly services?: readonly string[];
  /** Clear space to keep from a member a service doesn't cut. Unstated: none is judged, and a run through an open web is left to review. */
  readonly clearance?: Measure;
  /** Hole rows to use in place of the ones the sets state. */
  readonly holeRules?: readonly HoleRuleSpec[];
}
const lengthMm = (v: Measure) => Math.round(measureIn(v, "mm") * 100) / 100;
export function holeRuleRows(helper: string, rules: readonly HoleRuleSpec[]): readonly HoleRule[] {
  const read = holeRulesSchema.safeParse(rules.map((r) => ({
    members: [...r.members], shape: r.shape, max_mm: lengthMm(r.max), ...(r.maxLength ? { max_length_mm: lengthMm(r.maxLength) } : {}), from_support_mm: lengthMm(r.fromSupport), spacing_mm: lengthMm(r.spacing),
    ...(r.flange ? { flange_mm: lengthMm(r.flange) } : {}),
    ...(r.zone ? { zone: { ...(r.zone.depthFrom !== undefined ? { depth_from: r.zone.depthFrom } : {}), ...(r.zone.depthTo !== undefined ? { depth_to: r.zone.depthTo } : {}), ...(r.zone.spanFrom !== undefined ? { span_from: r.zone.spanFrom } : {}), ...(r.zone.spanTo !== undefined ? { span_to: r.zone.spanTo } : {}) } } : {}),
    source: r.source, revision: r.revision,
  })));
  if (!read.success) throw new ScriptRunError(`${helper}: hole rule ${read.error.issues[0]?.path.join(".") ?? ""} ${read.error.issues[0]?.message ?? "can't be read"}.`);
  return read.data;
}
export const contactInfo = (c: ServiceContact): ServiceContactInfo => ({
  service: c.serviceId, system: c.systemId, host: c.hostId, member: c.member, role: c.role, size: c.size, class: c.class, clause: c.clause, why: c.why, at: { x: mm(c.at.x), y: mm(c.at.y), elevation: mm(c.at.z) },
  ...(c.gapMm !== undefined ? { gap: mm(c.gapMm) } : {}), ...(c.missing ? { missing: c.missing } : {}), ...(c.approximation ? { approximation: c.approximation } : {}), ...(c.supplier ? { supplier: c.supplier } : {}),
});

export const framingCuts = {
  /** Every meeting of the services with wood framing and wood trusses, one word each, worst first. */
  serviceContacts(ctx: ScriptContext, options: ServiceContactsOptions = {}): ServiceContactsInfo {
    const helper = "structural.serviceContacts";
    assertKnownOptions(options, CONTACT_OPTIONS, helper);
    const elements = elementsOf(ctx);
    for (const id of options.hosts ?? []) if (!isContactHost(elements, elements[id])) throw new ScriptRunError(`${helper}: ${id} is not a wood framing set or a placed wood truss in what this script reads.`);
    const services = options.services?.map((id): FramingService => {
      const e = elements[id];
      if (e?.kind !== "run_segment" && e?.kind !== "run_fitting" && e?.kind !== "part") throw new ScriptRunError(`${helper}: ${id} is not a run, a fitting or a placed part in what this script reads.`);
      return e;
    });
    const hosts = options.hosts ?? Object.values(elements).filter((e) => isContactHost(elements, e)).map((e) => e.id).sort();
    const read = serviceContactsOf(elements, hosts, onWorkingIfAny(ctx, unitSystemOf), {
      ...(services ? { services } : {}), ...(options.clearance ? { clearanceMm: lengthMm(options.clearance) } : {}), ...(options.holeRules ? { holeRules: holeRuleRows(helper, options.holeRules) } : {}),
    });
    return { contacts: read.contacts.map(contactInfo), options: read.options.map((o) => ({ service: o.serviceId, host: o.hostId, owner: o.owner, text: o.text })), notChecked: read.notChecked };
  },
  /** States the maker's hole rows on a framing set, in place of any it has. An empty list clears them. */
  holeRules(ctx: ScriptContext, framing: string, rules: readonly HoleRuleSpec[]): void {
    const el = elementsOf(ctx)[framing];
    if (!el || !isWoodFramingSet(el)) throw new ScriptRunError(`structural.holeRules: ${framing} is not a wood wall, floor or roof framing set in what this script reads.`);
    const stored = holeRuleValues(holeRuleRows("structural.holeRules", rules));
    if ("refused" in stored) throw new ScriptRunError(`structural.holeRules: ${stored.refused}`);
    ctx.edit({ type: "set_element_values", elementIds: [framing], values: stored.values });
  },
  /** A catalog record's hole table as the rows `holeRules` takes. Refused, in words, when there is no table, it is stale, or it can't be measured. */
  catalogHoleRules(ctx: ScriptContext, values: unknown, member: CatalogHoleRulesSpec): { readonly rules: readonly HoleRuleSpec[]; readonly notes: readonly string[] } {
    const helper = "structural.catalogHoleRules";
    assertKnownOptions(member, knownOptionKeys<CatalogHoleRulesSpec>({ members: true, depth: true, span: true, flange: true }), helper);
    const depthIn = measureIn(member.depth, "in");
    const read = holeRulesOf(elementsOf(ctx), values, { depthIn, ...(member.span ? { spanFt: measureIn(member.span, "ft") } : {}) });
    if (read.state !== "stated") throw new ScriptRunError(`${helper}: ${read.why}`);
    const made = holeRowsFromCatalog(read.rules, member.members, member.flange ? measureIn(member.flange, "in") : undefined);
    if ("refused" in made) throw new ScriptRunError(`${helper}: ${made.refused}.`);
    return {
      rules: made.rows.map((r) => ({
        members: r.members, shape: r.shape, max: mm(r.max_mm), ...(r.max_length_mm === undefined ? {} : { maxLength: mm(r.max_length_mm) }), fromSupport: mm(r.from_support_mm), spacing: mm(r.spacing_mm),
        ...(r.flange_mm === undefined ? {} : { flange: mm(r.flange_mm) }), ...(r.zone ? { zone: { depthFrom: r.zone.depth_from ?? 0, depthTo: r.zone.depth_to ?? 1 } } : {}), source: r.source, revision: r.revision,
      })),
      notes: made.notes,
    };
  },
  /** Every run through one wall, floor or roof framing set, or through all of them, worst first. */
  framingCuts(ctx: ScriptContext, framing?: string): FramingCutInfo[] {
    const elements = elementsOf(ctx);
    const one = framing === undefined ? undefined : elements[framing];
    if (framing !== undefined && (!one || !isWoodFramingSet(one))) throw new ScriptRunError(`structural.framingCuts: ${framing} is not a wood wall, floor or roof framing set in what this script reads.`);
    const units = onWorkingIfAny(ctx, unitSystemOf);
    const sets = one ? [one] : Object.values(elements).filter(isWoodFramingSet).sort((a, b) => (a.id < b.id ? -1 : 1));
    return sets.flatMap((el) => framingCutsOf(elements, el, units)?.groups ?? []).map(info);
  },
};
