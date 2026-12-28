/**
 * @jest-environment node
 *
 * #2261: the finding ledger read for some elements, the findings joined to
 * an element's coordination trace, and the reverse lookup from a question or
 * determination. A finding with no decision reads open; an accepted or
 * deferred one names who decided, when and why; a decision taken back reads
 * open again with a `retracted` field; a decision on an older check version
 * reads as such. A decision's reason that cites an RFI by number links it
 * (whole word only), as does a typed link, and a determination linked to a
 * cited question answers it. Unreadable decisions are counted, not dropped.
 */
import { asElementId, blockFieldChoices, asRevision, DEFAULT_SETTINGS, executeCommand, renderFieldBlock, withUpgradePolicy, type BimElement, type Command, type FindingRef, type ModelState } from "../src";
import { coordinationTraceWithFindings, decisionReach, findingIdSubjects, findingTrace, namesWord } from "../src/findings/api";
import { dispositionRecord } from "../src/findings/record";
import { readSignedDispositions, signedDispositionsSection } from "../src/findings/signed";
import { RECORD_FIELD_PATHS } from "../src/fields/records";

const actor = { actorId: "k-example", actor: { id: "k-example", name: "K. Example", kind: "human" as const } };
const FT = 304.8;

function level(id: string, elevationMm: number): BimElement {
  return { id, version: 1, authoredRev: {}, kind: "level", name: id, elevationMm } as unknown as BimElement;
}

function run(m: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of commands) {
      const r = executeCommand(cur, c, actor);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: asRevision(cur.revision + 1) };
    }
    return cur;
  });
}

const column = (id: string, x: number): Command => ({
  type: "create_element", elementId: id, levelId: "L1", kind: "column", classId: "struct.column", material: "steel",
  placement: { kind: "point", position: { x: x * FT, y: 0 } }, size: { widthMm: FT, depthMm: FT, heightMm: 10 * FT },
} as Command);

const CLASH_AB = "lint_rule:clash-hard:col-a|col-b";
const CLASH_CD = "lint_rule:clash-hard:col-c|col-d";
const ref = (id: string, version = "1"): FindingRef => {
  const local = id.slice("lint_rule:".length);
  const rule = local.split(":")[0] as string;
  return { id, source: { kind: "lint_rule", id: rule, version }, severity: "blocking", subjects: local.slice(rule.length + 1).split("|"), lineageId: "main", revision: asRevision(1), words: `${rule} between them` };
};
const decide = (findingId: string, action: string, reason: string, at: string, extra: Record<string, string> = {}): Command =>
  ({ type: "record_finding_disposition", findingId, sourceVersion: "1", action, reason, at, ...extra }) as Command;

function base(): ModelState {
  const m: ModelState = { modelId: "ft", revision: asRevision(1), elements: { L1: level("L1", 0), L2: level("L2", 10 * FT) }, connections: [], settings: DEFAULT_SETTINGS };
  return run(m, [
    column("col-a", 0), column("col-b", 1), column("col-c", 10), column("col-d", 11), column("col-e", 20),
    { type: "add_question", questions: [
      { questionId: "q-1", number: "Q-1", text: "Can column A move?", askOf: "Structural", anchor: { elementIds: ["col-a"] } },
      { questionId: "q-12", number: "Q-12", text: "Can column B move?", askOf: "Structural", anchor: { elementIds: ["col-b"] } },
    ] } as Command,
    { type: "record_determination", determinationId: "det-1", subject: { kind: "element", id: "col-b" }, key: "struct.move_b", value: "stays", title: "Column B stays", reasoning: "It carries the transfer beam.", decidedBy: "R. Example", decidedAt: "2026-11-03T10:00:00.000Z", confidence: "high" } as Command,
    { type: "link_records", recordId: "det-1", link: { target: { kind: "question", id: "q-12" }, relation: "decided_from" } } as Command,
  ]);
}

describe("finding trace (#2261)", () => {
  it("reads a finding with no decision as open, with no decision and no links", () => {
    const m = base();
    const t = findingTrace(m, { elementIds: ["col-c"], sources: [], findings: [ref(CLASH_CD)], givenSources: ["lint_rule"] });
    expect(t.entries).toEqual([expect.objectContaining({ findingId: CLASH_CD, found: true, standing: "open", standingWords: "Open", decision: null, retracted: null, links: { questions: [], determinations: [] }, subjects: ["col-c", "col-d"] })]);
    expect(t.sourcesRead).toEqual(["lint_rule"]);
    expect(t.missingElementIds).toEqual([]);
  });

  it("an accepted clash names who decided, when and why, and the RFI its reason cites (whole word: Q-12, not Q-1)", () => {
    const m = run(base(), [decide(CLASH_AB, "accepted_known", "Known: column B stays as answered in Q-12.", "2026-11-04T15:00:00.000Z")]);
    const [e] = findingTrace(m, { elementIds: ["col-a"], sources: [], findings: [ref(CLASH_AB)], givenSources: ["lint_rule"] }).entries;
    expect(e).toMatchObject({ standing: "accepted_known", standingWords: "Accepted", decision: { action: "accepted_known", decidedBy: "K. Example", decidedAt: "2026-11-04T15:00:00.000Z", reason: "Known: column B stays as answered in Q-12.", sourceVersion: "1", inherited: false, lineageId: "main" }, retracted: null });
    expect(e?.links.questions).toEqual([{ kind: "question", id: "q-12", label: "Q-12", status: "open", how: "cited" }]);
    expect(e?.links.determinations).toEqual([{ kind: "determination", id: "det-1", label: "Column B stays", status: "recorded", how: "answers" }]);
  });

  it("a deferred clash reads deferred with its decision", () => {
    const m = run(base(), [decide(CLASH_AB, "deferred_to_stage", "Resolve when the framing is detailed.", "2026-11-05T09:00:00.000Z", { untilStage: "construction-documents" })]);
    const [e] = findingTrace(m, { elementIds: ["col-b"], sources: [], findings: [ref(CLASH_AB)], givenSources: ["lint_rule"] }).entries;
    expect(e).toMatchObject({ standing: "deferred_to_stage", decision: { action: "deferred_to_stage", reason: "Resolve when the framing is detailed." }, links: { questions: [], determinations: [] } });
  });

  it("a decision taken back reads open again, with who took it back, when and why; the citation in the retraction still links", () => {
    const m = run(base(), [
      decide(CLASH_AB, "accepted_known", "Known: column B stays as answered in Q-12.", "2026-11-04T15:00:00.000Z"),
      decide(CLASH_AB, "retracted", "Q-1 changed the grid; check the clash again.", "2026-11-06T08:00:00.000Z"),
    ]);
    const [e] = findingTrace(m, { elementIds: ["col-a"], sources: [], findings: [ref(CLASH_AB)], givenSources: ["lint_rule"] }).entries;
    expect(e).toMatchObject({ standing: "open", standingWords: "Open: the decision was taken back", decision: null, retracted: { by: "K. Example", at: "2026-11-06T08:00:00.000Z", reason: "Q-1 changed the grid; check the clash again." } });
    expect(e?.links.questions.map((q) => q.id)).toEqual(["q-1"]);
    expect(findingTrace(m, { elementIds: ["col-a"], sources: [], findings: [ref(CLASH_AB)], givenSources: ["lint_rule"], open: true }).entries).toHaveLength(1);
  });

  it("a decision on an older check version reads earlier_version and stays in the open list", () => {
    const m = run(base(), [decide(CLASH_AB, "accepted_known", "Known and agreed with the engineer.", "2026-11-04T15:00:00.000Z")]);
    const t = findingTrace(m, { elementIds: ["col-a"], sources: [], findings: [ref(CLASH_AB, "2")], givenSources: ["lint_rule"], open: true });
    expect(t.entries).toEqual([expect.objectContaining({ standing: "earlier_version" })]);
    expect(t.entries[0]?.decision?.sourceVersion).toBe("1");
  });

  it("lists a decision nobody reported this run: found false when its source was read, null when it wasn't", () => {
    const m = run(base(), [decide(CLASH_AB, "accepted_known", "Known and agreed with the engineer.", "2026-11-04T15:00:00.000Z")]);
    expect(findingTrace(m, { elementIds: ["col-a"], sources: [], findings: [], givenSources: ["lint_rule"] }).entries).toEqual([expect.objectContaining({ findingId: CLASH_AB, found: false, rule: null, standing: "accepted_known" })]);
    expect(findingTrace(m, { elementIds: ["col-a"], sources: [] }).entries).toEqual([expect.objectContaining({ findingId: CLASH_AB, found: null })]);
    // Not about the asked element: not listed.
    expect(findingTrace(m, { elementIds: ["col-e"], sources: [] }).entries).toEqual([]);
  });

  it("reports asked ids the model lacks and still lists decisions naming them; counts unreadable decisions", () => {
    let m = run(base(), [decide("lint_rule:clash-hard:col-a|gone-1", "waived", "The duct was removed from the job.", "2026-11-04T15:00:00.000Z")]);
    const junk = { id: "fd-junk", version: 1, authoredRev: {}, kind: "finding_disposition", disposition: { finding_id: 7 } } as unknown as BimElement;
    m = { ...m, elements: { ...m.elements, [junk.id]: junk } };
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const t = findingTrace(m, { elementIds: ["gone-1", "gone-1"], sources: [] });
    spy.mockRestore();
    expect(t.elementIds).toEqual(["gone-1"]);
    expect(t.missingElementIds).toEqual(["gone-1"]);
    expect(t.entries.map((e) => [e.findingId, e.subjects, e.standing])).toEqual([["lint_rule:clash-hard:col-a|gone-1", ["col-a", "gone-1"], "waived"]]);
    expect(t.unreadableDecisions).toBe(1);
  });

  it("a typed link from a determination to the finding links it", () => {
    const m = run(base(), [
      decide(CLASH_CD, "accepted_known", "Accepted on the engineer's word.", "2026-11-04T15:00:00.000Z"),
      { type: "link_records", recordId: "det-1", link: { target: { kind: "finding", id: CLASH_CD }, relation: "resolves" } } as Command,
    ]);
    const [e] = findingTrace(m, { elementIds: ["col-d"], sources: [] }).entries;
    expect(e?.links).toEqual({ questions: [], determinations: [expect.objectContaining({ id: "det-1", how: "linked" })] });
  });

  it("from a question with a typed link to a finding nobody decided, reaches that finding (found null: no source read)", () => {
    const m = run(base(), [{ type: "link_records", recordId: "q-1", link: { target: { kind: "finding", id: CLASH_CD }, relation: "about" } } as Command]);
    const reach = decisionReach(m, { questionId: "q-1" });
    expect(reach?.findings).toEqual([expect.objectContaining({ findingId: CLASH_CD, found: null, standing: "open", decision: null, links: { questions: [expect.objectContaining({ id: "q-1", how: "linked" })], determinations: [] } })]);
    expect(reach?.elements).toEqual(["col-a", "col-c", "col-d"]);
  });

  it("joins the findings to an element's coordination trace", () => {
    const m = run(base(), [decide(CLASH_AB, "accepted_known", "Known: column B stays as answered in Q-12.", "2026-11-04T15:00:00.000Z")]);
    const trace = coordinationTraceWithFindings(m, ["col-b"], { sources: [] });
    expect(trace.questions.map((q) => q.id)).toContain("q-12");
    expect(trace.findings.map((f) => [f.findingId, f.standing])).toEqual([[CLASH_AB, "accepted_known"]]);
    expect(trace.findingSourcesRead).toEqual([]);
  });

  it("from a question reaches the clash its decision cites, the elements, and the determination answering it; unknown records read null", () => {
    const m = run(base(), [decide(CLASH_AB, "accepted_known", "Known: column B stays as answered in Q-12.", "2026-11-04T15:00:00.000Z")]);
    const reach = decisionReach(m, { questionId: "q-12" });
    expect(reach?.record).toMatchObject({ kind: "question", id: "q-12", label: "Q-12" });
    expect(reach?.findings.map((f) => f.findingId)).toEqual([CLASH_AB]);
    expect(reach?.determinations.map((d) => d.id)).toEqual(["det-1"]);
    expect(reach?.elements).toEqual(["col-a", "col-b"]);
    // Q-1 is not cited ("Q-12" is a different word).
    expect(decisionReach(m, { questionId: "q-1" })?.findings).toEqual([]);
    const back = decisionReach(m, { determinationId: "det-1" });
    expect(back?.questions.map((q) => q.id)).toEqual(["q-12"]);
    expect(back?.findings.map((f) => f.findingId)).toEqual([CLASH_AB]);
    expect(decisionReach(m, { questionId: "nope" })).toBeNull();
    expect(decisionReach(m, { determinationId: "q-12" })).toBeNull();
  });

  it("whole-word citations and finding-id subjects", () => {
    expect(namesWord("see Q-12.", "Q-12")).toBe(true);
    expect(namesWord("see Q-12.", "Q-1")).toBe(false);
    expect(namesWord("see RFI-7a", "RFI-7")).toBe(false);
    expect(namesWord("anything", "")).toBe(false);
    const m = base();
    expect(findingIdSubjects("lint_rule:clash-hard:col-a|col-b", m)).toEqual(["col-a", "col-b"]);
    expect(findingIdSubjects("question:q-1", m)).toEqual(["q-1"]);
    expect(findingIdSubjects("lint_rule:clash-hard:col-a|gone", m, new Set(["gone"]))).toEqual(["col-a", "gone"]);
  });
});

describe("record field paths (#2261)", () => {
  const block = (m: ModelState, subjectId: string, template: string) => renderFieldBlock(m, { subjectId, template } as never).text;

  it("print a question, a determination and a decision as the model holds them, and nothing for other kinds", () => {
    const m = run(base(), [
      { type: "answer_question", questionId: "q-12", answer: "No; it carries the transfer beam.", at: "2026-11-03T11:00:00.000Z" } as Command,
      decide(CLASH_AB, "accepted_known", "Known: column B stays as answered in Q-12.", "2026-11-04T15:00:00.000Z"),
    ]);
    expect(RECORD_FIELD_PATHS.map((p) => p.path)).toEqual(["record.label", "record.status", "record.date", "record.by", "record.text", "record.answer"]);
    expect(block(m, "q-12", "{record.label}|{record.status}|{record.date}|{record.answer}")).toBe("Q-12|Answered|2026-11-03|No; it carries the transfer beam.");
    expect(block(m, "q-1", "{record.label}|{record.status}|{record.date}")).toBe("Q-1|Open|—");
    expect(block(m, "det-1", "{record.label}|{record.status}|{record.date}|{record.by}|{record.text}")).toBe("Column B stays|Recorded|2026-11-03|R. Example|It carries the transfer beam.");
    const fd = Object.values(m.elements).find((e) => String(e.kind) === "finding_disposition");
    expect(block(m, fd!.id, "{record.label}|{record.status}|{record.date}|{record.by}")).toBe("clash-hard|Accepted|2026-11-04|K. Example");
    expect(block(m, "col-a", "{record.label}")).toBe("—");
    const offered = (id: string) => blockFieldChoices(m, asElementId(id)).map((field) => field.path).filter((p) => p.startsWith("record."));
    expect(offered("q-12")).toEqual(RECORD_FIELD_PATHS.map((p) => p.path));
    expect(offered("det-1")).toEqual(RECORD_FIELD_PATHS.slice(0, 5).map((p) => p.path));
    expect(offered(fd!.id)).toEqual(offered("det-1"));
    expect(offered("col-a")).toEqual([]);
    const taken = run(m, [decide(CLASH_AB, "retracted", "Check the clash again after the grid move.", "2026-11-06T08:00:00.000Z")]);
    expect(block(taken, fd!.id, "{record.status} {record.date}")).toBe("Taken back 2026-11-06");
  });
});

describe("record links and saved finding identity", () => {
  it("keeps complete native IDs and never guesses from rule, link, subject or hash fragments", () => {
    const m = base();
    const ids = new Set(["wall:A", "beam:B", "part:a", "a", "b", "clash-hard", "plate", "X", "subject"]);
    expect(findingIdSubjects("lint_rule:clash-hard:wall:A|beam:B", m, ids)).toEqual(["beam:B", "wall:A"]);
    expect(findingIdSubjects("lint_rule:clash-hard:part:a|b", m, ids)).toEqual(["b", "part:a"]);
    expect(findingIdSubjects("lint_rule:clash-hard:b|linked:X|subject:plate", m, ids)).toEqual(["b"]);
    expect(findingIdSubjects("lint_rule:clash-hard:b", m, ids)).toEqual(["b"]);
    expect(findingIdSubjects("lint_rule:" + "clash-hard:b|".padEnd(150, "c") + "#ab12", m, ids)).toEqual([]);
  });

  it("reuses a reported finding reached only through an answering determination", () => {
    const m = run(base(), [
      decide(CLASH_CD, "accepted_known", "The columns are intentional.", "2026-11-04T15:00:00.000Z"),
      { type: "link_records", recordId: "det-1", link: { target: { kind: "finding", id: CLASH_CD }, relation: "resolves" } } as Command,
    ]);
    const reach = decisionReach(m, { questionId: "q-12" }, { findings: [ref(CLASH_CD, "2")], givenSources: ["lint_rule"] });
    expect(reach?.findings).toEqual([expect.objectContaining({ findingId: CLASH_CD, found: true, rule: "clash-hard", standing: "earlier_version" })]);
    const partial = decisionReach(m, { questionId: "q-12" }, { givenSources: ["lint_rule"], coversFinding: () => false });
    expect(partial?.findings[0]?.found).toBeNull();
  });

  it("resolves only links to the current copy, in both directions", () => {
    const m = run(base(), [
      { type: "link_records", recordId: "det-1", link: { target: { kind: "question", id: "q-1", lineageId: "other" }, relation: "decided_from" } } as Command,
      { type: "link_records", recordId: "q-1", link: { target: { kind: "finding", id: CLASH_CD, lineageId: "other" }, relation: "about" } } as Command,
    ]);
    expect(decisionReach(m, { questionId: "q-1" })).toMatchObject({ findings: [], determinations: [] });
    expect(decisionReach(m, { determinationId: "det-1" })?.questions.map((q) => q.id)).toEqual(["q-12"]);
  });
});

describe("the elements stored with a decision", () => {
  const GROUP = `lint_rule:labels-collide-on-sheet:|a0|a1|#group:13:${"0".repeat(64)}`;
  const decide = (elementIds?: readonly string[]): Command => ({
    type: "record_finding_disposition", findingId: GROUP, sourceVersion: "1", action: "accepted_known", reason: "The notes are to be moved", ...(elementIds ? { elementIds } : {}),
  } as Command);

  it("say what it is about when its finding id doesn't", () => {
    const m = run(base(), [decide(["col-b", "col-a", "col-b", "gone"])]);
    expect(findingTrace(m, { elementIds: ["col-a"] }).entries).toMatchObject([{ findingId: GROUP, standing: "accepted_known", subjects: ["col-a", "col-b"] }]);
    // An element that is gone is named only to someone who asks about it.
    expect(findingTrace(m, { elementIds: ["gone"] }).entries).toMatchObject([{ findingId: GROUP, subjects: ["col-a", "col-b", "gone"] }]);
  });

  it("are missing from an older decision, which then names nothing rather than part of the group", () => {
    const m = run(base(), [decide()]);
    expect(findingTrace(m, { elementIds: ["col-a"] }).entries).toEqual([]);
    expect(findingTrace(m).entries).toMatchObject([{ findingId: GROUP, subjects: [] }]);
  });

  it("takes stored subjects only from the decision in force on the requested copy", () => {
    const original = base();
    const saved = (lineageId: string, element: string, revision: number) => {
      const row = dispositionRecord({
        findingId: GROUP, sourceVersion: "1", action: "accepted_known", reason: "Check the note",
        by: { provider: "unsigned", subject: "k-example", kind: "person" }, at: "2026-11-04T15:00:00.000Z",
        scope: { lineageId }, elementIds: [element],
      });
      return { ...row, authoredRev: { disposition: revision } };
    };
    const other = saved("other", "col-a", 3);
    const main = saved("main", "col-b", 5);
    const alone = { ...original, elements: { ...original.elements, [other.id]: other } };
    const both = { ...alone, elements: { ...alone.elements, [main.id]: main } };
    const onMain = { sources: [], elementIds: ["col-a"] };
    expect(findingTrace(alone, onMain).entries).toEqual([]);
    expect(findingTrace(both, onMain).entries).toEqual([]);
    expect(findingTrace(both, { sources: [] }).entries).toMatchObject([{ subjects: ["col-b"], decision: { lineageId: "main" } }]);
    expect(findingTrace(both, { ...onMain, lineage: { lineageId: "other" } }).entries).toMatchObject([{ subjects: ["col-a"] }]);
    const child = (forkRevision: number) => findingTrace(both, {
      sources: [], elementIds: ["col-b"], lineage: { lineageId: "child", ancestors: [{ lineageId: "main", forkRevision }] },
    }).entries;
    expect(child(4)).toEqual([]);
    expect(child(5)).toMatchObject([{ subjects: ["col-b"], decision: { inherited: true } }]);
  });

  it("are signed with it and read back", () => {
    const by = { provider: "unsigned", subject: "k-example", kind: "person" as const };
    const d = { findingId: GROUP, sourceVersion: "1", action: "accepted_known", reason: "The notes are to be moved", by, at: "2026-11-04T15:00:00.000Z", scope: { lineageId: "main" }, elementIds: ["col-a", "col-b"] };
    const signed = signedDispositionsSection([d]);
    if (!signed.ok) throw new Error(signed.reason);
    expect(readSignedDispositions(signed.section).dispositions).toEqual([d]);
  });
});
