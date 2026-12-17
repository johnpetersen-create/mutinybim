/** @jest-environment node */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, asRevision, canonicalJson, compareNativeDesignOptionPair, designOptionBriefProblem, designOptionSelectedIds, layoutDesignOptionPair, sha256HexOf, type Command, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { compareSavedDesignOptionBatches, InMemoryBranchHost, InMemorySavedOptionBatchCatalogStore, InMemorySavedOptionSelectionStore, SavedDesignOptionCatalog, SavedDesignOptionSelections, prepareSavedDesignOptionBatch, readSavedDesignOptions, reopenSavedDesignOptionBatch, type SavedDesignOptionsSpec, type SyncClient } from "../src";
import { attach, avery, expectAnswer, jordan, settle, type Attached } from "./support/b8-branch-host";

const rect = (w: number, d: number, x = 0, y = 0) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d },
];
const pin = ({ versionId, revision }: SavedVersion) => ({ versionId, revision });
const save = async (client: SyncClient, name: string) => expectAnswer(await client.request({ type: "version_save", name }), "version_saved").version;
const post = async (attached: Attached, command: Command) => {
  const sent = attached.client.submit(command);
  if (!sent.ok) throw new Error(JSON.stringify(sent.error));
  await settle();
  if (attached.outcomes.at(-1)?.status !== "committed") throw new Error(JSON.stringify(attached.outcomes.at(-1)));
};

test("native record IDs follow the history protocol limit and invalid briefs request no records", () => {
  const brief: SavedDesignOptionsSpec["brief"] = {
    title: "Native plan", sources: [], envelopeId: "e".repeat(200), levelIds: ["l".repeat(200)],
    program: [{ id: "s".repeat(200), label: "Space", minimumArea: measure("area", 1, "m2"), priority: "required" }],
  };
  expect(designOptionBriefProblem(brief)).toBeNull();
  expect(designOptionSelectedIds(brief)).toHaveLength(4);
  for (const invalid of [
    { ...brief, envelopeId: "e".repeat(201) },
    { ...brief, title: "t".repeat(161) },
    { ...brief, program: Array.from({ length: 25 }, (_, i) => ({ ...brief.program[0]!, id: "space-" + i })) },
  ]) {
    expect(designOptionBriefProblem(invalid)).not.toBeNull();
    expect(designOptionSelectedIds(invalid)).toEqual([]);
  }
});

test.each([
  { modelId: "office-fitout", upperId: "L2", lockedArea: 4, plannedWidth: 3500, optionalLabel: "Studio" },
  { modelId: "long-id", upperId: "L".repeat(200), lockedArea: 4, plannedWidth: 3500, optionalLabel: "Studio" },
  { modelId: "service-depot", upperId: "l-02", lockedArea: 6, plannedWidth: 4000, optionalLabel: "Receiving bay" },
])("compares genuine saved native options and detects a moved locked outline on $modelId", async ({ modelId, upperId, lockedArea, plannedWidth, optionalLabel }) => {
  const initial: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(initial);
  const author = attach(host.main.hub, avery, "main-author", { modelId });
  const clients = [author.client];
  try {
    await settle();
    // The upper ID collides with the lower name in two cases. The third uses the full native ID length.
    await post(author, { type: "create_level", levelId: "L1", name: "L2", elevationMm: 0 });
    await post(author, { type: "create_level", levelId: upperId, name: "Upper", elevationMm: 3000 });
    await post(author, { type: "create_element", elementId: "shell", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(10000, 8000) }, size: { thicknessMm: 200 } });
    await post(author, { type: "create_space", spaces: [
      { spaceId: "held", levelId: "L1", number: "01", name: "Hidden native record name", origin: { kind: "drawn" }, outline: rect(lockedArea * 500, 2000) },
      { spaceId: "flex", levelId: "L1", number: "02", name: optionalLabel, origin: { kind: "drawn" }, outline: rect(2500, 4000, 4000) },
    ] });
    const frozenBase = await save(author.client, "Frozen base");
    const seed = async (name: string, from?: string) => {
      const { branch } = expectAnswer(await author.client.request({ type: "branch_create", name, ...(from ? { from } : {}), fromRevision: frozenBase.revision }), "branch_saved");
      const served = await host.open(branch.modelId);
      if (!served) throw new Error("Missing option branch");
      const editor = attach(served.hub, avery, name + "-author", { modelId: branch.modelId });
      const reader = attach(served.hub, jordan, name + "-reader", { modelId: branch.modelId, canWrite: false });
      clients.push(editor.client, reader.client);
      await settle();
      return { branch, editor, reader };
    };
    const a = await seed("Flexible change"), b = await seed("Locked change");
    // Revision numbers can coincide on Main and another branch (#1339).
    const nested = await seed("Child option", a.branch.branchId);
    const nestedVersion = await save(nested.editor.client, "Saved child option");
    expect(nested.branch).toMatchObject({ baseRevision: frozenBase.revision, parentBranchId: a.branch.branchId });
    await post(a.editor, { type: "edit_space", spaceId: "flex", outline: rect(plannedWidth, 4000, 4000) });
    const aVersion = await save(a.editor.client, "First proposal");
    await post(a.editor, { type: "update_level", levelId: "L1", elevationMm: 150 });
    const raisedVersion = await save(a.editor.client, "Raised version");
    await post(b.editor, { type: "edit_space", spaceId: "held", levelId: upperId });
    const upstairs = await save(b.editor.client, "Same outline upstairs");
    await post(b.editor, { type: "edit_space", spaceId: "held", levelId: "L1", outline: rect(lockedArea * 500, 2000, 150) });
    const bVersion = await save(b.editor.client, "Second proposal");
    // The branch head no longer matches A's saved version.
    await post(a.editor, { type: "edit_space", spaceId: "held", outline: rect(lockedArea * 500, 2000, 250) });
    const readers = new Map([[a.branch.modelId, a.reader.client], [b.branch.modelId, b.reader.client]]);
    const spec: SavedDesignOptionsSpec = { baseModelId: modelId, frozenBase: pin(frozenBase),
      brief: { title: "Native plan brief", sources: ["Synthetic brief rev A"], envelopeId: "shell", levelIds: ["L1"], program: [
        { id: "held", label: "Held outline", minimumArea: measure("area", lockedArea, "m2"), priority: "required", retainOutline: true },
        { id: "flex", label: optionalLabel, minimumArea: measure("area", 14, "m2"), priority: "preferred" },
      ] }, options: [
        { branchId: a.branch.branchId, title: "Flexible change", saved: pin(aVersion) },
        { branchId: b.branch.branchId, title: "Locked change", saved: pin(bVersion) },
      ] };
    const withNested = new Map(readers).set(nested.branch.modelId, nested.reader.client);
    const childReport = await readSavedDesignOptions(author.client, withNested, { ...spec, options: [
      spec.options[0]!, { branchId: nested.branch.branchId, title: "Nested", saved: pin(nestedVersion) },
    ] });
    expect(childReport).toMatchObject({ options: [
      { state: "reviewed" }, { state: "not_reviewed", reason: "This option does not branch from the frozen baseline." },
    ] });
    const mainBefore = await host.main.store.head();
    const report = await readSavedDesignOptions(author.client, readers, spec);
    expect(report).toMatchObject({ state: "review", base: pin(frozenBase), briefDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/), options: [
      { state: "reviewed", saved: pin(aVersion), comparison: { status: "compared", envelope: "retained", frame: "retained",
        program: [{ id: "held", status: "met", retained: "retained" }, { id: "flex", status: "met", deltaArea: { kind: "area", value: (plannedWidth - 2500) * 0.004 } }] } },
      { state: "reviewed", saved: pin(bVersion), comparison: { status: "blocked", envelope: "retained",
        program: [{ id: "held", retained: "changed" }, { id: "flex", status: "below_target" }] } },
    ] });
    expect(JSON.stringify(report)).not.toContain("Hidden native record name");
    if (report.state !== "review" || report.options[0]?.state !== "reviewed" || report.options[1]?.state !== "reviewed") {
      throw new Error("Missing verified outline evidence");
    }
    const pair = layoutDesignOptionPair(spec.brief, report.outlineEvidence, report.options[0].outlineEvidence, report.options[1].outlineEvidence);
    expect(pair).toMatchObject({ status: "laid_out", frames: [{ decision: "compared" }, { decision: "blocked" }] });
    if (pair.status !== "laid_out") throw new Error(pair.reason);
    pair.frames[0]!.outlines[0]!.points.forEach((point, i) => {
      expect(pair.frames[1]!.outlines[0]!.points[i]!.x - point.x).toBeCloseTo(275, 9);
      expect(pair.frames[1]!.outlines[0]!.points[i]!.y).toEqual(point.y);
    });
    const delta = compareNativeDesignOptionPair(spec.brief, report.outlineEvidence, report.options[0].outlineEvidence, report.options[1].outlineEvidence);
    expect(delta).toMatchObject({ status: "compared", levelId: "L1", elevation: { kind: "length", value: 0 },
      changedNativeIds: ["held", "flex"], rows: [{ id: "shell", change: "unchanged" },
        { id: "held", change: "outline_changed", rightMinusLeftArea: { kind: "area", value: 0 } },
        { id: "flex", change: "outline_changed", rightMinusLeftArea: { kind: "area", value: (2500 - plannedWidth) * 0.004 } }] });
    if (delta.status !== "compared") throw new Error(delta.reason);
    expect(delta.rows[0]!.commonOriginOutline[0]).toEqual(delta.rows[0]!.commonOriginOutline[1]);
    expect(delta.rows[1]!.commonOriginOutline[0]).not.toEqual(delta.rows[1]!.commonOriginOutline[1]);
    // A separate editor commits after version_list and before state_at. The review must
    // read the requested revision through the read-only connection, never the new head.
    let advanced = false;
    const interleaved: Pick<SyncClient, "confirmedModel" | "request"> = {
      confirmedModel: () => a.reader.client.confirmedModel(),
      async request(msg, timeoutMs) {
        if (msg.type === "state_at" && !advanced) {
          await post(a.editor, { type: "edit_space", spaceId: "held", outline: rect(lockedArea * 500, 2000, 500) });
          advanced = true;
        }
        return a.reader.client.request(msg, timeoutMs);
      },
    };
    const duringEdit = new Map<string, Pick<SyncClient, "confirmedModel" | "request">>(readers);
    duringEdit.set(a.branch.modelId, interleaved);
    expect(await readSavedDesignOptions(author.client, duringEdit, spec)).toEqual(report);
    expect(advanced).toBe(true);
    const moved = { ...spec, options: [spec.options[0]!, { ...spec.options[1]!, saved: pin(upstairs) }] };
    const missingLevel = await readSavedDesignOptions(author.client, readers, moved);
    expect(missingLevel).toMatchObject({ options: [
      { comparison: { status: "compared" } },
      { state: "reviewed", saved: pin(upstairs), comparison: { status: "unreviewed",
        program: [{ id: "held", retained: "unreviewed", status: "unsupported", area: null }, { id: "flex" }] } },
    ] });
    const pinnedMove = { ...moved, brief: { ...moved.brief, levelIds: ["L1", upperId] } };
    const bothLevels = await readSavedDesignOptions(author.client, readers, pinnedMove);
    expect(bothLevels).toMatchObject({ options: [
      { comparison: { status: "compared", envelope: "retained" } },
      { state: "reviewed", comparison: { status: "blocked", envelope: "retained",
        program: [{ id: "held", retained: "changed", status: "met" }, { id: "flex" }] },
        outlineEvidence: { program: [
          { id: "held", shape: { level: upperId, levelElevation: { kind: "length", value: 3 } } },
          { id: "flex", shape: { level: "L1", levelElevation: { kind: "length", value: 0 } } },
        ] } },
    ] });
    // Refuse to seal incomplete evidence. A fully pinned, blocked alternative may still be reviewed.
    const run = { round: "Level change", recipe: { id: "layout", version: "1", constraintPolicy: "retained" } };
    expect(await prepareSavedDesignOptionBatch(author.client, readers, moved, run))
      .toMatchObject({ state: "not_reviewed", reason: expect.stringMatching(/selected outlines/) });
    const batch = await prepareSavedDesignOptionBatch(author.client, readers, pinnedMove, run);
    if (batch.state !== "prepared") throw new Error(batch.reason);
    expect(await reopenSavedDesignOptionBatch(author.client, readers, batch.serialized)).toMatchObject({
      state: "reopened", review: { options: [
        { comparison: { status: "compared" } },
        { saved: pin(upstairs), comparison: { status: "blocked" } },
      ] },
    });
    const raised = await readSavedDesignOptions(author.client, readers, { ...spec,
      options: [{ ...spec.options[0]!, saved: pin(raisedVersion) }, spec.options[1]!],
    });
    expect(raised).toMatchObject({ options: [{ state: "reviewed", comparison: { status: "blocked", envelope: "changed",
      program: [{ id: "held", retained: "changed" }, { id: "flex" }] } }, { state: "reviewed" }] });
    if (raised.state !== "review" || raised.options[0]?.state !== "reviewed" || raised.options[1]?.state !== "reviewed") {
      throw new Error("Missing raised option evidence");
    }
    expect(compareNativeDesignOptionPair(spec.brief, raised.outlineEvidence, raised.options[0].outlineEvidence, raised.options[1].outlineEvidence))
      .toMatchObject({ status: "unreviewed", reason: expect.stringMatching(/same pinned native level and saved elevation/) });
    const changedBrief = await readSavedDesignOptions(author.client, readers, { ...spec, brief: { ...spec.brief, sources: ["Synthetic brief rev B"] } });
    expect(changedBrief).toMatchObject({ state: "review" });
    expect("briefDigest" in changedBrief && changedBrief.briefDigest).not.toEqual("briefDigest" in report && report.briefDigest);
    expect(await host.main.store.head()).toEqual(mainBefore);
    const unauthorized = await readSavedDesignOptions(author.client, new Map([[a.branch.modelId, b.reader.client]]), spec);
    expect(unauthorized).toMatchObject({ options: [{ state: "not_reviewed" }, { state: "not_reviewed" }] });
    const stale = await readSavedDesignOptions(author.client, readers, { ...spec, frozenBase: { ...pin(frozenBase), revision: 0 } });
    expect(stale).toMatchObject({ state: "not_reviewed" });
  } finally {
    clients.forEach((client) => client.dispose());
  }
});

test("durably retains two native option rounds and reopens exact history without granting access", async () => {
  const modelId = "option-receipt-service-building".padEnd(165, "a");
  const ownerActor = { ...avery, id: avery.id.padEnd(200, "a") };
  const optionAuthor = { ...jordan, id: jordan.id.padEnd(200, "b") };
  const initial: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(initial);
  const author = attach(host.main.hub, ownerActor, "main-author", { modelId });
  const dir = await mkdtemp(join(tmpdir(), "mutiny-native-option-batches-"));
  const clients = [author.client];
  try {
    await settle();
    await post(author, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    await post(author, { type: "create_element", elementId: "shell", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(12000, 8000) }, size: { thicknessMm: 200 } });
    await post(author, { type: "create_space", spaces: [
      { spaceId: "service", levelId: "L1", number: "01", name: "Retained service room", outline: rect(3000, 2000) },
      { spaceId: "staging", levelId: "L1", number: "02", name: "Staging bay", outline: rect(3000, 3000, 4000) },
    ] });
    const frozenBase = await save(author.client, "Frozen base");
    const baseline = await host.main.store.head();
    const readers = new Map<string, SyncClient>();
    const options: SavedDesignOptionsSpec["options"][number][] = [];
    const models: string[] = [];
    for (const [i, width] of [3000, 4000, 5000, 6000, 6500].entries()) {
      const title = "Placement " + (i + 1);
      const { branch } = expectAnswer(await author.client.request({ type: "branch_create", name: title, fromRevision: frozenBase.revision }), "branch_saved");
      const served = await host.open(branch.modelId);
      if (!served) throw new Error("Missing option branch");
      const editor = attach(served.hub, ownerActor, title + "-author", { modelId: branch.modelId });
      // The saver of a named version need not be the editor who drew it.
      const saver = attach(served.hub, i % 2 === 0 ? ownerActor : optionAuthor, title + "-saver", { modelId: branch.modelId });
      clients.push(editor.client, saver.client);
      await settle();
      await post(editor, { type: "edit_space", spaceId: "staging", outline: rect(width, 3000, 4500) });
      if (i === 4) await post(editor, { type: "edit_space", spaceId: "service", outline: rect(3000, 2000, 100) });
      const version = await save(saver.client, title);
      saver.client.dispose();
      // A subsequent edit is deliberately not included in the named option.
      await post(editor, { type: "edit_space", spaceId: "staging", outline: rect(6200, 3000, 4200) });
      models.push(branch.modelId);
      readers.set(branch.modelId, editor.client);
      options.push({ title, branchId: branch.branchId, saved: pin(version) });
    }
    const spec = (pick: readonly number[]): SavedDesignOptionsSpec => ({ baseModelId: modelId, frozenBase: pin(frozenBase),
      brief: { title: "Native service building", sources: ["Reviewed space table"], levelIds: ["L1"], envelopeId: "shell", program: [
        { id: "service", label: "Service", minimumArea: measure("area", 6, "m2"), priority: "required", retainOutline: true },
        { id: "staging", label: "Staging", minimumArea: measure("area", 9, "m2"), priority: "preferred" },
      ] }, options: pick.map((i) => options[i]!) });
    const recipe = { id: "translate-room", version: "1", constraintPolicy: "held-room-bounds-v1" };
    const prepare = async (round: string, pick: readonly number[], basis = spec(pick), run = recipe) => {
      const result = await prepareSavedDesignOptionBatch(author.client, readers, basis, { round, recipe: run });
      if (result.state !== "prepared") throw new Error(result.reason);
      return result;
    };
    const first = await prepare("First round", [0, 1]), second = await prepare("Second round", [2, 3]);
    const partial = await prepare("Reuse one", [0, 2]);
    const same = await prepare("Relabel only", [1, 0]);
    const drift = await prepare("Changed brief and recipe", [2, 3],
      { ...spec([2, 3]), brief: { ...spec([2, 3]).brief, sources: ["Updated space table"] } },
      { ...recipe, version: "2", constraintPolicy: "held-room-bounds-v2" });
    expect(compareSavedDesignOptionBatches(first.serialized, second.serialized)).toEqual({ state: "same_input_new_options", sharedOptions: 0 });
    expect(compareSavedDesignOptionBatches(first.serialized, partial.serialized)).toEqual({ state: "same_input_overlapping_options", sharedOptions: 1 });
    expect(compareSavedDesignOptionBatches(first.serialized, same.serialized)).toEqual({ state: "same_options", sharedOptions: 2 });
    expect(compareSavedDesignOptionBatches(first.serialized, drift.serialized)).toEqual({ state: "different_input", changed: ["brief", "recipe", "constraint_policy"] });
    expect(await prepareSavedDesignOptionBatch(author.client, new Map(), spec([0, 1]), { round: "Missing branches", recipe })).toMatchObject({ state: "not_reviewed" });
    const missingOutline = spec([0, 1]);
    expect(await prepareSavedDesignOptionBatch(author.client, readers, { ...missingOutline,
      brief: { ...missingOutline.brief, envelopeId: "nonexistent-floor" } }, { round: "Missing outline", recipe }))
      .toMatchObject({ state: "not_reviewed", reason: expect.stringMatching(/base version or typed brief/) });

    const guestBase = attach(host.main.hub, jordan, "read-only-publisher", { modelId, canWrite: false });
    clients.push(guestBase.client);
    await settle();
    const store = new InMemorySavedOptionBatchCatalogStore();
    const catalog = new SavedDesignOptionCatalog<"owner" | "guest">(store, async (principal, exact) => {
      const reader = principal === "owner" ? exact === modelId ? author.client : readers.get(exact)
        : exact === modelId ? guestBase.client : undefined;
      return reader ? { actorId: (principal === "owner" ? ownerActor : jordan).id, canPublish: principal === "owner", reader } : null;
    }, () => "2026-01-01T00:00:00.000Z");
    expect(await catalog.publish("guest", modelId, first.serialized)).toEqual({ state: "not_available" });
    // Every grant must refer to the same native actor, even if all models are readable.
    for (const scenario of ["mixed", "oversized", "revoked"] as const) {
      let baseReads = 0;
      const denied = new SavedDesignOptionCatalog(store, async (_principal: string, exact) => {
        const reader = exact === modelId ? author.client : readers.get(exact);
        if (!reader) return null;
        if (exact === modelId) baseReads++;
        const actorId = scenario === "oversized" ? "x".repeat(201)
          : scenario === "mixed" && exact === models[1] ? jordan.id : ownerActor.id;
        return { actorId, reader, canPublish: scenario !== "revoked" || baseReads === 1 };
      });
      expect(await denied.publish("owner", modelId, first.serialized)).toEqual({ state: "not_available" });
      expect(store.snapshot()).toEqual([]);
    }
    const firstEntry = await catalog.publish("owner", modelId, first.serialized);
    expect(firstEntry).toMatchObject({ state: "published", entry: { id: first.receipt.digest, round: "First round", publishedBy: ownerActor.id } });
    expect(await catalog.publish("owner", modelId, first.serialized)).toEqual(firstEntry);
    expect(await catalog.publish("owner", modelId, second.serialized)).toMatchObject({ state: "published", entry: { id: second.receipt.digest } });
    expect(store.snapshot()).toHaveLength(2);
    expect(await catalog.list("guest", modelId)).toEqual([]);
    // A run of inaccessible records must not trigger an unbounded scan for visible results.
    const recent = store.snapshot()[0]!;
    let visited = 0;
    const bounded = new SavedDesignOptionCatalog({
      find: store.find.bind(store), append: store.append.bind(store),
      async *entries() {
        for (let i = 0; i < 50; i++) {
          visited++;
          yield recent;
        }
      },
    }, async (_principal: string, exact) => exact === modelId
      ? { actorId: jordan.id, canPublish: false, reader: guestBase.client } : null);
    expect(await bounded.list("guest", modelId)).toEqual([]);
    expect(visited).toBe(20);
    expect(await catalog.open("guest", modelId, first.receipt.digest)).toEqual({ state: "not_available" });
    const choose = ({ branchId, saved }: typeof first.receipt.options[number]) => ({ branchId, versionId: saved.versionId, revision: saved.revision });
    const firstPair = { batchId: first.receipt.digest, left: choose(first.receipt.options[0]!), right: choose(first.receipt.options[1]!) };
    const editorPicker = structuredClone(firstPair);
    const comparing = catalog.comparePairForEditor("owner", modelId, editorPicker);
    Object.assign(editorPicker.right, editorPicker.left);
    expect(await comparing).toMatchObject({ actorId: ownerActor.id, comparison: { selection: firstPair } });
    const accepted = { selection: firstPair, winner: firstPair.right, rationale: "It keeps service and provides the larger staging area.",
      unresolvedQuestions: ["Confirm staging equipment footprint."] };
    const decisions = new InMemorySavedOptionSelectionStore();
    const selections = new SavedDesignOptionSelections(catalog, decisions, () => "2026-01-02T00:00:00.000Z");
    expect(await selections.record("guest", modelId, accepted)).toEqual({ state: "not_available" });
    const padded = { ...accepted.winner, versionId: accepted.winner.versionId + " " };
    expect(await selections.record("owner", modelId, { ...accepted, winner: padded })).toEqual({ state: "not_available" });
    const forgedActor = { ...accepted, recordedBy: jordan.id };
    expect(await selections.record("owner", modelId, forgedActor)).toEqual({ state: "not_available" });
    expect(await selections.record("owner", modelId, { ...accepted, winner: choose(second.receipt.options[0]!) }))
      .toEqual({ state: "not_available" });
    // Escapes can exceed the stored record limit even inside the individual field limits.
    const escaped = { ...accepted, rationale: "\u0001".repeat(1200), unresolvedQuestions: Array(8).fill("\u0001".repeat(240)) };
    expect(await selections.record("owner", modelId, escaped)).toEqual({ state: "not_available" });
    expect(decisions.snapshot()).toHaveLength(0);
    const recorded = await selections.record("owner", modelId, accepted);
    expect(recorded).toMatchObject({ state: "recorded", record: { standing: "recorded_selection_only", winner: firstPair.right,
      rationale: accepted.rationale, unresolvedQuestions: accepted.unresolvedQuestions, recordedBy: ownerActor.id, recordedAt: "2026-01-02T00:00:00.000Z",
      briefDigest: first.receipt.briefDigest, frozenBase: pin(frozenBase), comparisonDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) } });
    if (recorded.state !== "recorded") throw new Error("Missing host-owned selection");
    expect(await selections.record("owner", modelId, { ...accepted, selection: { ...firstPair, left: firstPair.right, right: firstPair.left } })).toEqual(recorded);
    expect(await selections.record("owner", modelId, { ...accepted, winner: firstPair.left })).toEqual({ state: "selection_conflict" });
    expect(await selections.record("owner", modelId, { ...accepted, rationale: "Another rationale is not the same selection request." }))
      .toEqual({ state: "selection_conflict" });
    expect(decisions.snapshot()).toHaveLength(1);
    const winningBranch = readers.get(models[1]!)!;
    const changedHead = winningBranch.submit({ type: "edit_space", spaceId: "staging", outline: rect(7000, 3000, 4000) });
    expect(changedHead.ok).toBe(true);
    await settle();
    expect(winningBranch.confirmedModel()?.revision).toBeGreaterThan(recorded.record.winner.revision);
    const hostPath = join(dir, "authority.json");
    await writeFile(hostPath, JSON.stringify({ catalog: store.snapshot(), decisions: decisions.snapshot(), native: await host.snapshot() }), { flag: "wx" });

    const blocked = await prepare("A blocked retained room", [0, 4]);
    expect(await catalog.publish("owner", modelId, blocked.serialized)).toMatchObject({ state: "published" });
    const blockedPair = { batchId: blocked.receipt.digest, left: choose(blocked.receipt.options[0]!), right: choose(blocked.receipt.options[1]!) };
    expect(await selections.record("owner", modelId, { ...accepted, selection: blockedPair, winner: blockedPair.right }))
      .toEqual({ state: "not_available" });
    expect(decisions.snapshot()).toHaveLength(1);

    const firstPath = join(dir, "first.json"), secondPath = join(dir, "second.json");
    await writeFile(firstPath, first.serialized, { flag: "wx" });
    await writeFile(secondPath, second.serialized, { flag: "wx" });
    const baseReader = attach(host.main.hub, jordan, "read-only-base", { modelId, canWrite: false });
    clients.push(baseReader.client);
    const fresh = new Map<string, SyncClient>();
    for (const branchModel of models) {
      readers.get(branchModel)!.dispose();
      // Discard the served copy and replay its own log, not just a new client on a warm hub.
      const served = await host.reopen(branchModel);
      if (!served) throw new Error("Missing option branch to reopen");
      const reader = attach(served.hub, jordan, "read-only-rounds", { modelId: branchModel, canWrite: false });
      clients.push(reader.client);
      fresh.set(branchModel, reader.client);
    }
    await settle();
    expect(await readFile(firstPath, "utf8")).toEqual(first.serialized);
    expect(first.serialized).not.toContain("Retained service room");
    expect(first.serialized).not.toContain("outlineEvidence");
    const earlier = await reopenSavedDesignOptionBatch(baseReader.client, fresh, await readFile(firstPath, "utf8"));
    const later = await reopenSavedDesignOptionBatch(baseReader.client, fresh, await readFile(secondPath, "utf8"));
    const expected = (areas: number[]) => areas.map((area, i) => ({ state: "reviewed", saved: { savedBy: i === 0 ? ownerActor.id : optionAuthor.id },
      outlineEvidence: { program: [{ id: "service" }, { id: "staging", shape: { area: { kind: "area", value: area } } }] } }));
    expect(earlier).toMatchObject({ state: "reopened", receipt: first.receipt, review: { options: expected([9, 12]) } });
    expect(later).toMatchObject({ state: "reopened", receipt: second.receipt, review: { options: expected([15, 18]) } });
    expect(await reopenSavedDesignOptionBatch(baseReader.client, new Map(), second.serialized)).toMatchObject({ state: "not_reviewed" });
    expect(await reopenSavedDesignOptionBatch(baseReader.client, fresh, second.serialized.replace("Second round", "Changed round")))
      .toMatchObject({ state: "not_reviewed", reason: expect.stringMatching(/intact/) });
    const stored = JSON.parse(await readFile(hostPath, "utf8")) as {
      catalog: ReturnType<typeof store.snapshot>; decisions: ReturnType<typeof decisions.snapshot>; native: Awaited<ReturnType<typeof host.snapshot>>;
    };
    const restarted = await InMemoryBranchHost.start(initial, {}, null, {}, stored.native);
    const reopenedStore = new InMemorySavedOptionBatchCatalogStore(stored.catalog);
    const reopenedBase = attach(restarted.main.hub, jordan, "catalog-restarted-base", { modelId, canWrite: false });
    clients.push(reopenedBase.client);
    const reopenedBranches = new Map<string, SyncClient>();
    for (const exact of models) {
      const branch = await restarted.open(exact);
      if (!branch) throw new Error("Missing authoritative option after restart.");
      const reader = attach(branch.hub, jordan, "catalog-restarted-branch", { modelId: exact, canWrite: false });
      clients.push(reader.client);
      reopenedBranches.set(exact, reader.client);
    }
    await settle();
    const allowed = new Set([modelId, ...models]);
    const reopenedCatalog = new SavedDesignOptionCatalog(reopenedStore, async (_principal: string, exact) => {
      const reader = exact === modelId ? reopenedBase.client : reopenedBranches.get(exact);
      return reader && allowed.has(exact) ? { actorId: jordan.id, canPublish: false, reader } : null;
    });
    expect(await reopenedCatalog.list("reader", modelId)).toMatchObject([{ id: second.receipt.digest }, { id: first.receipt.digest }]);
    expect(await reopenedCatalog.open("reader", modelId, first.receipt.digest)).toMatchObject({ state: "opened", entry: { publishedBy: ownerActor.id },
      evidence: { review: { options: expected([9, 12]) } } });
    expect(await reopenedCatalog.open("reader", "other-base", first.receipt.digest)).toEqual({ state: "not_available" });
    const selection = { batchId: first.receipt.digest, left: choose(first.receipt.options[0]!), right: choose(first.receipt.options[1]!) };
    // Changing a picker while the host is reading must not turn the saved pair into a self-comparison.
    const picker = structuredClone(selection);
    const pending = reopenedCatalog.comparePair("reader", modelId, picker);
    Object.assign(picker.right, picker.left);
    expect(await pending).toMatchObject({ state: "compared", selection });
    const exact = await reopenedCatalog.comparePair("reader", modelId, selection);
    expect(exact).toMatchObject({ state: "compared", selection, frozenBase: pin(frozenBase), briefDigest: first.receipt.briefDigest,
      evidence: { changedNativeIds: ["staging"], rows: [{ id: "shell", change: "unchanged" }, { id: "service", change: "unchanged" },
        { id: "staging", change: "outline_changed", leftArea: { value: 9 }, rightArea: { value: 12 }, rightMinusLeftArea: { kind: "area", value: 3 } }] } });
    if (exact.state !== "compared") throw new Error("Missing exact comparison");
    expect(exact.evidence.rows[1]!.commonOriginOutline[0]).toEqual(exact.evidence.rows[1]!.commonOriginOutline[1]);
    expect(await reopenedCatalog.comparePair("reader", modelId, { ...selection, left: selection.right, right: selection.left }))
      .toMatchObject({ state: "compared", evidence: { rows: [{ id: "shell" }, { id: "service" }, { id: "staging", rightMinusLeftArea: { value: -3 } }] } });
    expect(await reopenedCatalog.comparePair("reader", modelId, { ...selection, right: { ...selection.right, revision: selection.right.revision + 1 } }))
      .toEqual({ state: "not_available" });
    expect(await reopenedCatalog.comparePair("reader", modelId, { ...selection, right: choose(second.receipt.options[0]!) }))
      .toEqual({ state: "not_available" });
    expect(await reopenedCatalog.comparePair("reader", modelId, { ...selection, right: selection.left })).toEqual({ state: "not_available" });
    expect(await reopenedCatalog.comparePair("reader", "other-base", selection)).toEqual({ state: "not_available" });

    const restoredSelections = new SavedDesignOptionSelections(reopenedCatalog, new InMemorySavedOptionSelectionStore(stored.decisions));
    const reopenedDecision = await restoredSelections.reopen("reader", modelId, recorded.record.id);
    expect(reopenedDecision).toMatchObject({ state: "reopened", record: recorded.record,
      comparison: { evidence: { changedNativeIds: ["staging"], rows: [{ id: "shell" }, { id: "service" },
        { id: "staging", leftArea: { value: 9 }, rightArea: { value: 12 } }] } } });
    expect(await restoredSelections.record("reader", modelId, accepted)).toEqual({ state: "not_available" });
    expect(await restoredSelections.reopen("reader", "other-base", recorded.record.id)).toEqual({ state: "not_available" });
    allowed.delete(models[0]!);
    expect(await restoredSelections.reopen("reader", modelId, recorded.record.id)).toEqual({ state: "not_available" });
    expect(await reopenedCatalog.comparePair("reader", modelId, selection)).toEqual({ state: "not_available" });
    expect(await reopenedCatalog.list("reader", modelId)).toMatchObject([{ id: second.receipt.digest }]);
    expect(await reopenedCatalog.open("reader", modelId, first.receipt.digest)).toEqual({ state: "not_available" });
    expect(await reopenedCatalog.open("reader", modelId, "sha256:" + "1".repeat(64))).toEqual({ state: "not_available" });
    await restarted.registry.deleteVersion(models[3]!, options[3]!.saved.versionId);
    expect(await reopenedCatalog.list("reader", modelId)).toEqual([]);
    expect(await reopenedCatalog.open("reader", modelId, second.receipt.digest)).toEqual({ state: "not_available" });
    expect(await restarted.main.store.head()).toEqual(baseline);
    for (const target of ["base", "option"] as const) {
      const { digest: _digest, ...body } = structuredClone(second.receipt);
      const saved = target === "base" ? body.frozenBase : body.options[1]!.saved;
      saved.savedBy = "unverified-actor";
      const forged = canonicalJson({ ...body, digest: "sha256:" + sha256HexOf(canonicalJson(body)) });
      expect(compareSavedDesignOptionBatches(second.serialized, forged)).toMatchObject({ state: "not_compared" });
      expect(await reopenSavedDesignOptionBatch(baseReader.client, fresh, forged))
        .toMatchObject({ state: "not_reviewed", reason: expect.stringMatching(/revalidated/) });
    }
    expectAnswer(await author.client.request({ type: "version_delete", versionId: frozenBase.versionId }), "version_deleted");
    expect(await reopenSavedDesignOptionBatch(baseReader.client, fresh, first.serialized)).toMatchObject({ state: "not_reviewed" });
    expect(await host.main.store.head()).toEqual(baseline);
  } finally {
    clients.forEach((client) => client.dispose());
    await rm(dir, { recursive: true, force: true });
  }
});
