// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  commandIssueMessage, commandSchema, compareElementsToBase, compareToBaseSelectionProblem, executeCommand, withUpgradePolicy,
  type BimElement, type CompareToBaseInterface, type CompareToBaseResult, type ModelState,
} from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";

/**
 * Design options against the base they start from, as a live calculation
 * block (#2353, Showcase G-978). A placed sheet can't open a model server's
 * branches while it draws, so each option here is the model as it stands
 * with that option's edits worked on it, the same commands a branch would
 * save. Each time the sheet draws, the base is the model as it is now and
 * every option is worked again: edit a reviewed element or undo that and the
 * table follows. The comparison is the kernel's `compareElementsToBase`, the
 * one `branches.compareToBase` runs on saved branch revisions.
 *
 * Block options (flat strings): `option1` … `option4`, each a JSON
 * `{ id, title, commands }`; `ids`, the element ids to review, comma
 * separated, or `idsJson` for exact stored ids; `interfaces`, a JSON list of `{ id, label, elementIds }`.
 * Anything it can't read is named under "Not read", never dropped.
 */

export const OPTION_VS_BASE_SHEET_ID = "architecture.option_vs_base";
export const OPTION_VS_BASE_KEYS = ["option1", "option2", "option3", "option4"] as const;
const KNOWN_KEYS = new Set<string>([...OPTION_VS_BASE_KEYS, "ids", "idsJson", "interfaces"]);
const MAX_COMMANDS = 20;

/** One option as a block stores it. */
export interface OptionVsBaseOption {
  readonly id: string;
  readonly title: string;
  /** Edits worked on the model as it stands, in order (at most 20). */
  readonly commands: readonly unknown[];
}

/** A block's flat options for these options, ids and interface groups. */
export function optionVsBaseSheetOptions(options: readonly OptionVsBaseOption[], ids: readonly string[], interfaces: readonly CompareToBaseInterface[] = []): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  const put = (key: string, value: string) => {
    if (value.length <= CALC_OPTION_LENGTH) out[key] = value;
    else Object.assign(out, optionPieces(key + "_", value));
  };
  options.forEach((option, i) => put(`option${i + 1}`, JSON.stringify(option)));
  put("idsJson", JSON.stringify(ids));
  if (interfaces.length) put("interfaces", JSON.stringify(interfaces));
  return out;
}

const cell = (text: string): string => text.replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();
const list = (ids: readonly string[]): string => (ids.length ? ids.join(", ") : "none");

/** How a reviewed element reads on the print: its id with its mark, number or name as the model has it now. */
function labelOf(el: BimElement | undefined): string {
  if (!el) return "not in the model";
  const words = ["mark", "number", "name"].map((k): unknown => Reflect.get(el, k)).filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return cell(`${el.kind}${words.length ? ` ${[...new Set(words)].join(" ")}` : ""}`);
}

type Worked = { readonly option: OptionVsBaseOption; readonly result?: CompareToBaseResult; readonly why?: string };

function workOption(model: ModelState, option: OptionVsBaseOption, ids: readonly string[], interfaces: readonly CompareToBaseInterface[]): Worked {
  let state = model;
  for (const [i, raw] of option.commands.entries()) {
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) return { option, why: `edit ${i + 1}: ${cell(commandIssueMessage(parsed.error, raw))}` };
    const edit = parsed.data;
    if (edit.type === "edit_space" && Object.keys(edit).every((key) => ["type", "spaceId", "name"].includes(key))) {
      const current = state.elements[edit.spaceId];
      if (current?.kind === "space" && edit.name !== undefined && current.name === edit.name) continue;
    }
    // Worked as a current model server would store it: a record an edit brings up to date reads as it would be saved.
    const ran = withUpgradePolicy(() => true, () => executeCommand(state, parsed.data));
    if (!ran.ok) return { option, why: `edit ${i + 1} (${parsed.data.type}): ${ran.error.code}` };
    state = ran.model;
  }
  const side = (m: ModelState) => Object.fromEntries(ids.map((id) => [id, Object.hasOwn(m.elements, id) ? m.elements[id] ?? null : null]));
  return { option, result: compareElementsToBase(side(model), side(state), ids, interfaces) };
}

function readOptions(options: Readonly<Record<string, unknown>> | undefined) {
  const o = { ...options };
  for (const key of KNOWN_KEYS) {
    const prefix = key + "_";
    const pieces = readOptionPieces(o, prefix);
    if (pieces === null) continue;
    if (typeof pieces !== "string") return { refused: pieces.refused };
    if (Object.hasOwn(o, key)) return { refused: `Give ${key} either whole or in pieces, not both.` };
    for (const name of Object.keys(o)) if (name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length))) delete o[name];
    o[key] = pieces;
  }
  const unread: [string, string][] = [];
  for (const key of Object.keys(o).sort()) if (!KNOWN_KEYS.has(key)) unread.push([key, `not an option: use ${[...KNOWN_KEYS].join(", ")}`]);
  let ids = typeof o.ids === "string" ? [...new Set(o.ids.split(",").map((s) => s.trim()).filter(Boolean))] : [];
  if (o.idsJson !== undefined) {
    if (o.ids !== undefined) return { refused: "Give either ids or idsJson, not both." };
    try {
      ids = z.array(z.string()).parse(typeof o.idsJson === "string" ? JSON.parse(o.idsJson) : null);
    } catch {
      return { refused: "Give idsJson as a JSON list of element ids." };
    }
  }
  let interfaces: CompareToBaseInterface[] = [];
  if (o.interfaces !== undefined) {
    try {
      const parsed: unknown = typeof o.interfaces === "string" ? JSON.parse(o.interfaces) : undefined;
      if (!Array.isArray(parsed)) throw new Error("give a JSON list of { id, label, elementIds }");
      interfaces = z.array(z.object({ id: z.string(), label: z.string(), elementIds: z.array(z.string()) }).strict()).parse(parsed);
    } catch (err) {
      unread.push(["interfaces", err instanceof Error ? err.message : String(err)]);
    }
  }
  const chosen: OptionVsBaseOption[] = [];
  for (const key of OPTION_VS_BASE_KEYS) {
    const raw = o[key];
    if (raw === undefined) continue;
    try {
      const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : undefined;
      const opt = z.object({ id: z.string(), title: z.string(), commands: z.array(z.unknown()) }).strict().parse(parsed);
      if (!opt || typeof opt.id !== "string" || !opt.id.trim() || typeof opt.title !== "string" || !opt.title.trim() || !Array.isArray(opt.commands)) {
        throw new Error("give { id, title, commands } as JSON text");
      }
      if (opt.commands.length > MAX_COMMANDS) throw new Error(`at most ${MAX_COMMANDS} edits`);
      if (chosen.some((c) => c.id === opt.id)) throw new Error(`option id ${opt.id} is used twice`);
      chosen.push({ id: opt.id, title: opt.title, commands: opt.commands });
    } catch (err) {
      unread.push([key, err instanceof Error ? err.message : String(err)]);
    }
  }
  return { ids, interfaces, chosen, unread };
}

/** The sheet spec, or the reason it can't be drawn. */
export function optionVsBaseSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = readOptions(request.options);
  if (parsed.refused !== undefined) return { refused: parsed.refused };
  const { ids, interfaces, chosen, unread } = parsed;
  const problem = compareToBaseSelectionProblem(ids, interfaces);
  if (problem) return { refused: problem };
  if (!chosen.length) return { refused: `Give at least one option (${OPTION_VS_BASE_KEYS.join(", ")}) as { id, title, commands }.` };
  const worked = chosen.map((option) => workOption(model, option, ids, interfaces));
  const titles = worked.map((w) => cell(w.option.title));
  const elementState = (w: Worked, id: string): string => {
    const r = w.result;
    if (!r) return "not compared";
    if (r.added.includes(id)) return "added";
    if (r.removed.includes(id)) return "removed";
    const changed = r.changed.find((c) => c.id === id);
    if (changed) return `changed: ${changed.categories.join(", ")}`;
    const unresolved = r.unresolved.find((u) => u.id === id);
    if (unresolved) return `not compared: ${unresolved.reason.replace(/_/g, " ")}`;
    return "unchanged";
  };
  return {
    template: OPTION_VS_BASE_SHEET_ID,
    title: "Design options against their base",
    inputs: [{ key: "options", label: "Options compared", unit: "1", bind: { from: "typed", value: worked.filter((w) => w.result).length }, basis: "from the block's options" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Base", note: "The model as it stands each time the sheet draws. Each option is that model with its own edits worked on it." },
      { section: "Saved branches", note: "branches.compareToBase compares option branches with the saved revision they were branched from, the same way." },
    ],
    sections: [
      {
        title: "What each option changes",
        headers: ["Option", "Added", "Removed", "Changed", "Not compared"],
        rows: worked.map((w, i) => w.result
          ? [titles[i] ?? w.option.title, list(w.result.added), list(w.result.removed), cell(w.result.changed.map((c) => `${c.id} (${c.categories.join(", ")})`).join("; ") || "none"),
            list(w.result.unresolved.map((u) => u.id))]
          : [titles[i] ?? w.option.title, "—", "—", "—", cell(w.why ?? "not compared")]),
      },
      { title: "Reviewed elements", headers: ["Element", "In the model now", ...titles], rows: ids.map((id) => [id, labelOf(model.elements[id]), ...worked.map((w) => elementState(w, id))]) },
      ...(interfaces.length ? [{
        title: "Interface groups each option touches",
        headers: ["Group", "Members", ...titles],
        rows: interfaces.map((g) => [cell(g.label), list(g.elementIds), ...worked.map((w) => {
          const r = w.result?.interfaces.find((x) => x.id === g.id);
          return !r ? "not compared" : r.state === "changed" ? `touched: ${list(r.changedIds)}` : r.state === "unresolved" ? `unresolved: ${list(r.unresolvedIds)}` : "untouched";
        })]),
      }] : []),
      { title: "Not read", headers: ["Option", "Why"], rows: unread.length ? unread.map(([k, why]) => [k, cell(why)]) : [["(none)", "every block option was read"]] },
    ],
    result: { key: "options", label: "Options compared" },
  };
}

export const OPTION_VS_BASE_SHEET: CalcSheetTemplateRow = {
  id: OPTION_VS_BASE_SHEET_ID,
  label: "Design options against their base",
  discipline: "architecture",
  // The edits can read and change any element, so the block redraws on any change.
  readsWholeModel: true,
  build: (model, request) => optionVsBaseSheetSpec(model, request),
};
