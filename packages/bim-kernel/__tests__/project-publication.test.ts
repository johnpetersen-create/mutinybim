import { DEFAULT_SETTINGS, PROJECT_PARAMETERS_FEATURE, PROJECT_PUBLICATION_FEATURE, asRevision, buildSheetSceneFor, commandSchema, executeCommand, preparePublicationReview, projectParameterId,
  projectParametersOf, projectPublicationMetadataOf, publicationRegistryKey, sceneToSvg, sheetFieldValues, withUpgradePolicy,
  type Command, type ModelState, type PublicationClaim } from "../src";

const source = { documentId: "practice-brief", revision: "02",
  digest: "sha256:fa2ee134ff539474ba407a18cd99666f07c54daa9eb7951056c61f2f52f189df", locator: { kind: "page" as const, page: 2 } };
const empty: ModelState = { modelId: "synthetic-project", revision: asRevision(14), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const publicClaims: readonly PublicationClaim[] = [
  { field: "client_address", state: "masked", source },
  { field: "site_location", state: "confirmed", source, value: "Fictional Parcel West", reviewRef: "site-r2", use: "draft-paper" },
  { field: "official_contact", state: "confirmed", source, value: "Confirmed internal contact", reviewRef: "contact-r2", use: "registry-only" },
  { field: "contract_id", state: "unconfirmed", source, aliasOf: "drawing_project_code" },
  { field: "drawing_project_code", state: "confirmed", source, value: "SAMPLE-A17", reviewRef: "title-r2", use: "draft-paper" },
];
const draft = { number: "G-705", name: "Synthetic draft" };

function run(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

describe("source-reviewed project publication metadata", () => {
  it("does not print registry-only data, masked bytes or unconfirmed aliases", () => {
    const masked = { ...publicClaims[0]!, value: "Masked secret address" };
    const alias = { ...publicClaims[3]!, value: "Candidate contract code" };
    const prepared = preparePublicationReview(empty, { claims: [masked, alias, publicClaims[1], publicClaims[2], publicClaims[4]], draft });
    expect(prepared.report.fields).toEqual([
      expect.objectContaining({ field: "client_address", state: "masked", source }),
      expect.objectContaining({ field: "site_location", state: "confirmed", value: "Fictional Parcel West" }),
      expect.objectContaining({ field: "official_contact", state: "confirmed", use: "registry-only" }),
      expect.objectContaining({ field: "contract_id", state: "unconfirmed", aliasOf: "drawing_project_code" }),
      expect.objectContaining({ field: "drawing_project_code", state: "confirmed", value: "SAMPLE-A17" }),
    ]);
    expect(prepared.report.draft?.fields).toEqual({ address: "Fictional Parcel West", client_correspondence_address: "WITHHELD",
      official_project_contact: "WITHHELD", contract_id: "NOT CONFIRMED", contract_number: "WITHHELD", project_number: "SAMPLE-A17" });
    expect(JSON.stringify(prepared.report)).not.toMatch(/Masked secret address|Candidate contract code|Confirmed internal contact/);
    expect(JSON.stringify(prepared.claims)).not.toMatch(/Masked secret address|Candidate contract code/);
  });

  it("commits an independent native registry while leaving pre-existing sheet fields untouched", () => {
    const project = run(empty, { type: "set_project_parameters", values: { address: "Legacy location", project_number: "LEGACY-ID" } });
    const model = run(project, { type: "create_sheet", sheetId: "past-sheet", number: "A-001", name: "Past design" });
    const past = model.elements["past-sheet"];
    if (!past || past.kind !== "sheet") throw new Error("Missing sheet fixture");
    const before = sheetFieldValues(model, past);
    const reviewed = preparePublicationReview(model, { claims: publicClaims, draft });
    const exact: Command = { type: "set_project_publication", claims: [...reviewed.claims], draft,
      expectedRevision: model.revision, reviewDigest: reviewed.report.digest };
    const next = run(model, exact);
    expect(projectPublicationMetadataOf(next)).toEqual(publicClaims);
    expect(next.elements[projectParameterId(publicationRegistryKey("client_address"))]).toMatchObject({
      entry: { value: "", publication: { field: "client_address", state: "masked", source } },
    });
    expect(projectParametersOf(next).values).toEqual({ address: "Legacy location", project_number: "LEGACY-ID" });
    expect(next.elements["past-sheet"]).toBe(past);
    expect(sheetFieldValues(next, past)).toEqual(before);
    const nextDraft = run(next, { type: "create_sheet", sheetId: "draft", number: draft.number, name: draft.name,
      fields: { ...reviewed.report.draft!.fields, issue_purpose: "DRAFT / NOT ISSUED" },
    });
    const paper = nextDraft.elements.draft;
    if (!paper || paper.kind !== "sheet") throw new Error("Missing draft fixture");
    expect(sheetFieldValues(nextDraft, paper)).toMatchObject({ address: "Fictional Parcel West", project_number: "SAMPLE-A17",
      client_correspondence_address: "WITHHELD", contract_id: "NOT CONFIRMED" });
  });

  it("preserves an existing custom publication_contract_id and keeps it editable after recording evidence", () => {
    const key = "publication_contract_id";
    const legacy = run(empty, commandSchema.parse({
      type: "set_project_parameters", define: [{ key, label: "Legacy ID", valueType: "text" }], values: { [key]: "Original" },
    }));
    const before = legacy.elements[projectParameterId(key)];
    expect(before).toBeDefined();
    const review = preparePublicationReview(legacy, { claims: publicClaims, draft });
    const saved = run(legacy, commandSchema.parse({ type: "set_project_publication", claims: review.claims,
      draft, expectedRevision: legacy.revision, reviewDigest: review.report.digest }));
    expect(saved.elements[projectParameterId(key)]).toBe(before);
    expect(projectParametersOf(saved).values[key]).toBe("Original");
    expect(projectPublicationMetadataOf(saved)).toEqual(publicClaims);
    const edited = run(saved, { type: "set_project_parameters", values: { [key]: "Renamed" } });
    expect(projectParametersOf(edited).values[key]).toBe("Renamed");
    expect(projectPublicationMetadataOf(edited)).toEqual(publicClaims);
  });

  it("refuses to replace an unrelated record already occupying a publication ID", () => {
    const id = projectParameterId(publicationRegistryKey("contract_id"));
    const occupied = run(empty, { type: "create_sheet", sheetId: id, number: "X-1", name: "Unrelated sheet" });
    const review = preparePublicationReview(occupied, { claims: publicClaims });
    const outcome = withUpgradePolicy(() => true, () => executeCommand(occupied, { type: "set_project_publication",
      claims: [...review.claims], expectedRevision: occupied.revision, reviewDigest: review.report.digest }));
    expect(outcome).toMatchObject({ ok: false, error: { code: "already_exists", elementIds: [id] } });
    expect(projectPublicationMetadataOf(occupied)).toEqual([]);
    expect(occupied.elements[id]?.kind).toBe("sheet");
  });

  it("validates tagged source digests and preserves their algorithm through the native command", () => {
    const withDigest = (digest: string) => [{ field: "client_address", state: "masked", source: { ...source, digest } }];
    for (const digest of [source.digest, "sha384:" + "b".repeat(96), "sha512:" + "c".repeat(128)]) {
      const claims = withDigest(digest);
      const review = preparePublicationReview(empty, { claims });
      const saved = run(empty, commandSchema.parse({ type: "set_project_publication", claims,
        expectedRevision: empty.revision, reviewDigest: review.report.digest }));
      expect(projectPublicationMetadataOf(saved)).toEqual(claims);
    }
    for (const digest of ["a".repeat(64), "sha512:" + "f".repeat(64), "sha1:" + "a".repeat(40)]) {
      expect(() => preparePublicationReview(empty, { claims: withDigest(digest) })).toThrow("valid publication fields");
    }
  });

  it("invalidates the reviewed target, revision or source hash and refuses legacy escape routes", () => {
    const review = preparePublicationReview(empty, { claims: publicClaims, draft });
    const cmd = { type: "set_project_publication" as const, claims: [...review.claims], draft,
      expectedRevision: empty.revision, reviewDigest: review.report.digest };
    const check = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(model, command));
    expect(check({ ...empty, revision: asRevision(15) }, cmd)).toMatchObject({ ok: false, error: { message: expect.stringContaining("model changed") } });
    expect(check(empty, { ...cmd, draft: { ...draft, number: "X-999" } })).toMatchObject({ ok: false, error: { message: expect.stringContaining("target draft changed") } });
    const changed = publicClaims.map((claim) => claim.field === "site_location" ? { ...claim, source: { ...source, digest: "sha256:" + "a".repeat(64) } } : claim);
    expect(check(empty, { ...cmd, claims: [...changed] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("facts") } });
    for (const missing of [PROJECT_PARAMETERS_FEATURE, PROJECT_PUBLICATION_FEATURE]) {
      expect(withUpgradePolicy((feature) => feature !== missing, () => executeCommand(empty, cmd)))
        .toMatchObject({ ok: false, error: { message: expect.stringContaining("does not keep publication evidence") } });
    }
    expect(check(empty, { type: "set_project_parameters", values: { [publicationRegistryKey("contract_id")]: "unsafe route" } }))
      .toMatchObject({ ok: false, error: { message: expect.stringContaining("reviewed publication metadata") } });
    expect(() => preparePublicationReview(empty, { claims: [publicClaims[0], publicClaims[0]] })).toThrow("one disposition");
  });

  it("keeps an earlier contract number off the new paper without changing older sheets", () => {
    const project = run(empty, commandSchema.parse({
      type: "set_project_parameters", define: [{ key: "contract_number", label: "Contract number", valueType: "text" }],
      values: { contract_number: "OLD-778" },
    }));
    const model = run(project, { type: "create_sheet", sheetId: "past", number: "A-001", name: "Past drawing" });
    const render = (state: ModelState, id: string) => sceneToSvg(buildSheetSceneFor(state, id, { projectName: "Sample" }));
    const before = render(model, "past");
    expect(before).toContain("OLD-778");
    for (const claim of [
      { field: "contract_id", source, state: "masked" },
      { field: "contract_id", source, state: "unconfirmed", aliasOf: "drawing_project_code" },
      { field: "contract_id", source, state: "confirmed", use: "draft-paper", value: "APPROVED-42", reviewRef: "review-2" },
    ] as const) {
      const review = preparePublicationReview(model, { claims: [claim], draft });
      const next = run(model, { type: "create_sheet", sheetId: "fresh", ...draft, fields: { ...review.report.draft!.fields } });
      const drawn = render(next, "fresh");
      expect(drawn).not.toContain("OLD-778");
      expect(review.report.draft!.fields.contract_number).toBe("WITHHELD");
      if (claim.state === "confirmed") expect(drawn).toContain("APPROVED-42");
      expect(render(next, "past")).toContain("OLD-778");
    }
  });

  it("overrides old sheet fallbacks in a new draft when a value is missing or masked", () => {
    const model = run(empty, { type: "set_project_parameters", values: { address: "Earlier published site", project_number: "EARLIER-CODE" } });
    const reviewed = preparePublicationReview(model, { claims: [{ field: "site_location", state: "masked", source }], draft });
    const next = run(model, { type: "create_sheet", sheetId: "draft", number: draft.number, name: draft.name, fields: { ...reviewed.report.draft!.fields } });
    const paper = next.elements.draft;
    if (!paper || paper.kind !== "sheet") throw new Error("Missing draft fixture");
    expect(sheetFieldValues(next, paper)).toMatchObject({ address: "WITHHELD", project_number: "NOT CONFIRMED" });
    expect(JSON.stringify(reviewed.report)).not.toMatch(/Earlier published site|EARLIER-CODE/);
  });
});
