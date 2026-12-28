// SPDX-License-Identifier: Apache-2.0
import { codeRecordFor, isCodeRecordOf } from "../code-record";
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { framingSetsOf, isWoodOrderSubject } from "../wood-order/wood-order";
import { isWoodTruss } from "./truss-contacts";
import { CONTACT_LABELS, serviceContactsOf, type ServiceContact } from "./service-contacts";

/** What each service cuts in the framing, on a sheet: for one framing set or placed wood truss, or for the house a fire blocking set lists. */
export const FRAMING_CUTS_SHEET_ID = "struct.framing_cuts_schedule";
type Elements = ModelState["elements"];
/** The framing a block is about: one truss, or the sets its subject stands for. Null for anything else. */
const hostsOf = (elements: Elements, id: string | undefined): readonly string[] | null => {
  const el = id ? elements[id] : undefined;
  return el && isWoodTruss(elements, el) ? [el.id] : isWoodOrderSubject(el) ? framingSetsOf(elements, el) : null;
};
/** Block options: `clearance_mm`, the clear space to compare an open web or a member beside a service with. */
const optionsOf = (request: CalcSheetBuildRequest) => { const c = request.options?.clearance_mm; return typeof c === "number" && c >= 0 ? { clearanceMm: c } : {}; };
export function framingCutsSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const hosts = hostsOf(model.elements, request.subjectId);
  if (!hosts) return { refused: "Pick a wood framing set, a placed wood truss, or a house's fire blocking set, for this block." };
  const units = unitSystemOf(model);
  const read = serviceContactsOf(model.elements, hosts, units, optionsOf(request));
  const record = codeRecordFor(model.elements, "irc", "IRC cutting, boring and notching", [{ family: "irc", edition: "2021", rule: "IRC cutting, boring and notching" }]);
  // One row for each service in each framing set or truss, its worst meeting first.
  const rows = new Map<string, ServiceContact[]>();
  for (const c of read.contacts) if (c.class !== "intended") { const k = `${c.serviceId}|${c.hostId}`; rows.set(k, [...(rows.get(k) ?? []), c]); }
  const groups = [...rows.values()];
  const bad = groups.filter((g) => g[0]?.class === "prohibited_cut" || g[0]?.class === "physical_clash").length;
  const name = (id: string) => { const s = model.elements[id]; return s && "name" in s && typeof s.name === "string" ? s.name : s && "mark" in s && typeof s.mark === "string" ? s.mark : id; };
  const approximations = [...new Set(read.contacts.flatMap((c) => (c.approximation ? [c.approximation] : [])))];
  return {
    template: FRAMING_CUTS_SHEET_ID, title: `Services through wood framing: ${groups.length} read, ${bad} prohibited or a clash`,
    inputs: [{ key: "over", label: "Services prohibited or in a clash", unit: "1", bind: { from: "typed", value: bad }, basis: "each service through the framing, below" }], lookups: [], steps: [], checks: [],
    citations: [{ section: "Basis", note: print(`${record.ok ? `IRC ${record.record.edition} R602.6, R502.8, R802.7 and P2603.2.1, and the maker's hole rules where they are stated.` : `The IRC's limits are not judged: ${record.reason}.`} A hole is taken as the service's outside size. ${read.notChecked.join(". ")}`) },
      ...(approximations.length ? [{ section: "Approximations", note: print(`${approximations.map((a) => `${a[0]?.toUpperCase()}${a.slice(1)}`).join(". ")}.`) }] : [])],
    sections: [
      { title: "Services and the framing they meet", headers: ["System", "Result", "Members", "Why"], rows: groups.map((g) => { const [c] = g; return c ? [print(name(c.systemId)), CONTACT_LABELS[c.class], print(`${g.length} x ${c.size} ${c.role.replace(/_/g, " ")}`), print(`${c.why}${c.clause ? ` (${c.clause})` : ""}`)] : []; }) },
      ...(read.options.length ? [{ title: "What can be done, and whose it is", headers: ["System", "Owner", "Option"], rows: read.options.map((o) => { const s = groups.flat().find((c) => c.serviceId === o.serviceId); return [print(name(s?.systemId ?? o.serviceId)), o.owner === "trade" ? "Trade" : "Structural", print(o.text)]; }) }] : []),
    ],
    result: { key: "over", label: "Services prohibited or in a clash" },
  };
}
export const FRAMING_CUTS_SHEET: CalcSheetTemplateRow = { id: FRAMING_CUTS_SHEET_ID, label: "Services through wood framing: what each cuts, the limit and the options", discipline: "structure", subjectKinds: ["component", "part"], build: (model, request) => framingCutsSheetSpec(model, request) };
export const FRAMING_CUTS_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: FRAMING_CUTS_SHEET_ID,
  collect(elements, id, out) {
    const hosts = hostsOf(elements, id);
    if (!hosts) return false;
    const read = serviceContactsOf(elements, hosts);
    for (const dep of [...read.dependsOn, ...read.contacts.flatMap((c) => [c.serviceId, c.systemId, c.hostId])]) { const d = elements[dep]; if (d) out.add(d.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => hostsOf(elements, id) !== null && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : ["wall", "slab", "beam", "architecture.roof", "component", "opening", "run_segment", "run_fitting", "part", "part_type", "system"].includes(candidate.kind)),
};
