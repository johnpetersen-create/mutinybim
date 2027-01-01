// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { TRANSFER_SUPPORT_KINDS } from "../gravity-transfer/transfer-checks";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { cfsSetsOnPath, compareCfsBuilding, type CfsBuildingChoice, type CfsBuildingConfiguration } from "./cfs-building";
import { cfsKeptBuilding } from "./cfs-building-search";
import { cfsDeckOf } from "./cfs-deck-from-model";
import { cfsDeckKind } from "./cfs-deck-settings";
import { firstCfsFraming, ratioText } from "./cfs-optimize";
import type { CaseLb } from "./cfs-takedown";
import { cfsWallOf } from "./cfs-wall-from-model";

/**
 * Steel framing chosen together along one gravity path, from the search kept
 * on it: the configurations compared, each set in the lightest, what one stud
 * size for all adds, what the steel puts on what is under it, and what is left
 * open. Worked out again from the model each time.
 */

export const CFS_BUILDING_SHEET_ID = "struct.cfs_building";
const SAID: Readonly<Record<CfsBuildingConfiguration["standing"], string>> = { feasible: "PASSES", incomplete: "INCOMPLETE", failed: "FAILS", unsupported: "NOT COVERED" };
const lb = (v: number | null) => (v === null ? "-" : `${Math.round(v).toLocaleString("en-US")} lb`);
const cases = (v: CaseLb) => Object.entries(v).map(([k, x]) => `${k} ${Math.round(x ?? 0).toLocaleString("en-US")}`).join(", ") || "-";
const worst = (c: Pick<CfsBuildingChoice, "governs"> | undefined) => (c?.governs ? `${ratioText(c.governs.ratio)}, ${print(c.governs.target)}: ${print(c.governs.check)}` : "-");
const studs = (c: CfsBuildingChoice) => (c.studs ? `${c.studs.common} common, ${c.studs.kings} king, ${c.studs.jacks} jack, ${c.studs.ends} end` : "-");

function buildingSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const path = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!isGravityTransfer(path) || !path) return { refused: "Pick a gravity transfer set for this block." };
  const units = unitSystemOf(model);
  const { kept, problems } = cfsKeptBuilding(path);
  if (!kept) return { refused: problems[0] ? `The choices kept on this path can't be read: ${problems[0]}.` : "This path keeps no steel framing to compare. structural.keepSteelBuildingSearch puts it there." };
  const r = compareCfsBuilding(model.elements, path, kept.search, units);
  if ("refused" in r) return { refused: r.refused };
  const best = r.outcome === "keep" ? r.current : r.configurations.find((c) => c.id === r.recommended) ?? null;
  const firsts = r.current.sets.map((s) => { const [f, el] = [kept.first?.[s.set], model.elements[s.set]]; return f && el ? firstCfsFraming(model.elements, el, { search: { ...searchFor(kept.search, s.set) }, ...f }, units)?.amounts.weightLb ?? null : s.weightLb; });
  const first = kept.first && Object.keys(kept.first).length && firsts.every((v) => v !== null) ? firsts.reduce((n: number, v) => n + (v ?? 0), 0) : null;
  const heaviest = (c: CfsBuildingConfiguration) => c.sets.reduce<CfsBuildingChoice | undefined>((m, s) => ((s.governs?.ratio ?? -1) > (m?.governs?.ratio ?? -1) ? s : m), undefined);
  const row = (name: string, c: CfsBuildingConfiguration) => { const h = heaviest(c); return [print(name), lb(c.weightLb), String(c.studSizes), h ? `${print(h.host)}: ${worst(h)}` : "-", SAID[c.standing]]; };
  const others = r.configurations.filter((c) => c !== best && c.id !== r.current.id);
  const stands = !r.searched.exhaustive
    ? (best ? "a passing choice found, search incomplete" : "none found, search incomplete")
    : r.outcome === "change" ? "a lighter one passes, or this one doesn't" : r.outcome === "keep" ? "nothing listed that passes is lighter" : "nothing listed passes";
  const failing = [r.current, ...others].filter((c) => c.standing !== "feasible" && c.why);
  const shown = best ?? r.current;
  return {
    template: CFS_BUILDING_SHEET_ID,
    title: `Steel framing chosen together on path ${path.id}: ${stands}`,
    inputs: [{ key: "ways", label: "Combinations", unit: "1", bind: { from: "typed", value: r.searched.possible }, basis: "of the choices the engineer listed for each set" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Method", note: "Each set is laid out and checked as it is alone. A wall is checked under what is chosen over it, by the combinations of ASCE 7 its settings name." },
      { section: "Weight", note: "All the steel of the sets listed, and of every steel set that carries them. No clips, screws or waste." },
      ...r.notWorkedOut.map((n) => { const at = n.indexOf(":"); return { section: print(n.slice(0, at)), note: print(n.slice(at + 1).trim()) }; }),
    ],
    sections: [
      { title: "Compared", headers: ["Framing", "Weight", "Stud sizes", "Worst ratio", "Result"], rows: [
        ...(first === null ? [] : [["As first drawn", lb(first), "-", "-", "-"]]), row("IN THE MODEL", r.current), ...(best && best !== r.current ? [row(`${r.searched.exhaustive ? "LIGHTEST THAT PASSES" : "LIGHTEST FOUND"}: ${best.name}`, best)] : []), ...others.slice(0, 8).map((c) => row(c.name, c)),
      ] },
      { title: best ? (best === r.current ? "Each set, as it is in the model" : r.searched.exhaustive ? "Each set in the lightest that passes" : "Each set in the lightest found") : "Each set, as it is in the model", headers: ["On", "Framing", "Uprights", "Weight", "Worst ratio", "Result"], rows: shown.sets.map((s) => [`${print(s.host)}${s.searched ? "" : " (as it is)"}`, print(s.label), studs(s), lb(s.weightLb), worst(s), SAID[s.standing]]) },
      ...r.groups.filter((g) => g.options.length).map((g) => ({ title: print(`The same ${g.same.join(" and ")} for ${g.name}`), headers: ["Size", r.searched.exhaustive ? "Lightest with it" : "Best found", "Why not"], rows: g.options.map((o) => [print(o.value), lb(o.weightLb), print(o.why.slice(0, 200)) || "-"]) })),
      ...(r.reactions.length ? [{ title: "What reaches what isn't this steel, lb by load case", headers: ["On", "Load", "Left to do"], rows: r.reactions.slice(0, 20).map((x) => [print(x.label), cases(x.afterLb), print(x.outstanding)]) }] : []),
      ...(failing.length ? [{ title: "Why the others don't pass", headers: ["Framing", "Reason"], rows: failing.map((c) => [print(c === r.current ? "In the model" : c.name), print(c.why.slice(0, 240))]) }] : []),
      { title: "What was looked at", headers: ["Item", "Said"], rows: [
        ["Search", print(r.searched.said)], ["Checks", `${r.searched.evaluated} made: ${r.searched.feasible} pass, ${r.searched.failed} fail, ${r.searched.incomplete} incomplete, ${r.searched.unsupported} not covered`],
        ...(r.groupsAddLb !== null ? [["Sizes that have to agree", `Add ${lb(Math.max(0, r.groupsAddLb))} over the lightest without`]] : []),
        ...r.open.map((o) => ["Open on the path", print(o)]), ...[...new Set(shown.sets.flatMap((s) => s.carried))].map((c) => ["On the engineer's word", print(c)]),
      ] },
    ],
    result: { key: "ways", label: "Combinations compared (a comparison, not a finding of compliance)" },
  };
}
function searchFor(search: Readonly<Record<string, unknown>>, set: string): Readonly<Record<string, unknown>> {
  const sets = search.sets;
  const own = sets && typeof sets === "object" ? (sets as Readonly<Record<string, unknown>>)[set] : undefined;
  return own && typeof own === "object" ? (own as Readonly<Record<string, unknown>>) : {};
}
export const CFS_BUILDING_SHEET: CalcSheetTemplateRow = { id: CFS_BUILDING_SHEET_ID, label: "Steel framing chosen together along a gravity path", discipline: "structure", subjectKinds: ["component"], build: buildingSheet };

/** It reads the path and every steel set on it. */
export const CFS_BUILDING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CFS_BUILDING_SHEET_ID,
  collect(elements, id, out) {
    const path = elements[id];
    if (!path || !isGravityTransfer(path)) return false;
    out.add(path.id);
    const add = (ids: readonly string[] | undefined) => { for (const x of ids ?? []) { const el = elements[x]; if (el) out.add(el.id); } };
    add(gravityTransferOf(elements, path)?.dependsOn);
    for (const { set } of cfsSetsOnPath(elements, path)) { const el = elements[set]; if (el) { out.add(el.id); add((cfsDeckKind(el) ? cfsDeckOf(elements, el) : cfsWallOf(elements, el))?.dependsOn); } }
    return true;
  },
  couldRead: (elements, id, candidate) => isGravityTransfer(elements[id]) && (TRANSFER_SUPPORT_KINDS.includes(candidate.kind) || ["opening", "component", "determination"].includes(candidate.kind)),
};
