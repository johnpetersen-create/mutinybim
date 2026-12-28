import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { checkRun } from "../../../packages/bim-bench/src/check-run";
import type { RunSummary } from "../../../packages/bim-bench/src/run-one";

/** An independent, opt-in adapter. It checks outcome facts, not an agent or call sequence. */
const cases = ["CK-01", "SH-04"] as const;
const controls = ["reference", "noop", "echo"] as const;
type Case = (typeof cases)[number];
type Control = (typeof controls)[number];
type Kind<K> = Extract<BimElement, { kind: K }>;
type Facts = Readonly<Record<string, boolean>>;
const gfciType = "builtin:gfci-receptacle@1";

function unique<K extends BimElement["kind"]>(model: ModelState, kind: K, where: (record: Kind<K>) => boolean): Kind<K> | undefined {
  const found = Object.values(model.elements).filter((e): e is Kind<K> => e.kind === kind).filter(where);
  return found.length === 1 ? found[0] : undefined;
}

function except(record: object, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !fields.includes(key)));
}

function intact(before: BimElement | undefined, after: BimElement | undefined, ...allowedFields: string[]): boolean {
  const omitted = ["version", "authoredRev", ...allowedFields];
  return before !== undefined && after !== undefined && isDeepStrictEqual(except(before, omitted), except(after, omitted));
}

function envelope(before: ModelState, after: ModelState, edited: ReadonlySet<string>, added: (record: BimElement) => boolean): Facts {
  return {
    model: before.modelId === after.modelId && after.revision > before.revision,
    settings_and_connections: isDeepStrictEqual(before.settings, after.settings) && isDeepStrictEqual(before.connections, after.connections),
    no_unrelated_changes: Object.entries(before.elements).every(([id, record]) => edited.has(id) || intact(record, after.elements[id])),
    no_unexpected_additions: Object.values(after.elements).every((record) => before.elements[record.id] !== undefined || added(record)),
    no_removals: Object.keys(before.elements).every((id) => after.elements[id] !== undefined),
  };
}

function receptacle(before: ModelState, after: ModelState): Facts {
  const room = unique(before, "room", (e) => e.name === "Bedroom");
  const panel = unique(before, "part", (e) => e.mark === "LP-1");
  const bedroom = unique(before, "service_link", (e) => e.description === "Bedroom receptacles" && e.source.elementId === panel?.id);
  const part = unique(after, "part", (e) => e.typeId === gfciType && before.elements[e.id] === undefined);
  const changed = bedroom && after.elements[bedroom.id];
  assert(room && bedroom && panel, "CK-01 starting fixture no longer has the named room, circuit and panel");
  assert.equal(bedroom.members.length, 5);
  assert(room.outline.length >= 3);
  const westMm = Math.min(...room.outline.map((p) => p.x));
  const northMm = Math.max(...room.outline.map((p) => p.y));
  const near = (a: number, b: number, tol: number) => Number.isFinite(a) && Math.abs(a - b) <= tol;
  const existingMembers = changed?.kind === "service_link" ? changed.members.filter((m) => m.elementId !== part?.id) : [];
  const newMembers = changed?.kind === "service_link" ? changed.members.filter((m) => m.elementId === part?.id) : [];
  const allCircuitMemberships = part && Object.values(after.elements).flatMap((record) => record.kind === "service_link"
    ? record.members.filter((m) => m.elementId === part.id).map(() => record.id) : []);
  return {
    ...envelope(before, after, new Set([bedroom.id]), (e) => e.id === part?.id || e.kind === "part_type" && e.id === gfciType),
    one_new_gfci: part !== undefined && after.elements[gfciType]?.kind === "part_type",
    north_wall_and_height: part !== undefined && near(part.position.x - westMm, convert(7, "ft", "mm"), convert(0.5, "ft", "mm"))
      && part.position.y <= northMm && part.position.y >= northMm - convert(1, "ft", "mm")
      && near(part.offsetMm ?? NaN, convert(18, "in", "mm"), 15),
    exactly_on_bedroom_circuit: part !== undefined && isDeepStrictEqual(allCircuitMemberships, [bedroom.id])
      && isDeepStrictEqual(newMembers, [{ elementId: part.id, connector: "power" }]) && part.served?.power === bedroom.id,
    other_circuit_fields_and_members_preserved: intact(bedroom, changed, "members")
      && isDeepStrictEqual(new Set(bedroom.members.map((m) => JSON.stringify(m))), new Set(existingMembers.map((m) => JSON.stringify(m))))
      && existingMembers.length === bedroom.members.length,
  };
}

function redlines(before: ModelState, after: ModelState): Facts {
  const sheet = unique(before, "sheet", (e) => e.number === "E-601");
  const panel = unique(before, "part", (e) => e.mark === "LP-1");
  const circuit = unique(before, "service_link", (e) => e.source.elementId === panel?.id && isDeepStrictEqual(e.source.positions, [3]));
  assert(sheet && panel && circuit, "SH-04 starting fixture no longer has E-601 and the named panel circuit");
  const markups = Object.values(before.elements).filter((r): r is Kind<"drawing_item"> =>
    r.kind === "drawing_item" && r.shape === "markup" && r.ownerId === sheet.id);
  assert.equal(markups.length, 2);
  assert(markups.every((r) => r.markup?.status === "open"));
  const afterSheet = after.elements[sheet.id];
  const afterCircuit = after.elements[circuit.id];
  // The retitle command may materialize an initially absent empty fields bag.
  const sheetProps = (props: typeof sheet.props) => ({ ...props, fields: props?.fields ?? {} });
  return {
    ...envelope(before, after, new Set([sheet.id, circuit.id, ...markups.map((m) => m.id)]), () => false),
    sheet_retitled: afterSheet?.kind === "sheet" && afterSheet.title === "PANEL SCHEDULE - LP-1"
      && intact(sheet, afterSheet, "title", "props") && isDeepStrictEqual(sheetProps(sheet.props), sheetProps(afterSheet.props)),
    circuit_retitled: afterCircuit?.kind === "service_link" && afterCircuit.description === "LIVING RM RECEPTS" && intact(circuit, afterCircuit, "description"),
    original_redlines_addressed_with_notes: markups.every((original) => {
      const current = after.elements[original.id];
      if (current?.kind !== "drawing_item" || !current.markup || !original.markup) return false;
      return current.markup.status === "addressed" && Boolean(current.markup.addressedNote?.trim())
        && intact(original, current, "markup")
        && isDeepStrictEqual(except(original.markup, ["status", "addressedNote"]), except(current.markup, ["status", "addressedNote"]));
    }),
  };
}

function assess(which: Case, before: ModelState, after: ModelState): string[] {
  return Object.entries(which === "CK-01" ? receptacle(before, after) : redlines(before, after))
    .filter(([, passes]) => !passes).map(([fact]) => fact);
}

function demandFailure(which: Case, before: ModelState, after: ModelState, check: string): string[] {
  const failed = assess(which, before, after);
  assert(failed.includes(check), `${which} incorrect state should fail ${check}, saw ${failed.join(", ") || "pass"}`);
  return failed;
}

function wrongEndStates(which: Case, before: ModelState, after: ModelState): Record<string, string[]> {
  const edited = (changes: Readonly<Record<string, BimElement>>): ModelState => ({ ...after, elements: { ...after.elements, ...changes } });
  if (which === "CK-01") {
    const part = unique(after, "part", (e) => e.typeId === gfciType);
    const bedroom = unique(before, "service_link", (e) => e.description === "Bedroom receptacles");
    const living = unique(after, "service_link", (e) => e.description === "Living room receptacles");
    assert(part && bedroom && living);
    const wrongCircuit = edited({ [part.id]: { ...part, served: { power: living.id } }, [bedroom.id]: bedroom,
      [living.id]: { ...living, members: [...living.members, { elementId: part.id, connector: "power" }] } });
    return {
      placed_but_not_circuited: demandFailure(which, before, edited({ [part.id]: { ...part, served: {} }, [bedroom.id]: bedroom }), "exactly_on_bedroom_circuit"),
      wrong_circuit: demandFailure(which, before, wrongCircuit, "exactly_on_bedroom_circuit"),
      correct_circuit_wrong_height: demandFailure(which, before, edited({ [part.id]: { ...part, offsetMm: 0 } }), "north_wall_and_height"),
    };
  }
  const sheet = unique(before, "sheet", (e) => e.number === "E-601");
  const circuit = unique(before, "service_link", (e) => e.description === "Living room receptacles");
  const unaffected = unique(after, "sheet", (e) => e.number === "E-101");
  assert(sheet && circuit && unaffected);
  const markups = Object.fromEntries(Object.values(before.elements).filter((r) => r.kind === "drawing_item" && r.shape === "markup").map((r) => [r.id, r]));
  return {
    yellow_but_not_changed: demandFailure(which, before, edited({ [sheet.id]: sheet, [circuit.id]: circuit }), "sheet_retitled"),
    edits_made_but_redlines_open: demandFailure(which, before, edited(markups), "original_redlines_addressed_with_notes"),
    expected_edits_plus_unrelated_sheet_change: demandFailure(which, before, edited({ [unaffected.id]: { ...unaffected, title: "Unexpected edit" } }), "no_unrelated_changes"),
  };
}

interface Manifest {
  agent_name: string; agent_builtin: boolean; approve: string; repeat: number; selected: string[];
  repo_commit: string; request_set_sha256: string;
  versions: { repo_dirty: boolean; node: string };
}
const json = <T,>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

function readControl(root: string, control: Control, which: Case) {
  const run = join(root, control);
  const folder = join(run, which, "1");
  const manifest = json<Manifest>(join(run, "manifest.json"));
  const summary = json<RunSummary>(join(folder, "summary.json"));
  assert.equal(manifest.agent_name, control);
  assert.equal(manifest.agent_builtin, true);
  assert.equal(manifest.approve, "auto");
  assert.equal(manifest.repeat, 1);
  assert.deepEqual([...manifest.selected].sort(), [...cases].sort());
  assert.equal(manifest.versions.repo_dirty, false);
  assert.match(manifest.repo_commit, /^[a-f0-9]{40}$/);
  assert.match(manifest.request_set_sha256, /^[a-f0-9]{64}$/);
  assert.equal(summary.request_id, which);
  assert.equal(summary.rep, 1);
  assert.equal(summary.request.model, "electrical-room");
  assert.equal(summary.attribution, "agent");
  assert.equal(summary.agent_exit?.code, 0);
  const name = which === "CK-01" ? "electrical-room.model.json" : "electrical-room+setup-SH-04.model.json";
  const before = json<ModelState>(join(run, "_models", name));
  const after = json<ModelState>(join(folder, "model-after.json"));
  assert.equal(before.modelId, "electrical-room");
  assert.equal(after.modelId, before.modelId);
  assert.equal(before.revision, summary.model.diff?.revision[0]);
  assert.equal(after.revision, summary.model.diff?.revision[1]);
  return { manifest, summary, before, after, diagnostics: checkRun(run, folder, { requests: null, requestsLabel: null }) };
}

const [root, ...extra] = process.argv.slice(2);
if (!root || extra.length > 0) {
  console.error("Usage: node --import tsx tools/formal-verification/benchmarks/mutinybench-outcomes.mts <run-root>");
  process.exitCode = 2;
} else {
  const outcomes = cases.map((which) => {
    const reference = readControl(root, "reference", which);
    assert.deepEqual(assess(which, reference.before, reference.after), [], `${which} reference outcome`);
    assert.equal(reference.summary.flags.applied, true);
    assert.equal(reference.diagnostics?.verdict, "pass");
    const negative = controls.filter((control) => control !== "reference").map((control) => {
      const trial = readControl(root, control, which);
      assert.equal(trial.manifest.repo_commit, reference.manifest.repo_commit);
      assert.equal(trial.manifest.request_set_sha256, reference.manifest.request_set_sha256);
      assert.equal(trial.manifest.versions.node, reference.manifest.versions.node);
      assert.deepEqual(trial.before, reference.before, "controls must start from the same model");
      assert.deepEqual(trial.after, trial.before, "control unexpectedly changed the model");
      assert.equal(trial.summary.mcp.tool_calls, 0);
      assert.equal(trial.summary.reply.text.length > 0, control === "echo");
      assert.equal(trial.diagnostics?.verdict, "fail");
      return { control, failed: demandFailure(which, trial.before, trial.after, which === "CK-01" ? "one_new_gfci" : "sheet_retitled") };
    });
    return { which, reference: "passed", diagnostic: reference.diagnostics?.counts,
      repo_commit: reference.manifest.repo_commit, request_set_sha256: reference.manifest.request_set_sha256,
      negative, mutated: wrongEndStates(which, reference.before, reference.after) };
  });
  console.log(JSON.stringify({ kind: "scoped MutinyBench outcome oracle", outcomes }, null, 2));
}
