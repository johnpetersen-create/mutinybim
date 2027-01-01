// SPDX-License-Identifier: Apache-2.0
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import {
  asElementId,
  asRevision,
  canonicalJson,
  createPortableNativePackage,
  DEFAULT_BRANCH_APPROVALS,
  DEFAULT_SETTINGS,
  executeCommand,
  landImport,
  meshFileOf,
  meshFileRecord,
  PORTABLE_NATIVE_PACKAGE_FORMAT,
  PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION,
  readPortableNativePackage,
  serializePortableNativePackage,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
} from "../src";

function buildSyntheticModel(): ModelState {
  let model: ModelState = {
    modelId: "src-model-1",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, branchApprovals: "none" },
  };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(`command failed: ${res.error.message}`);
    model = res.model;
  };
  const roomOutline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
  apply({ type: "create_level", levelId: "level-1", name: "Level 1", elevationMm: 0 });
  apply({
    type: "add_architecture",
    levelId: "level-1",
    walls: [
      { wallId: "w-1", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: "w-2", start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: "w-3", start: { x: 6000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: "w-4", start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200, heightMm: 3000 },
    ],
    openings: [
      { openingId: "door-1", wallId: "w-1", kind: "door", offsetMm: 1500, widthMm: 915, heightMm: 2134, mark: "101" },
    ],
    rooms: [
      { roomId: "room-1", number: "101", name: "Studio", outline: roomOutline, heightMm: 3000 },
    ],
    casework: [],
  });
  return model;
}

describe("portable native model package", () => {
  it("round-trips a sanitized native snapshot with SHA-384 integrity and embedded mesh assets", async () => {
    const mesh = meshFileOf({
      positions: Float64Array.from([0, 0, 0, 500, 0, 0, 0, 500, 0, 0, 0, 500]),
      indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
    });
    const base = landImport(buildSyntheticModel(), [meshFileRecord(mesh.info)]).model;

    const pkg = createPortableNativePackage({
      model: base,
      source: { label: "Synthetic Office", scope: "branch", branchName: "branch-entry-study", revision: base.revision },
      exportedAt: "2026-12-30T12:00:00.000Z",
      meshFiles: [{ digest: mesh.info.digest, format: mesh.info.format, bytes: mesh.bytes }],
    });

    expect(pkg.format).toBe(PORTABLE_NATIVE_PACKAGE_FORMAT);
    expect(pkg.schemaVersion).toBe(PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION);
    expect(pkg.digest).toMatch(/^sha384:[a-f0-9]{96}$/);
    expect(pkg.model.revision).toBe(0);
    expect(pkg.model.settings.branchApprovals).toBe(DEFAULT_BRANCH_APPROVALS);
    expect(pkg.assets.embedded).toHaveLength(1);
    expect(pkg.assets.unbundled).toHaveLength(0);

    const serialized = serializePortableNativePackage(pkg);
    const read = await readPortableNativePackage(serialized);
    expect(read.ok).toBe(true);
    if (!read.ok) return;

    expect(read.source).toEqual({
      label: "Synthetic Office",
      scope: "branch",
      branchName: "branch-entry-study",
      revision: base.revision,
    });
    expect(read.model.elements["room-1"]).toBeDefined();
    expect(read.model.elements["door-1"]).toBeDefined();
    expect(read.model.revision).toBe(0);
    expect(read.embeddedAssets).toHaveLength(1);
    expect(read.embeddedAssets[0]?.digest).toBe(mesh.info.digest);
    expect(Buffer.from(read.embeddedAssets[0]?.bytes ?? [])).toEqual(Buffer.from(mesh.bytes));
    expect(read.issues).toEqual([]);
    expect(read.strippedForeignFields).toEqual([]);
  });

  it("strips private notes, authorship history, and foreign account/grant fields on export and import", async () => {
    const base = buildSyntheticModel();
    const withPrivateNote: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "det-1": {
          id: asElementId("det-1"),
          kind: "determination",
          version: 7,
          authoredRev: { determination: asRevision(7) },
          determination: {
            key: "review_note",
            value: "verified",
            subject: { kind: "room", id: asElementId("room-1") },
            inputs: [],
            basis: "manual",
            publicNote: "Public rationale stays",
            privateNote: "Confidential firm QA note must be stripped",
            privateNotes: [{ partyId: "org-secret", text: "Private org note" }],
          },
        } as unknown as BimElement,
      },
    };

    const pkg = createPortableNativePackage({
      model: withPrivateNote,
      source: { label: "Sanitized", scope: "main", revision: 7 },
    });
    const text = serializePortableNativePackage(pkg);
    expect(text).not.toContain("Confidential firm QA note");
    expect(text).not.toContain("Private org note");
    expect(text).toContain("Public rationale stays");

    // Simulate an adversarial uploaded package carrying top-level accounts, credentials, and grants.
    const adversarial = {
      ...pkg,
      accounts: [{ email: "victim@source.example", role: "owner" }],
      credentials: { token: "secret-token-123" },
      grants: [{ userId: "u-1", role: "edit" }],
      shares: [{ email: "other@source.example" }],
      privateCopyShares: [{ userId: "u-2", capability: "edit" }],
    };

    const read = await readPortableNativePackage(JSON.stringify(adversarial));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.strippedForeignFields).toEqual(["accounts", "credentials", "grants", "privateCopyShares", "shares"]);
    expect("accounts" in read.pkg).toBe(false);
    expect("credentials" in read.pkg).toBe(false);
    expect("grants" in read.pkg).toBe(false);
    expect(read.model.elements["det-1"]?.version).toBe(0);
    expect(read.model.elements["det-1"]?.authoredRev).toEqual({});
    expect(JSON.stringify(read.model)).not.toContain("Confidential firm QA note");
  });

  it("reports missing mesh files, unsupported asset formats, unbundled underlays, evidence, linked spaces, and missing packs", async () => {
    const mesh = meshFileOf({
      positions: Float64Array.from([0, 0, 0, 300, 0, 0, 0, 300, 0, 0, 0, 300]),
      indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
    });
    const base = landImport(buildSyntheticModel(), [meshFileRecord(mesh.info)]).model;
    const withRefs: ModelState = {
      ...base,
      settings: {
        ...base.settings,
        packs: [{ id: "vendor.custom-addon", version: "1.2.3" }],
      },
      elements: {
        ...base.elements,
        "underlay-1": {
          id: asElementId("underlay-1"),
          kind: "drawing_underlay",
          version: 0,
          authoredRev: {},
          levelId: asElementId("level-1"),
          source: { format: "pdf", provider: "workspace", ref: "upload-abc", page: 1, name: "A101-FloorPlan.pdf" },
        } as unknown as BimElement,
        "space-linked": {
          id: asElementId("space-linked"),
          kind: "space",
          version: 0,
          authoredRev: {},
          number: "S-1",
          name: "Linked Space",
          bounds: { kind: "none" },
          origin: { kind: "from_linked_room", linkId: "ifc-link-9", roomRef: "guid-42" },
        } as unknown as BimElement,
        "det-ev": {
          id: asElementId("det-ev"),
          kind: "determination",
          version: 0,
          authoredRev: {},
          determination: {
            key: "basis",
            value: "ok",
            subject: { kind: "room", id: asElementId("room-1") },
            inputs: [],
            basis: "manual",
            evidence: [{
              assetRef: "spec-pdf-7",
              digest: `sha384:${"a".repeat(96)}`,
              locator: { kind: "pdf_page", page: 2 },
              reading: "direct",
            }],
          },
        } as unknown as BimElement,
      },
    };

    // Export WITHOUT providing the mesh bytes (simulates missing mesh asset on source)
    const pkg = createPortableNativePackage({
      model: withRefs,
      source: { label: "Refs Model", scope: "main", revision: 1 },
    });

    // Inject an unsupported embedded asset entry and recompute a valid package digest.
    const futurePayload = {
      format: pkg.format,
      schemaVersion: pkg.schemaVersion,
      exportedAt: pkg.exportedAt,
      source: pkg.source,
      model: pkg.model,
      assets: {
        embedded: [
          {
            kind: "mesh_file",
            digest: `sha384:${"b".repeat(96)}`,
            format: "future_cad_v9",
            bytes: 4,
            encoding: "base64" as const,
            data: "AAAA",
          },
        ],
        unbundled: pkg.assets.unbundled,
      },
    };
    const partPayload = { ...futurePayload, model: { ...pkg.model, partialRead: true } };
    const part = await readPortableNativePackage(JSON.stringify({ ...partPayload, digest: sha384Digest(utf8Bytes(canonicalJson(partPayload))) }));
    expect(part).toMatchObject({ ok: false, code: "invalid_model", error: expect.stringContaining("only part of a model") });

    const futurePkg = { ...futurePayload, digest: sha384Digest(utf8Bytes(canonicalJson(futurePayload))) };

    const read = await readPortableNativePackage(JSON.stringify(futurePkg), {
      availablePackIds: new Set(["builtin.core"]),
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;

    const kinds = new Set(read.issues.map((i) => i.kind));
    expect(kinds.has("missing_mesh_file")).toBe(true);
    expect(kinds.has("unsupported_asset_format")).toBe(true);
    expect(kinds.has("unbundled_underlay")).toBe(true);
    expect(kinds.has("unbundled_linked_model")).toBe(true);
    expect(kinds.has("unbundled_evidence")).toBe(true);
    expect(kinds.has("missing_addon_pack")).toBe(true);
  });

  it("refuses tampered payloads, weak digests (sha256/md5/sha1), wrong format, wrong version, and oversized files", async () => {
    const pkg = createPortableNativePackage({
      model: buildSyntheticModel(),
      source: { label: "Valid", scope: "main", revision: 1 },
    });

    // Tampered payload
    const tampered = { ...pkg, source: { ...pkg.source, label: "Tampered" } };
    const rTampered = await readPortableNativePackage(JSON.stringify(tampered));
    expect(rTampered.ok).toBe(false);
    if (!rTampered.ok) expect(rTampered.code).toBe("digest_mismatch");

    // Weak digest algorithm (sha256)
    const weak = { ...pkg, digest: `sha256:${"0".repeat(64)}` };
    const rWeak = await readPortableNativePackage(JSON.stringify(weak));
    expect(rWeak.ok).toBe(false);
    if (!rWeak.ok) expect(rWeak.code).toBe("unsupported_digest");

    // Unsupported format
    const wrongFmt = { ...pkg, format: "mutinybim/other@1" };
    const rFmt = await readPortableNativePackage(JSON.stringify(wrongFmt));
    expect(rFmt.ok).toBe(false);
    if (!rFmt.ok) expect(rFmt.code).toBe("unsupported_format");

    // Unsupported schema version
    const wrongVer = { ...pkg, schemaVersion: 99 };
    const rVer = await readPortableNativePackage(JSON.stringify(wrongVer));
    expect(rVer.ok).toBe(false);
    if (!rVer.ok) expect(rVer.code).toBe("unsupported_version");

    // Oversized
    const rBig = await readPortableNativePackage(serializePortableNativePackage(pkg), { maxBytes: 10 });
    expect(rBig.ok).toBe(false);
    if (!rBig.ok) expect(rBig.code).toBe("too_large");
  });
});
