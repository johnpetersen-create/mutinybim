// SPDX-License-Identifier: Apache-2.0
import { formScheduleSupport as forms, type FormScheduleDef, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { z } from "zod";
import { liveBalance, printed, requireColumns, verifyIds, wetSubjects, widestDigest, widestRevision } from "./fp-balanced";
import { caseDelta, compareWetCases, partsOfType, withMinimums } from "./fp-cases";
import { formUnits } from "./fp-form-units";
import { complete, readTree, snapshotDigestSchema, snapshotRequest } from "./fp-schedule";

const MAX_CASES = 12;

const request = z.strictObject({
  systemId: z.string().min(1),
  cases: z.array(z.strictObject({
    label: z.string().trim().min(1).max(100),
    minimums: z.array(z.strictObject({ typeId: z.string().min(1), minimumPsi: z.number().positive() })).min(1),
  })).min(1).max(MAX_CASES),
  snapshotDigest: snapshotDigestSchema.optional(),
});

export const FP_COMPARE_CASES = {
  id: "fire_protection.compare_cases",
  label: "Compare a wet sprinkler tree with up to " + MAX_CASES + " unsaved cases. Pass systemId and cases of { label, minimums: [{ typeId, minimumPsi }] }, and optionally the snapshotDigest of an earlier answer to refuse a model that has changed. The first row is the model as it is. Each row has its own full study and digest, and the change from the first. A case that can't be built or solved is a refused row. An available pressure or margin that is unknown in either stays null. Change per psi is given only when one sprinkler's own type moved and nothing else did; otherwise withheld says why. OUT_OF_RANGE means the step was too small to measure, or the change per psi too large for a number. Saves nothing. No compliance assessment.",
  run(model, input, scope) {
    if (!complete(model, scope)) return { refused: "INCOMPLETE_SCOPE Complete FP scope required" };
    try {
      const parsed = request.safeParse(snapshotRequest(input));
      if (!parsed.success) return { refused: "Invalid case request: " + (parsed.error.issues[0]?.message ?? "check its fields") };
      const { systemId, cases, snapshotDigest } = parsed.data;
      return compareWetCases(model, systemId, cases, snapshotDigest);
    } catch (err) {
      return { refused: err instanceof Error ? err.message : "Invalid hydraulic case" };
    }
  },
} satisfies PackReadDef;

const title = "ONE MORE PSI AT EACH SPRINKLER TYPE / SYNTHETIC WET TREE";
const STEP_PSI = 1;
const MAX_TYPES = 24;

/** The tree as modeled, then again with each sprinkler type's minimum one psi higher. */
function raisedCases(model: ModelState, systemId: string, before: ReturnType<typeof liveBalance>) {
  const types = new Map<string, { minimumPsi: number; outlets: string[] }>();
  for (const h of before.audit.outlets) {
    const type = types.get(h.typeId) ?? { minimumPsi: h.minimumPsi, outlets: [] };
    type.outlets.push(h.id);
    types.set(h.typeId, type);
  }
  if (types.size > MAX_TYPES) throw Error("More than " + MAX_TYPES + " sprinkler types. Choose cases with plumbing.compareWetCases");
  return [...types].map(([typeId, { minimumPsi, outlets }]) => {
    const solved = readTree(withMinimums(model, systemId, [{ typeId, minimumPsi: minimumPsi + STEP_PSI }]), systemId);
    return { typeId, outlets, minimumPsi: minimumPsi + STEP_PSI, solved, delta: caseDelta(before, solved), single: partsOfType(model, typeId) === 1 };
  });
}

export const FP_MINIMUM_CASES: FormScheduleDef = {
  requiresWholeModel: true,
  kind: "fire_protection.minimum_cases", label: "FP minimum pressure cases", boundTo: "wet sprinkler system",
  subjects: wetSubjects,
  template: {
    name: "FP minimum pressure cases", title,
    header: { fields: [], columns: 1 },
    notes: [],
    body: { layout: "rows", columns: [
      { heading: "Type raised", value: "{case}" }, { heading: "Outlets", value: "{outlets}" },
      { heading: "Min psi", value: "{minimum}" }, { heading: "Entry psi", value: "{entry}" },
      { heading: "Change psi", value: "{entry_change}" }, { heading: "Total gpm", value: "{total}" },
      { heading: "Change gpm", value: "{total_change}" }, { heading: "Supply margin psi", value: "{margin}" },
      { heading: "Governs", value: "{governs}" }, { heading: "One sprinkler", value: "{single}" },
    ] },
  },
  evaluate(model, def) {
    try {
      const before = liveBalance(model, def);
      if (!forms.completeModel(model)) throw Error("INCOMPLETE_SCOPE Complete model and connections required");
      const u = formUnits(model);
      requireColumns(def, FP_MINIMUM_CASES.template?.body.columns.map(c => c.value) ?? []);
      const cases = raisedCases(model, before.systemId, before);
      verifyIds([...cases.map(c => c.typeId), ...before.audit.outlets.map(h => h.id)]);
      const answers = (solved: Pick<typeof before, "entryPsi" | "totalGpm" | "audit">) => {
        const margin = solved.audit.supplyCurve?.marginPsi;
        return { entry: printed(u.p(solved.entryPsi), 3), total: printed(u.q(solved.totalGpm), 3),
          margin: margin == null ? "Unknown" : printed(u.p(margin), 3),
          governs: solved.audit.criticalPaths.map(p => p.headId).join(", ") };
      };
      const row = (ids: readonly string[], values: Record<string, string>) => ({ ids, value: (path: string) => values[path] ?? "" });
      const rows = [
        row([before.systemId], { case: "AS MODELED", outlets: String(before.audit.outlets.length), minimum: "-", entry_change: "-", total_change: "-", single: "-", ...answers(before) }),
        ...cases.map(c => row([c.typeId, ...c.outlets], {
          case: c.typeId, outlets: String(c.outlets.length), minimum: printed(u.p(c.minimumPsi), 2),
          entry_change: printed(u.p(c.delta.entryPsi), 3), total_change: printed(u.q(c.delta.totalGpm), 3),
          single: c.single ? "YES" : "NO", ...answers(c.solved) })),
      ];
      const paper = u.columns(def, FP_MINIMUM_CASES);
      const receipt = (revision: number | string, snapshot: string) => "System " + before.systemId + " rev " + revision + ". Snapshot " + snapshot + ". Study only.";
      const snapshot = before.receipt.snapshotDigest.slice(0, 23);
      const notes = [...paper.template.notes,
        { mark: "C", text: "Each row raises one type by " + printed(u.p(STEP_PSI), u.metric ? 3 : 0) + " " + u.pressure + " on an unsaved copy. Change is from the first row." },
        { mark: "T", text: "NO: the type is on more than one sprinkler, so the change is not one sprinkler's." },
        { mark: "D", text: receipt(before.revision, snapshot) }];
      // Any edit to the model moves the receipt, so a sheet comparison reads fixed text in its place.
      const provenance = { [notes.length - 1]: "[D] " + receipt(widestRevision, widestDigest(snapshot)) };
      const form = forms.listForm(model, { ...paper, template: { ...paper.template, notes } }, rows, before.systemId);
      return forms.fitSingleLineList({ ...form, provenance }, paper);
    } catch (err) {
      return forms.empty(def, title, err instanceof Error ? err.message : "Invalid wet tree");
    }
  },
};
