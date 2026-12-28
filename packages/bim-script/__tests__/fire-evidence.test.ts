// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { assemblyFireEvidenceReport } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, runScript, sliceModel, units, type AssemblyFireEvidenceSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const pin = (id: string, value: string) => ({ underlayId: id, digest: "sha256:" + value.repeat(64), locator: "Page 1, W1" });
const basis = pin("basis-page", "1"), listing = pin("test-page", "2");
const resistance = (minutes: number, criteria = "Example resistance test") => ({
  kind: "resistance" as const, duration: units.of("time", minutes, "min"), criteria,
});
const reaction = { kind: "reaction_to_fire" as const, classification: "Class B", system: "Example classification" };
const wholeAssembly = { source: listing, assemblyReference: "W-123", coverage: "assembly", performanceKind: "resistance" } as const;
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const READS = ["wall-1", "wall-2", "f-type", "roof-1", "slab-1", "glazing", "basis-page", "test-page", "gone-page", "missing-beam"];

async function fixture() {
  let head: ModelState = { modelId: "fire-evidence-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      ctx.edit({ type: "create_element_type", typeId: "f-type", name: "Example fire wall", forKinds: ["wall"], values: { "arch.fire_resistance": 1.5 } });
      ctx.edit({ type: "create_element", kind: "wall", elementId: "wall-1", levelId: L1, typeId: "f-type",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { heightMm: 3000 } });
      ctx.edit({ type: "create_element", kind: "wall", elementId: "wall-2", levelId: L1, typeId: "f-type", values: { "arch.fire_resistance": 2 },
        placement: { kind: "line", start: { x: 0, y: 5000 }, end: { x: 5000, y: 5000 } }, size: { heightMm: 3000 } });
      building.window(ctx, { wall: "wall-1", id: "glazing", along: units.m(1.5), width: units.m(1), height: units.m(1) });
      building.roof(ctx, { level: L1, id: "roof-1", points: [at(0, 0), at(5, 0), at(5, 5), at(0, 5)] });
      building.floor(ctx, { level: L1, id: "slab-1", points: [at(0, 0), at(5, 0), at(5, 5), at(0, 5)] });
      for (const p of [basis, listing]) ctx.edit({ type: "place_underlay", underlayId: p.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "fire-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: AssemblyFireEvidenceSpec, ids = READS) {
  const script = defineScript({
    kind: "layout", reads: { ids, levels: true }, parameters: {},
    run(ctx) { ctx.report("Fire evidence", checks.assemblyFireEvidence(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "fire-evidence" });
}

async function reportOf(head: ModelState, spec: AssemblyFireEvidenceSpec) {
  const result = await review(head, spec);
  if (result.kind !== "edits") throw new Error("Expected a read-only report.");
  expect(result.steps).toBe(0);
  return result.report?.[0]?.value;
}

describe("checks.assemblyFireEvidence", () => {
  it("attributes the rating to the parameter that supplied it, even when another is set", async () => {
    const head = await fixture();
    const wall = head.elements["wall-1"];
    if (wall?.kind !== "wall") throw new Error("Missing rated wall");
    const value = async (values: Record<string, string | number>) => reportOf({
      ...head, elements: { ...head.elements, [wall.id]: { ...wall, values } },
    }, { rows: [{ id: "W", role: "wall", participants: [wall.id] }] });
    expect(await value({ "arch.fire_rating": "45 min" })).toMatchObject({ rows: [{ participants: [
      { modelValue: { duration: { value: 90 }, source: "type", typeId: "f-type" } },
    ] }] });
    expect(await value({ "arch.fire_resistance": 0, "arch.fire_rating": "45 min" })).toMatchObject({ rows: [{ participants: [
      { modelValue: { duration: { value: 45 }, source: "instance" } },
    ] }] });
  });

  it("requires distinct physical members when calling the pack directly", async () => {
    const head = await fixture();
    const evidence = { requirement: { fire: resistance(60), basis },
      declaration: { fire: resistance(60), assemblyReference: "W-123" }, evidence: [wholeAssembly] };
    for (const role of ["assembly_join", "penetration"] as const) {
      const report = assemblyFireEvidenceReport(head, [
        { ...evidence, id: "duplicate", role, participants: ["wall-1", "wall-1"] },
        { ...evidence, id: "distinct", role, participants: ["wall-1", "wall-2"] },
      ]);
      expect(report.rows).toMatchObject([
        { state: "unverified", missing: expect.arrayContaining([expect.stringMatching(/unique element IDs/), expect.stringMatching(/both members/)]) },
        { state: "ready_for_review", missing: [] },
      ]);
    }
  });

  it("accepts evidence pages as sources but requires physical participants", async () => {
    const evidence = { requirement: { fire: resistance(60), basis },
      declaration: { fire: resistance(60), assemblyReference: "W-123" }, evidence: [wholeAssembly] };
    const report = await reportOf(await fixture(), { rows: [
      { ...evidence, id: "J", role: "assembly_join", participants: ["basis-page", "test-page"] },
      { ...evidence, id: "P", role: "penetration", participants: ["wall-1", "basis-page"] },
      { ...evidence, id: "S", role: "structural_protection", participants: ["f-type"] },
      { ...evidence, id: "W", role: "assembly_join", participants: ["wall-1", "wall-2"] },
    ] });
    expect(report).toMatchObject({ rows: [
      { state: "unverified", missing: expect.arrayContaining([expect.stringMatching(/both members/), expect.stringMatching(/basis-page, test-page/)]) },
      { state: "unverified", missing: expect.arrayContaining([expect.stringMatching(/both members/)]) },
      { state: "unverified", missing: [expect.stringMatching(/physical assembly members: f-type/)] },
      { state: "ready_for_review", missing: [] },
    ] });
  });

  it("never reports an ambiguous 90 as 5,400 minutes, and keeps explicit durations", async () => {
    const head = await fixture();
    const wall = head.elements["wall-1"];
    if (wall?.kind !== "wall") throw new Error("Missing wall");
    for (const [text, minutes] of [["90", null], ["90 min", 90], ["5-hour", 300], ["2", 120]] as const) {
      const member = { ...wall, values: { "arch.fire_resistance": 0, "arch.fire_rating": text } };
      const model = { ...head, elements: { ...head.elements, [wall.id]: member } };
      const report = await reportOf(model, { rows: [{ id: "W", role: "wall", participants: [wall.id] }] });
      const modelValue = minutes === null ? null : { duration: { value: minutes }, source: "instance" };
      expect(report).toMatchObject({ rows: [{ participants: [{ modelValue }] }] });
    }
  });

  it("cannot cite a removed participant or a removed drawing even when its old digest matches", async () => {
    const head = await fixture();
    const elements = { ...head.elements };
    for (const id of ["wall-1", basis.underlayId, listing.underlayId]) {
      const el = elements[id];
      if (!el) throw new Error("Missing test record");
      const removed = { ...el, deleted: true };
      elements[id] = removed;
    }
    const report = await reportOf({ ...head, elements }, { rows: [
      { id: "W", role: "wall", participants: ["wall-1"], requirement: { fire: resistance(60), basis },
        declaration: { fire: resistance(60), assemblyReference: "W-123" }, evidence: [wholeAssembly] },
    ] });
    expect(report).toMatchObject({ rows: [
      { state: "unverified", participants: [{ kind: null, modelValue: null }], requirement: { basis: { status: "missing" } }, evidence: [{ source: { status: "missing" } }] },
    ] });
  });

  it("distinguishes a source outside the script reads from a missing source", async () => {
    const head = await fixture();
    const spec = { rows: [{ id: "W", role: "wall" as const, participants: ["wall-1"], requirement: { fire: resistance(60), basis } }] };
    await expect(review(head, spec, READS.filter((id) => id !== basis.underlayId))).rejects.toThrow(/basis-page.*reads.ids/);
  });

  it("keeps the requirement, the declared assembly, the model's ratings and matching evidence apart", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const report = await reportOf(head, { expected: { modelId: head.modelId, revision: head.revision }, rows: [
      { id: "W-1", role: "wall", participants: ["wall-1"], requirement: { fire: resistance(60), basis },
        declaration: { fire: resistance(60), assemblyReference: "W-123" }, evidence: [wholeAssembly] },
      { id: "W-2", role: "wall", participants: ["wall-2"] },
      { id: "RF-1", role: "roof", participants: ["roof-1"], requirement: { fire: reaction, basis },
        declaration: { fire: reaction, assemblyReference: "RF-P1" },
        evidence: [{ ...wholeAssembly, assemblyReference: "RF-P1", performanceKind: "reaction_to_fire" }] },
    ] });
    expect(report).toMatchObject({
      schema: "assembly-fire-evidence/1", purpose: "evidence_review_only", snapshot: { modelId: head.modelId, revision: head.revision },
      rows: [
        { id: "W-1", state: "ready_for_review", missing: [],
          participants: [{ id: "wall-1", kind: "wall", modelValue: { duration: { kind: "time", value: 90, unit: "min" }, source: "type", typeId: "f-type" } }],
          requirement: { basis: { status: "pinned" }, fire: { duration: { value: 60, unit: "min" } } },
          declaration: { fire: { duration: { value: 60 } }, assemblyReference: "W-123" }, evidence: [{ source: { status: "pinned" } }] },
        // A rating written on the instance is reported as the instance's, without its type.
        { id: "W-2", state: "unverified", participants: [{ modelValue: { duration: { value: 120 }, source: "instance" } }],
          missing: ["No stated requirement.", "No declared performance and reference for the whole assembly.", "No pinned evidence for the whole assembly."] },
        { id: "RF-1", state: "ready_for_review", declaration: { fire: reaction } },
      ],
    });
    expect(report).not.toHaveProperty(["rows", 1, "participants", 0, "modelValue", "typeId"]);
    expect(JSON.stringify(head)).toEqual(before);
  });

  it("never promotes product, stale, wrong-measure, shorter or absent data to assembly evidence", async () => {
    const head = await fixture();
    const report = await reportOf(head, { rows: [
      { id: "P1", role: "penetration", participants: ["wall-1", "glazing"], requirement: { fire: resistance(90), basis },
        declaration: { fire: resistance(60), assemblyReference: "W-123" }, evidence: [{ ...wholeAssembly, coverage: "product_only" }] },
      { id: "G", role: "glazing", participants: ["glazing"], requirement: { fire: resistance(60), basis },
        declaration: { fire: reaction, assemblyReference: "G1" },
        evidence: [{ ...wholeAssembly, performanceKind: "reaction_to_fire", assemblyReference: "G1", source: pin("test-page", "9") }] },
      { id: "S", role: "structural_protection", participants: ["missing-beam"] },
      { id: "J", role: "assembly_join", participants: ["wall-1"] },
      { id: "F", role: "floor", participants: ["wall-1"], requirement: { fire: resistance(60, "Other test"), basis: pin("gone-page", "1") },
        declaration: { fire: resistance(60), assemblyReference: "F-1" } },
    ] });
    expect(report).toMatchObject({ rows: [
      { state: "unverified", missing: [expect.stringMatching(/shorter/), expect.stringMatching(/Only product evidence/)] },
      { state: "unverified", evidence: [{ source: { status: "stale" } }], missing: [expect.stringMatching(/different measures/), expect.stringMatching(/whole assembly/)] },
      { state: "unverified", participants: [{ id: "missing-beam", kind: null, modelValue: null }], missing: expect.arrayContaining(["Not in the model: missing-beam."]) },
      { state: "unverified", missing: expect.arrayContaining([expect.stringMatching(/both members/)]) },
      { state: "unverified", requirement: { basis: { status: "missing" } },
        missing: expect.arrayContaining([expect.stringMatching(/modeled floor/), "The requirement's source pin is missing.", expect.stringMatching(/test methods differ/)]) },
    ] });
  });

  it("checks pins with any accepted digest algorithm against the saved underlay", async () => {
    const head = await fixture();
    const sheet = head.elements[basis.underlayId];
    if (sheet?.kind !== "drawing_underlay") throw new Error("Missing source sheet.");
    // Model the saved read directly. The drawing command has its own upload format.
    const digest = "sha384:" + "c".repeat(96);
    const saved: ModelState = { ...head, elements: { ...head.elements, [sheet.id]: { ...sheet, source: { ...sheet.source, sourceDigest: digest } } } };
    const pins = [digest, "sha512:" + "c".repeat(128), "sha1:" + "c".repeat(40), "md5:" + "c".repeat(32)];
    const report = await reportOf(saved, { rows: pins.map((value, i) => ({
      id: `W-${i}`, role: "wall" as const, participants: ["wall-1"], requirement: { fire: resistance(60), basis: { ...basis, digest: value } },
    })) });
    expect(report).toMatchObject({ rows: ["pinned", "stale", "unverified", "unverified"].map((status) => ({ requirement: { basis: { status } } })) });
  });

  it("refuses misspelled snapshot and source options before preparing a review", async () => {
    const head = await fixture();
    const row = { id: "W", role: "wall" as const, participants: ["wall-1"] };
    const bad = { rows: [row], expecetd: { modelId: head.modelId, revision: 0 } };
    await expect(review(head, bad)).rejects.toThrow(/expecetd.*expected/);
    const source = { ...listing, locater: "page 10" };
    await expect(review(head, { rows: [{ ...row, evidence: [{ ...wholeAssembly, source }] }] })).rejects.toThrow(/locater.*locator/);
  });

  it("refuses a changed revision, edits in the same script and malformed rows", async () => {
    const head = await fixture();
    await expect(review(head, { expected: { modelId: head.modelId, revision: 0 }, rows: [{ id: "W", role: "wall", participants: ["wall-1"] }] }))
      .rejects.toThrow(/revision changed/);
    const edited = defineScript({
      kind: "layout", reads: { ids: READS, levels: true }, parameters: {},
      run(ctx) {
        ctx.edit({ type: "set_element_values", elementIds: ["wall-1"], values: { "arch.fire_resistance": 2 } });
        ctx.report("Fire evidence", checks.assemblyFireEvidence(ctx, { rows: [{ id: "W", role: "wall", participants: ["wall-1"] }] }));
      },
    });
    await expect(runScript(edited, { slice: sliceModel(head, edited.manifest.reads, [], FEATURES), values: {}, scriptHash: "fire-edited" }))
      .rejects.toThrow(/saved model without proposing edits/);
    await expect(review(head, { rows: [] })).rejects.toThrow(/one to 30/);
    await expect(review(head, { rows: [{ id: "W", role: "wall", participants: ["wall-1"] }, { id: "W", role: "wall", participants: ["wall-1"] }] }))
      .rejects.toThrow(/listed twice/);
    await expect(review(head, { rows: [{ id: "W", role: "wall", participants: ["wall-1", "wall-1"] }] })).rejects.toThrow(/unique element IDs/);
  });
});
