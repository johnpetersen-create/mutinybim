// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { isConnectorSet, type ConnectorFastener } from "./connector-settings";
import { connectorSetOf } from "./connectors-from-model";

/** `struct.connector_schedule`: the connector schedule, each connection's governing check, the products as stated and what is open. */
export const CONNECTOR_SHEET_ID = "struct.connector_schedule";
const nails = (fs: readonly ConnectorFastener[]) => fs.map((f) => `${f.count} ${f.type} into ${f.into}`).join("; ") || "NOT STATED";

export function connectorSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const read = el && isConnectorSet(el) ? connectorSetOf(model.elements, el, unitSystemOf(model)) : null;
  if (!el || !read) return { refused: "Pick a wood connector set for this block." };
  const used = [...new Set(read.connections.flatMap((c) => (c.productId ? [c.productId] : [])))];
  const count = (id: string) => read.connections.filter((c) => c.productId === id).reduce((n, c) => n + c.points.length, 0);
  const places = read.connections.reduce((n, c) => n + c.points.length, 0);
  return {
    template: CONNECTOR_SHEET_ID,
    title: `Wood connectors ${el.id}: ${read.complete ? "every listed connection checked against its stated capacity" : "INCOMPLETE OR OVER CAPACITY"}`,
    inputs: [{ key: "places", label: "Connections placed", unit: "1", bind: { from: "typed", value: places }, basis: "member ends, posts and chords the set names" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Stated product values", note: "Capacities, fasteners, sizes and limits are typed from each product's own source, given with it. None is built in, scaled or converted. Each is used only for a load at least as short as the one it is published for (NDS load duration factor for ASD, time effect factor for LRFD)." },
      { section: "ASCE 7 2.4.1", note: "Combinations 1 to 4 on the gravity transfer's reactions (snow at 0.7 under ASCE 7-22). Wind uplift and other loads only where stated." },
      { section: "Not covered", note: "Foundation anchorage beyond the capacity stated for it, wood member checks at the connection, and any product whose source is not entered." },
    ],
    sections: [
      { title: "Connector schedule", headers: ["Mark", "Product", "Maker", "Use", "Places", "At", "Fasteners", "Choice"], rows: read.connections.map((c) => [
        c.id, c.product ? print(c.product.model) : "NOT CHOSEN", c.product ? print(c.product.maker ?? "engineer-defined") : "-", c.product?.use.join(", ").replace(/_/g, " ") ?? "-", String(c.points.length),
        print(c.points.slice(0, 4).map((p) => p.label).join(", ") + (c.points.length > 4 ? ` +${c.points.length - 4}` : "")), print(c.product ? nails(c.product.fasteners) : "-"), c.choice === "current" ? "recorded" : c.choice === "stale" ? "STALE" : c.choice === "none" ? "-" : "not recorded",
      ]) },
      { title: "Governing check of each connection", headers: ["Mark", "At", "Load", "Demand", "Capacity", "Ratio", "Result"], rows: read.connections.map((c) => {
        // Over capacity first, then a load that isn't checked, so a passing one never stands for it.
        const rank = (s: string) => (s === "over" ? 0 : s === "ok" ? 2 : 1);
        const k = [...c.checks].sort((a, b) => rank(a.status) - rank(b.status) || (b.ratio ?? -1) - (a.ratio ?? -1) || b.demand.lb - a.demand.lb)[0];
        return [c.id, k ? print(k.point.split("/").slice(1).join(" ")) : "-", k ? print(k.demand.name) : "-", k ? `${Math.round(k.demand.lb)} lb ${k.demand.direction}` : "-", k?.capacity ? `${k.capacity} lb` : "not stated", k?.ratio != null ? k.ratio.toFixed(2) : "-", c.status === "ok" ? "OK" : c.status === "over" ? "OVER" : "NOT COMPLETE"];
      }) },
      { title: "Products (as stated)", headers: ["Name", "Model", "Origin", "Capacities", "Number", "Source"], rows: used.flatMap((id) => { const p = read.settings.library[id]; return p ? [[id, print(p.model), p.origin === "manufacturer" ? "manufacturer" : "engineer-defined", print(p.capacities.map((c) => `${c.direction} ${c.lb} lb${c.duration ?? c.timeEffect ? ` at ${c.duration ?? c.timeEffect}` : ""}`).join("; ") || "NONE STATED") + ` (${p.basis.toUpperCase()})`, String(count(id)), print(`${p.source}${p.revision ? `, ${p.revision}` : ""}`)]] : []; }) },
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? read.findings.slice(0, 40).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "places", label: "Connections placed (a schedule, not a design of the connections' wood or concrete)" },
  };
}

export const CONNECTOR_SHEET: CalcSheetTemplateRow = { id: CONNECTOR_SHEET_ID, label: "Wood connector schedule and checks", discipline: "structure", subjectKinds: ["component"], build: (model, request) => connectorSheetSpec(model, request) };
export const CONNECTOR_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CONNECTOR_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isConnectorSet(el)) return false;
    out.add(el.id);
    for (const dep of connectorSetOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  couldRead: (elements, id, candidate) => isConnectorSet(elements[id]) && ["wall", "component", "beam", "column", "determination"].includes(candidate.kind),
};
