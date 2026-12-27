import { ifgcEdition } from "@permitzip/bim-calc";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { sizeGasSystem } from "@permitzip/bim-pack-plumbing";
import type { CheckItem, ModelInput, ModelView, RunFacts } from "./check";
import { stableJson } from "./fingerprint";

export { V34_PROFILE } from "./reps";

type Row = ModelView["elements"][number];
type View = (model: ModelInput) => ModelView;
type Context = { readonly base: ModelView; readonly after: ModelView; readonly facts: RunFacts; readonly view: View };

function check(id: string, text: string, problems: readonly string[], status = problems.length === 0 ? "pass" as const : "fail" as const): CheckItem {
  return { id: `v34.${id}`, group: "positive", on: "final_model", text, status, reason: problems.join(". "), required: true };
}

const isRun = (row: Row | undefined): row is Row => row?.kind === "run_segment" || row?.kind === "run_fitting";
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const idOf = (value: unknown) => typeof value === "string" ? value : String(record(value).elementId ?? "");
const linkOf = (row: Row, port: string) => idOf(record(row.links)[port]);

function savedModel(input: ModelInput | null): ModelState | null {
  const row = record(input);
  return typeof row.modelId === "string" && typeof row.revision === "number" &&
    row.settings && typeof row.settings === "object" && row.elements && typeof row.elements === "object" &&
    !Array.isArray(row.elements) && Array.isArray(row.connections) ? input as ModelState : null;
}

let benchmarkPacks: PackSet | undefined;

/** Use the product calculator on whole saved models, never an agent's own reported answer or a preview. */
function gasErrors({ facts, after }: Context): CheckItem {
  const text = "Saved gas load is 849 MBH ±5, with no new gas errors";
  const id = "no_new_gas_errors";
  const before = savedModel(facts.base);
  const next = savedModel(facts.after);
  if (!before || !next) return { ...check(id, text, ["need both saved model snapshots"]), status: "unchecked" };
  try {
    const code = ifgcEdition("2021");
    const [prior, saved] = withPackSet(benchmarkPacks ??= PackSet.create(FIRST_PARTY_ADDONS), () =>
      [sizeGasSystem(before, "gas-1", code), sizeGasSystem(next, "gas-1", code)] as const);
    if (!prior.ok || !saved.ok) {
      return check(id, text, [...(prior.ok ? [] : [prior.reason]), ...(saved.ok ? [] : [saved.reason])]);
    }
    const errorKey = (finding: { readonly code: string; readonly elementId: string | null; readonly zoneId: string | null }) =>
      stableJson([finding.code, finding.elementId, finding.zoneId]);
    const old = new Set(prior.sizing.findings.filter((f) => f.severity === "error").map(errorKey));
    const fresh = saved.sizing.findings.filter((f) => f.severity === "error" && !old.has(errorKey(f)));
    const load = saved.sizing.totalMbh;
    return check(id, text, [
      ...(!Number.isFinite(load) || Math.abs(load - 849) > 5 ? [`saved load ${load} MBH`] : []),
      ...fresh.map((f) => {
        const subject = f.elementId ? after.byId.get(f.elementId)?.mark ?? f.elementId : f.zoneId;
        return `new ${f.code}${subject ? ` (${subject})` : ""}`;
      }),
    ]);
  } catch (error) {
    return { ...check(id, text, [`could not inspect the saved gas calculation: ${error instanceof Error ? error.message : String(error)}`]), status: "unchecked" };
  }
}

function connectedBranchOnly({ facts, after, view }: Context): CheckItem {
  const text = "New runs belong to GR-2, and any fourth fitting is a size transition directly at the appliance";
  const id = "connected_branch_only";
  const { diff } = facts;
  if (!facts.after || !diff) return { ...check(id, text, ["need the saved model and its base diff"]), status: "unchecked" };
  const runs = diff.added.map((entry) => after.byId.get(entry.id)).filter(isRun);
  const ranges = after.elements.filter((row) => row.kind === "part" && row.mark === "GR-2");
  const range = ranges[0];
  const problems: string[] = [];
  if (ranges.length !== 1 || !range || !linkOf(range, "g")) problems.push("no single connected GR-2");
  if (diff.settings_changed || diff.connections_changed) problems.push("non-branch model data changed");
  if (runs.some((row) => row.systemId !== "gas-1")) problems.push("a new run is not on gas-1");
  if (range) {
    const rangeId = String(range.id);
    const branch = [range, ...runs];
    const reached = view({ elements: branch }).reachable(rangeId);
    const loose = runs.filter((row) => !reached.has(String(row.id)));
    if (loose.length) problems.push(`${loose.length} new runs are not on the new appliance branch`);
    const changedElsewhere = diff.changed.filter((entry) => {
      const row = after.byId.get(entry.id);
      return !isRun(row) || !view({ elements: [...branch, row] }).reachable(rangeId).has(entry.id);
    });
    if (changedElsewhere.length) problems.push(`${changedElsewhere.length} existing records changed outside the branch attachment`);
    const fittings = runs.filter((row) => row.kind === "run_fitting");
    if (fittings.length > 3) {
      const transitions = fittings.filter((row) => row.fittingType === "transition");
      const transition = transitions[0];
      const ports = transition?.ports;
      const sizes = Array.isArray(ports) ? ports.map((port: unknown) => record(record(port).size).nominalMm) : [];
      const [a, b] = sizes;
      if (fittings.length !== 4 || transitions.length !== 1 || transition?.id !== linkOf(range, "g") || sizes.length !== 2 ||
        typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) < 0.1) {
        problems.push("the fourth fitting is not a size transition at GR-2");
      }
    }
  }
  return check(id, text, problems);
}

function fixtureWasteOnly({ facts, base, after }: Context): CheckItem {
  const text = "Only the sanitary waste link and branch changed";
  const id = "fixture_waste_only";
  const { diff } = facts;
  if (!facts.base || !facts.after || !diff) return { ...check(id, text, ["need both saved model snapshots"]), status: "unchecked" };
  const old = base.elements.filter((row) => row.kind === "part" && row.mark === "L-2C");
  const current = after.elements.filter((row) => row.kind === "part" && row.mark === "L-2C");
  const [before] = old;
  const [fixture] = current;
  const problems: string[] = [];
  if (!before || !fixture || old.length !== 1 || current.length !== 1 || before.id !== fixture.id) {
    problems.push("L-2C was removed, replaced or duplicated");
  } else {
    const { w: previousWaste, ...previousOtherLinks } = record(before.links);
    const { w: waste, ...otherLinks } = record(fixture.links);
    if (previousWaste || !waste || after.byId.get(idOf(waste))?.systemId !== "san-1") problems.push("the previously open waste was not connected to san-1");
    if (stableJson(previousOtherLinks) !== stableJson(otherLinks)) problems.push("the vent or another non-waste fixture link changed");
    const fields = ["version", "authoredRev", "links"];
    if (stableJson(before, fields) !== stableJson(fixture, fields)) problems.push("other L-2C fields changed");
  }
  if (diff.settings_changed || diff.connections_changed) problems.push("non-branch model data changed");
  const otherRuns = [...diff.added, ...diff.changed].filter(({ id: at }) => {
    const row = after.byId.get(at);
    return isRun(row) && row.systemId !== "san-1";
  });
  if (otherRuns.length) problems.push(`${otherRuns.length} run records changed outside san-1`);
  return check(id, text, problems);
}

/** Closed, versioned checks. Loading a request file never executes code from that file. */
export function v34Checks(context: Context): CheckItem[] {
  switch (context.facts.request.id) {
    case "RJ-21": return [gasErrors(context), connectedBranchOnly(context)];
    case "FR-12": return [fixtureWasteOnly(context)];
    default: return [{ ...check("unsupported_case", "Known v3.4 case", ["this profile does not define the requested case"]), status: "unchecked" }];
  }
}
