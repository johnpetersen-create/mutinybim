/**
 * @jest-environment node
 *
 * i9-import-on-branch and i9-import-is-server-only: opening a linked model
 * as a proposal makes a new branch from Main's head and lands the converted
 * records on it in chunks (server-only `import_elements` revisions, the
 * person's name on each); Main never changes; Cancel closes the half-made
 * branch; a client can't send `import_elements`; and the person who opened
 * the proposal may edit it with only read access to Main, nobody else.
 *
 * Fails on round 8b's code: there was no import command, no server path to
 * land one and no proposal owner.
 */
import { DEFAULT_SETTINGS, IMPORT_OBJECT_EVIDENCE_PER_OUTCOME, IMPORT_SERVER_ONLY_REFUSAL, asRevision, executeCommand, gatedRecordFeatures, hostVoidsOf, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { exportIfc, readIfcSource, readStep } from "@permitzip/bim-ifc";
import { defineScript, ifc, runScript, sliceModel } from "@permitzip/bim-script";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Log, twoLevels } from "../../../../packages/bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs } from "../../../../packages/bim-ifc/__tests__/a13a-ifc-support";
import { architectureAndStructure, hostModel, IfcText, strictDrainSlopeHost } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { material, segment, start } from "../../../../packages/bim-ifc/__tests__/revit-mep-fixtures";
import commercialKitchen from "../../../../packages/bim-script/examples/commercial-kitchen-dwv-grease";
import { ImportService, InMemoryImportRuns, fetchAndRead, landImportOnBranch, proposalOwnerCanWrite, type ImportLandDeps, type RunningConvert } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function main(): ModelState {
  return { ...hostModel(), modelId: "site-1" };
}

function source(collectObjectEvidence = true) {
  return readIfcSource(architectureAndStructure().text, { sourceId: "ver-arch-1", label: "Main St shell", disciplines: ["architecture", "structure"], collectObjectEvidence });
}

function depsFor(host: InMemoryBranchHost): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

describe("i9-import-on-branch", () => {
  it("lands every converted record on a new branch in chunks, as the person; Main is unchanged", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const result = await landImportOnBranch(depsFor(host), { main: before, source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Proposal: Main St shell", actor: rao, chunkSize: 3 });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    // Round 14 A14 + plain rectangular beam widthMm/depthMm: the 300 × 500 beam converts natively
    // alongside the roof and stair, so 10 records land in 4 chunks of 3 (3+3+3+1).
    expect(result.revisions).toBe(4);
    expect(result.landed).toBe(10);
    const branch = await host.open(result.branch.modelId);
    const head = await branch?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.map((e) => e.kind).sort()).toEqual(["architecture.roof", "architecture.stair", "beam", "column", "level", "opening", "room", "slab", "wall", "wall"]);
    const receipt = result.report.objectEvidence;
    expect(receipt?.total).toBe(10);
    expect(receipt?.landing).toEqual({ modelId: result.branch.modelId, revision: head?.revision });
    expect(receipt?.rows).toHaveLength(10);
    const byName = new Map(receipt?.rows.map((row) => [row.name, row]));
    const wall = byName.get("Wall A");
    const archSource = source();
    const sourceWall = archSource.products.find((product) => product.name === "Wall A");
    expect(wall).toMatchObject({ outcome: "converted", sourceId: sourceWall?.sourceId, entity: "IfcWall", classLabel: "Walls" });
    expect(wall?.outcome === "converted" && wall.objectChecks).toMatchObject([
      { field: "class", outcome: "preserved", sourceValue: { value: "IfcWall" } },
      { field: "storey", outcome: "not-carried", branchValue: null },
    ]);
    expect(wall?.outcome === "converted" && head?.elements[wall.elementId]).toMatchObject({ kind: "wall", provenance: { ifcGlobalId: sourceWall?.sourceId } });
    expect(byName.get("B1")).toMatchObject({ outcome: "converted", entity: "IfcBeam" });
    expect(byName.get("Storefront")).toMatchObject({ outcome: "unreadable", entity: "IfcCurtainWall", sourceId: expect.stringMatching(/^[0-9A-Za-z_$]{22}$/), reason: expect.stringMatching(/no shape of its own/) });
    const changes = await branch?.store.changesSince(result.branch.baseRevision);
    expect(changes?.map((c) => [c.command.type, c.actor.name])).toEqual([["import_elements", "J. Rao"], ["import_elements", "J. Rao"], ["import_elements", "J. Rao"], ["import_elements", "J. Rao"]]);
    // Main: same revision, none of the imported records.
    const after = await host.main.store.head();
    expect(after.revision).toBe(before.revision);
    expect(Object.keys(after.elements).some((id) => id.startsWith("imp."))).toBe(false);
    expect(result.branch).toMatchObject({ baseModelId: "site-1", name: "Proposal: Main St shell", createdBy: rao.id, state: "open" });
  });

  it("reads the landed wall in a script against the same plain IFC values without editing the proposal", async () => {
    const host = await InMemoryBranchHost.start(main());
    const file = source();
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source: file,
      referenceId: "ref-arch", sourceKey: "v1", branchName: "Read the object", actor: rao });
    if (result.status !== "done") throw new Error("No proposal");
    const row = result.report.objectEvidence?.rows.find((r) => r.name === "Wall A");
    const product = file.products.find((r) => r.name === "Wall A");
    const branch = await host.open(result.branch.modelId);
    if (!branch || !product?.verifiedStoreyId || row?.outcome !== "converted") throw new Error("Wall A did not land");
    const head = await branch.store.head();
    const id = row.elementId;
    const run = async (given: Parameters<typeof ifc.importChecks>[2]) => {
      const script = defineScript({
        kind: "layout", reads: { ids: [id], levels: true }, parameters: {},
        run(ctx) {
          const read = ifc.importChecks(ctx, id, given);
          ctx.report("Checks", read.checks.map((c) => [c.field, c.status, c.file, c.landed]));
        },
      });
      return runScript(script, {
        slice: sliceModel(head, script.manifest.reads, [], [...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()]),
        values: {}, scriptHash: "sha256:import-object-checks",
      });
    };
    const report = await run({ entity: "IfcWall", storeyId: product.verifiedStoreyId });
    expect(report.report?.[0]?.value).toEqual([
      ["class", "preserved", "IfcWall", "IfcWall"],
      ["storey", "not_carried", product.verifiedStoreyId, null],
    ]);
    await expect(run({ storyId: product.verifiedStoreyId } as never)).rejects.toThrow(/storyId.*storeyId/);
    await expect(run([] as never)).rejects.toThrow(/needs what the file says/);
    expect((await branch.store.head()).revision).toBe(head.revision);
  });

  it("marks a duplicate converted source id even when the colliding unreadable object is beyond the receipt sample", async () => {
    const text = IfcText.start("mm");
    text.storey("Level 1", 0);
    text.wall("Level 1", "Converted wall", [0, 0], 6000, 200, 3000);
    const read = () => readIfcSource(text.text(), { sourceId: "duplicate-source", label: "Duplicate test", disciplines: ["architecture"], collectObjectEvidence: true });
    const productId = read().products.find((p) => p.name === "Converted wall")!.sourceId;
    for (let i = 0; i < IMPORT_OBJECT_EVIDENCE_PER_OUTCOME; i++) {
      text.add("IFCWALL", `${text.guid()},$,'Unread before duplicate',$,$,$,$,$,.STANDARD.`);
    }
    text.add("IFCWALL", `'${productId}',$,'Unread duplicate',$,$,$,$,$,.STANDARD.`);
    const parsed = read();
    expect(parsed.unreadableObjects?.some((row) => row.sourceId === productId)).toBe(false);
    expect(parsed.duplicateSourceIds).toEqual([productId]);
    const host = await InMemoryBranchHost.start(main());
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source: parsed,
      referenceId: "ref-duplicate", sourceKey: "dup", branchName: "Duplicate source", actor: rao });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    expect(result.report.objectEvidence?.rows.find((row) => row.sourceId === productId))
      .toMatchObject({ outcome: "converted", ambiguousSource: true });
    expect(result.report.objectEvidence?.rows.find((row) => row.sourceId === productId)).not.toHaveProperty("objectChecks");
  });

  it("Cancel between chunks closes the half-made branch and leaves Main alone", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    let progressed = 0;
    const result = await landImportOnBranch(depsFor(host), {
      main: before,
      source: source(),
      referenceId: "ref-arch",
      sourceKey: "v1",
      branchName: "Stopped",
      actor: rao,
      chunkSize: 2,
      onProgress: () => void (progressed += 1),
      isCancelled: () => progressed >= 2,
    });
    expect(result.status).toBe("cancelled");
    expect(result.report.objectEvidence).toBeUndefined();
    const branches = await host.registry.list("site-1");
    expect(branches.map((b) => b.state)).toEqual(["closed"]);
    expect((await host.main.store.head()).revision).toBe(before.revision);
  });

  it("reports what could not convert even when no proposal could be made", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const archSource = source();
    const curvedBeam = archSource.products
      .filter((product) => product.name === "B1")
      .map((product) => ({ ...product, geometry: { ...product.geometry, extrusions: [], unread: "a curved surface" } }));
    const answer = await landImportOnBranch(depsFor(host), {
      main: before,
      source: { ...archSource, products: curvedBeam },
      referenceId: "ref-arch",
      sourceKey: "v1",
      branchName: "Proposal with no conversion",
      actor: rao,
    });
    expect(answer.status).toBe("nothing");
    expect(await host.registry.list("site-1")).toHaveLength(0);
    expect(answer.report.objectEvidence?.rows.map((row) => row.outcome).sort()).toEqual(["linked", "unreadable"]);
  });

  it("compares only measured wall fields after landing and keeps unread values separate from a changed value", async () => {
    const text = IfcText.start("mm");
    text.storey("Level 1", 0);
    const west = text.wall("Level 1", "West wall", [0, 0], 6000, 200, 3000);
    text.wall("Level 1", "East wall", [0, 2000], 6000, 200.04, 3000);
    text.pset("Pset_WallCommon", [west], { IsExternal: true, LoadBearing: "yes", FireRating: "1 HR" });
    const source = readIfcSource(text.text(), { sourceId: "ver-wall", label: "Sample walls", disciplines: ["architecture"], collectObjectEvidence: true });
    const host = await InMemoryBranchHost.start(main());
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source, referenceId: "ref-wall", sourceKey: "v1", branchName: "Proposal: walls", actor: rao });
    expect(result.status).toBe("done");
    const byName = new Map(result.report.objectEvidence?.rows.map((row) => [row.name, row]));
    const westRow = byName.get("West wall");
    expect(westRow?.outcome).toBe("converted");
    expect(westRow?.outcome === "converted" && westRow.fieldChecks).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Wall thickness", outcome: "preserved", sourceValue: { kind: "length", unit: "mm", value: 200 }, branchValue: { kind: "length", unit: "mm", value: 200 } }),
      expect.objectContaining({ sourceField: "Pset_WallCommon.IsExternal", outcome: "preserved", sourceValue: { kind: "boolean", value: true }, branchValue: { kind: "boolean", value: true } }),
      expect.objectContaining({ sourceField: "Pset_WallCommon.LoadBearing", outcome: "unread", sourceValue: null, branchValue: null }),
    ]));
    expect(westRow?.outcome === "converted" && westRow.fieldChecks?.map((row) => row.sourceField)).not.toContain("Pset_WallCommon.FireRating");
    expect(byName.get("East wall")).toMatchObject({
      outcome: "converted",
      fieldChecks: [expect.objectContaining({ label: "Wall thickness", outcome: "changed", sourceValue: { kind: "length", unit: "mm", value: 200.04 }, branchValue: { kind: "length", unit: "mm", value: 200 } })],
    });
  });
});

it.each([
  "untouched", "turned", "window-as-drawn", "offset", "ambiguous", "unread-placement", "no-host", "unfilled-void", "unmeasured-axis", "missing-placement", "wrong-placement",
  "upper-storey", "raised-bottom", "rotated-body", "reversed-axis", "width-not-longer", "square-body", "unread-body",
] as const)("checks independent opening geometry and host against the landed branch (%s)", async (variant) => {
  const drawn = variant === "window-as-drawn";
  const turned = variant === "turned" || drawn || variant === "upper-storey";
  const expected = turned ? { x: 0, y: 1500 } : { x: 1500, y: 0 };
  const native = twoLevels("opening-fidelity");
  native.ok({ type: "create_element", elementId: "w1", levelId: variant === "upper-storey" ? "L2" : "L1", kind: "wall", size: { thicknessMm: variant === "width-not-longer" ? 1200 : 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: turned ? { x: 0, y: 6000 } : { x: 6000, y: 0 } } });
  native.ok({ type: "create_hosted", elementId: "fill1", kind: "opening", openingType: drawn ? "window" : "door", mark: "O-1", hostId: "w1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 1200 }, values: turned ? { "opening.sill_mm": 900 } : {} });
  const exported = exportIfc({ model: native.head, project: { id: "opening-fidelity", name: "Synthetic opening" }, timeStamp: "2026-11-25T00:00:00" });
  const file = readStep(exported.text);
  const [opening] = ofType(file, drawn ? "IFCWINDOW" : "IFCDOOR");
  const [fill] = ofType(file, "IFCRELFILLSELEMENT");
  const [voidLink] = ofType(file, "IFCRELVOIDSELEMENT");
  if (!opening || !fill || !voidLink) throw new Error("the fixture must export the filler and its relationship");
  const placement = file.entities.get(ref(opening, 5));
  const axis = placement && file.entities.get(ref(placement, 1));
  if (!axis || !placement) throw new Error("the fixture must export the opening's placement");
  const shape = file.entities.get(ref(opening, 6));
  const rep = shape && file.entities.get(refs(shape, 2)[0] ?? -1);
  const solid = rep && file.entities.get(refs(rep, 3)[0] ?? -1);
  const profile = solid && file.entities.get(ref(solid, 0));
  if (!solid || !profile) throw new Error("the fixture must export a rectangular opening body");
  const wallGuid = exported.report.globalIds.w1;
  const openingGuid = exported.report.globalIds.fill1;
  const rewrite = (id: number, replacement: string, source = exported.text) => {
    const line = new RegExp(`^#${id}=.*;\r?$`, "m");
    if (!line.test(source)) throw new Error(`no STEP row #${id}`);
    return source.replace(line, () => replacement);
  };
  const text = variant === "offset" ? rewrite(ref(axis, 0), `#${ref(axis, 0)}=IFCCARTESIANPOINT((1500.,50.,0.));`)
    : variant === "raised-bottom" ? rewrite(ref(axis, 0), `#${ref(axis, 0)}=IFCCARTESIANPOINT((1500.,0.,75.));`)
    : variant === "rotated-body" || variant === "reversed-axis" ? rewrite(axis.id, `#${axis.id}=IFCAXIS2PLACEMENT3D(#${ref(axis, 0)},$,#999998);\n#999998=IFCDIRECTION((${variant === "rotated-body" ? "1.,1." : "-1.,0."},0.));`)
    : variant === "square-body" ? rewrite(profile.id, `#${profile.id}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,900.,900.);`)
    : variant === "unread-body" ? rewrite(solid.id, `#${solid.id}=IFCEXTRUDEDAREASOLID(#${profile.id},#999999,#${ref(solid, 2)},1200.);`)
    : variant === "ambiguous" ? rewrite(fill.id, `#${fill.id}=IFCRELFILLSELEMENT('0000000000000000000001',$,$,$,#${ref(fill, 4)},#${opening.id});\n#999999=IFCRELFILLSELEMENT('0000000000000000000002',$,$,$,#${ref(fill, 4)},#${opening.id});`)
    : variant === "unread-placement" ? rewrite(placement.id, `#${placement.id}=IFCLOCALPLACEMENT(#999999,#${axis.id});`)
    : variant === "missing-placement" ? rewrite(placement.id, "")
    : variant === "wrong-placement" ? rewrite(placement.id, `#${placement.id}=IFCCARTESIANPOINT((1500.,0.));`)
    // A valid 2D local placement resolves an origin, but cannot attest a full 3D frame.
    : variant === "unmeasured-axis" ? rewrite(axis.id, `#${axis.id}=IFCAXIS2PLACEMENT2D(#999997,$);\n#999997=IFCCARTESIANPOINT((1500.,0.));`)
    : variant === "unfilled-void" ? rewrite(fill.id, "")
    : variant === "no-host" ? rewrite(voidLink.id, "", rewrite(fill.id, ""))
    : exported.text;
  const opts = { sourceId: "ver-opening", label: "Synthetic opening", disciplines: ["architecture"] };
  const measured = readIfcSource(text, { ...opts, collectObjectEvidence: true });
  const ordinary = readIfcSource(text, opts);
  const ordinaryOpening = ordinary.products.find((p) => p.sourceId === openingGuid);
  const skipped = variant === "missing-placement" || variant === "wrong-placement";
  if (skipped) expect(ordinaryOpening).toBeUndefined();
  else {
    expect(ordinaryOpening).toBeDefined();
    expect(ordinaryOpening).not.toHaveProperty("verifiedOpeningHostId");
    expect(ordinaryOpening).not.toHaveProperty("measuredOpeningPlacement");
    expect(ordinaryOpening).not.toHaveProperty("measuredOpeningBody");
  }
  const host = await InMemoryBranchHost.start(main());
  const starting = await host.main.store.head();
  const result = await landImportOnBranch(depsFor(host), { main: starting, source: measured, referenceId: "ref-opening", sourceKey: "v1", branchName: "Proposal: opening", actor: rao });
  expect((await host.main.store.head()).revision).toBe(starting.revision);
  const row = result.report.objectEvidence?.rows.find((item) => item.sourceId === openingGuid);
  const wall = result.report.objectEvidence?.rows.find((item) => item.sourceId === wallGuid);
  if (skipped || variant === "unread-placement" || variant === "unfilled-void") {
    // An unplaced door leaves a cut too large to omit. Removing just the fill link
    // leaves an empty cut overlapping the door inferred at the same spot (#859).
    const cut = variant === "unfilled-void" ? "empty" : "unplaced";
    if (variant === "unread-placement") {
      expect(ordinaryOpening?.placement).toBeNull();
      expect(measured.products.find((p) => p.sourceId === openingGuid)?.placement).toBeNull();
    }
    expect(ordinary.products.find((p) => p.sourceId === wallGuid)?.features).toMatchObject([{ kind: cut }]);
    expect(result.status).toBe("nothing");
    expect(await host.registry.list("site-1")).toHaveLength(0);
    expect(wall).toMatchObject({
      outcome: "linked",
      reason: variant !== "unfilled-void" ? expect.stringContaining("would come in solid")
        : "an opening with nothing in it overlaps another opening in it, and a wall here keeps its openings apart",
    });
    if (skipped) expect(row).toMatchObject({ outcome: "unreadable" });
    else expect(row).toMatchObject({ outcome: "linked", reason: expect.stringContaining(variant === "unread-placement" ? "placement that is missing" : "wall it is in stays") });
    return;
  }
  expect(result.status).toBe("done");
  if (result.status !== "done") throw new Error("no proposal");
  // With neither a fill link nor a void the door still converts in the only wall it fits (#859).
  const hostUnread = variant === "ambiguous" || variant === "no-host";
  if (row?.outcome !== "converted") throw new Error("expected a converted opening");
  const mm = (value: number) => ({ kind: "length", unit: "mm", value });
  const guid = { kind: "global-id", value: wallGuid };
  const branch = await host.open(result.branch.modelId);
  const onBranch = (await branch?.store.head())?.elements[row.elementId];
  expect(onBranch).toMatchObject({ kind: "opening", position: expected, provenance: { ifcGlobalId: openingGuid } });
  if (wall?.outcome !== "converted") throw new Error("expected a converted wall");
  expect(onBranch).toHaveProperty("hostId", wall.elementId);
  // A window is written as the solids it is drawn with, and none of them alone is a rectangle to measure it by.
  const centreUnread = variant === "unmeasured-axis" || drawn;
  expect(row.fieldChecks).toEqual([
    expect.objectContaining({ label: "Host wall", outcome: hostUnread ? "unread" : "preserved", sourceValue: hostUnread ? null : guid, branchValue: guid }),
    expect.objectContaining({ label: "Plan centre X", outcome: centreUnread ? "unread" : "preserved", sourceValue: centreUnread ? null : mm(expected.x), branchValue: mm(expected.x) }),
    expect.objectContaining({ label: "Plan centre Y", outcome: centreUnread ? "unread" : variant === "offset" ? "changed" : "preserved", sourceValue: centreUnread ? null : mm(variant === "offset" ? 50 : expected.y), branchValue: mm(expected.y) }),
  ]);
  const bottom = variant === "upper-storey" ? 4900 : turned ? 900 : 0;
  const unreadGeometry = centreUnread || variant === "unread-body";
  const axisUnread = unreadGeometry || variant === "square-body";
  const deg = (value: number) => ({ kind: "angle", unit: "deg", value });
  const nativeAngle = turned ? 90 : 0;
  expect(row.openingGeometryChecks).toEqual([
    // A door raised in the file keeps that height as its sill, so its bottom is preserved.
    expect.objectContaining({ label: "Bottom elevation", outcome: unreadGeometry ? "unread" : "preserved", sourceValue: unreadGeometry ? null : mm(variant === "raised-bottom" ? 75 : bottom), branchValue: mm(variant === "raised-bottom" ? 75 : bottom) }),
    expect.objectContaining({ label: "Width axis in plan", outcome: axisUnread ? "unread" : variant === "rotated-body" ? "changed" : "preserved", sourceValue: axisUnread ? null : deg(variant === "rotated-body" ? 45 : nativeAngle), branchValue: deg(nativeAngle) }),
  ]);
});

it("lands a genuinely empty through-opening as one cut on the proposal wall", async () => {
  const native = twoLevels("empty-opening");
  native.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  native.ok({ type: "create_hosted", elementId: "pass", kind: "opening", openingType: "opening", mark: "O-1", hostId: "w1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 1200 }, values: { "opening.sill_mm": 450 } });
  const exported = exportIfc({ model: native.head, project: { id: "empty-opening", name: "Synthetic opening" }, timeStamp: "2026-11-25T00:00:00" });
  const source = readIfcSource(exported.text, { sourceId: "ver-opening", label: "Synthetic opening", disciplines: ["architecture"], collectObjectEvidence: true });
  const host = await InMemoryBranchHost.start(main());
  const before = await host.main.store.head();
  const result = await landImportOnBranch(depsFor(host), { main: before, source, referenceId: "ref-opening", sourceKey: "v1", branchName: "Proposal: empty opening", actor: rao });
  if (result.status !== "done") throw new Error("expected a proposal");
  expect(await host.main.store.head()).toEqual(before);
  const wall = result.report.objectEvidence?.rows.find((item) => item.sourceId === exported.report.globalIds.w1);
  if (wall?.outcome !== "converted") throw new Error("expected a converted wall");
  const branch = await host.open(result.branch.modelId);
  const head = await branch?.store.head();
  if (!head) throw new Error("expected a landed branch");
  const cuts = hostVoidsOf(head.elements, wall.elementId);
  expect(cuts).toHaveLength(1);
  const [cut] = cuts;
  if (!cut) throw new Error("missing wall cut");
  expect(head.elements[cut.elementId]).toMatchObject({
    kind: "opening", openingType: "opening", hostId: wall.elementId,
    provenance: { ifcGlobalId: exported.report.globalIds.pass },
  });
  const xs = cut.profile.map((p) => p.x);
  const ys = cut.profile.map((p) => p.y);
  expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([1050, 1950, 450, 1650]);
});

describe("i9-import-is-server-only", () => {
  it("the hub refuses a client's import_elements in plain words, and the kernel refuses it without the server's records", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const heard: string[] = [];
    const raw = { id: "raw-rao", send: (data: string) => heard.push(data) };
    host.main.hub.join(raw, { actorId: rao.id, canWrite: true });
    const forged = { type: "import_elements", sourceId: "ver-x", label: "Forged", chunk: 1, of: 1 };
    await host.main.hub.handle(raw, JSON.stringify({ type: "command", request: { idempotencyKey: "forged-import-1", baseRevision: before.revision, actor: rao, command: forged } }));
    await settle();
    const answers = heard.map((h): unknown => JSON.parse(h));
    expect(answers).toContainEqual({ type: "outcome", idempotencyKey: "forged-import-1", outcome: { status: "rejected", error: expect.objectContaining({ code: "forbidden", message: IMPORT_SERVER_ONLY_REFUSAL }) } });
    expect((await host.main.store.head()).revision).toBe(before.revision);
    const direct = executeCommand(before, { type: "import_elements", sourceId: "ver-x", label: "Forged", chunk: 1, of: 1 });
    expect(direct).toEqual({ ok: false, error: { code: "forbidden", message: IMPORT_SERVER_ONLY_REFUSAL, elementIds: [] } });
  });
});

describe("i9 proposal owner (product decision answer 7)", () => {
  it("the person who opened a proposal may edit it with read access to Main; another reader may not; Main never", async () => {
    const runs = new InMemoryImportRuns();
    await runs.create({ id: "11111111-1111-4111-8111-111111111111", baseModelId: "site-1", createdBy: rao.id, referenceId: "ref", sourceVersionId: "ver", sourceSha256: "a".repeat(64), hostJobId: null, status: "converting" });
    await runs.update("11111111-1111-4111-8111-111111111111", { status: "done", branchModelId: "site-1~abc" });
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: rao.id, canRead: true, canWrite: false })).toBe(true);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: "user-other", canRead: true, canWrite: false })).toBe(false);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: rao.id, canRead: false, canWrite: false })).toBe(false);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1", userId: rao.id, canRead: true, canWrite: false })).toBe(false);
  });
});

describe("i9 import service", () => {
  it.each(["saved", "rejected"])("waits for the terminal receipt before offering a size review (%s)", async (outcome) => {
    const t = start();
    const pipe = segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
    t.pset("Dimensions", [pipe.id], { Size: "15 mmø" });
    material(t, "Copper", [pipe.id]);
    t.pset("Mechanical", [pipe.id], { "System Classification": "Domestic Cold Water", "System Name": "Cold Water 1" });
    const text = t.text();
    const host = await InMemoryBranchHost.start(main());
    const runs = new InMemoryImportRuns();
    const update = runs.update.bind(runs);
    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    runs.update = async (id, patch) => {
      if (patch.report) {
        saving.resolve();
        await release.promise;
        if (outcome === "rejected") throw new Error("Test receipt unavailable");
      }
      await update(id, patch);
    };
    const service = new ImportService({
      runs, verify: async (token) => ({ userId: token }), canRead: async () => true,
      servedModelId: (m) => m, mainHead: () => host.main.store.head(), landDeps: () => depsFor(host),
      convert: ({ read }) => ({ result: Promise.resolve(readIfcSource(text, read)), cancel: () => undefined }),
      allowedSource: () => true,
    });
    const login = { userId: rao.id };
    const body = {
      name: "Water", personName: rao.name, referenceId: "ref-water", versionId: "ver-water-1",
      label: "Synthetic water", disciplines: ["plumbing"], sourceUrl: "https://example.invalid/water.ifc",
      sha256: createHash("sha256").update(text).digest("hex"),
    };
    const runId = await service.start("site-1", login, body, "test");
    try {
      await saving.promise;
      expect(await runs.get(runId)).toMatchObject({ status: "landing", report: null });
      expect(await service.progress(runId, login, "site-1")).toMatchObject({ status: "landing", report: null });
    } finally {
      release.resolve();
    }
    await settle();
    const finished = await service.progress(runId, login, "site-1");
    if (outcome === "rejected") {
      expect(finished).toMatchObject({ status: "failed", report: null, branch: null, error: expect.stringContaining("couldn't confirm") });
      expect((await runs.get(runId))?.report).toBeNull();
      return;
    }
    const group = finished?.report?.pipeSizeReview?.groups.find((g) => !g.reviewed);
    if (!group) throw new Error("Expected the stored review group");
    expect(finished?.status).toBe((await runs.get(runId))?.status);
    const retry = await service.start("site-1", login, {
      ...body, name: "Reviewed water", reviewPipeSizesFromRun: { runId, groupIds: [group.id] },
    }, "test");
    await settle();
    expect(await service.progress(retry, login, "site-1")).toMatchObject({ status: "done" });
  });

  it("uses only the starter's finished review for the same source bytes and exact selected groups", async () => {
    const seed = new Log({ modelId: "kitchen", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    const output = await runScript(commercialKitchen, {
      slice: sliceModel(seed.head, commercialKitchen.manifest.reads, [], [...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()]),
      values: {}, scriptHash: "sha256:import-kitchen-review",
    });
    if (output.kind !== "edits") throw new Error(`Fixture script: ${output.kind}`);
    for (const batch of output.batches) seed.ok(batch);
    const { text } = exportIfc({
      model: seed.head, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Synthetic kitchen" },
      timeStamp: "2026-11-12T00:00:00",
    });
    const sha256 = createHash("sha256").update(text).digest("hex");
    const host = await InMemoryBranchHost.start(strictDrainSlopeHost(main()));
    const runs = new InMemoryImportRuns();
    const service = new ImportService({
      runs, verify: async (token) => ({ userId: token }), canRead: async () => true,
      servedModelId: (m) => m, mainHead: () => host.main.store.head(), landDeps: () => depsFor(host),
      convert: ({ sha256: expected, read }) => {
        expect(expected).toBe(sha256);
        return { result: Promise.resolve(readIfcSource(text, read)), cancel: () => undefined };
      },
      allowedSource: () => true,
    });
    const login = { userId: rao.id };
    const body = {
      name: "Kitchen candidate", personName: rao.name, referenceId: "ref-kitchen", versionId: "ver-kitchen-1",
      label: "Synthetic kitchen", disciplines: ["plumbing"], sourceUrl: "https://example.invalid/kitchen.ifc", sha256,
      placement: { dx: 20, dy: -50, dz: 0, rotationDeg: 90 },
    };
    const waitForReport = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const run = await service.progress(id, login, "site-1");
        if (run?.status === "done" || run?.status === "failed") return run;
        await settle();
      }
      throw new Error("Import did not finish in the test");
    };
    const before = await host.main.store.head();
    const priorId = await service.start("site-1", login, body, "test");
    const prior = await waitForReport(priorId);
    const groups = prior.report?.pipeSlopeReview?.groups;
    expect(groups?.map((row) => row.status)).toEqual(["not_reviewed", "not_reviewed"]);
    const groupIds = groups?.map((row) => row.sourceGroupId) ?? [];
    const request = { ...body, name: "Kitchen reviewed", reviewSlopeFromRun: { runId: priorId, groupIds } };
    const refusedRequests: readonly [string, { userId: string }, typeof request][] = [
      ["site-1", { userId: "other-person" }, request],
      ["site-2", login, request],
      ["site-1", login, { ...request, referenceId: "different-reference" }],
      ["site-1", login, { ...request, versionId: "later-version" }],
      ["site-1", login, { ...request, sha256: "f".repeat(64) }],
      ["site-1", login, { ...request, disciplines: ["mechanical"] }],
      ["site-1", login, { ...request, placement: { ...body.placement, rotationDeg: 0 } }],
      ["site-1", login, { ...request, reviewSlopeFromRun: { runId: priorId, groupIds: ["000000000000000000001A"] } }],
    ];
    for (const [model, actor, candidate] of refusedRequests) {
      await expect(service.start(model, actor, candidate, "test")).rejects.toThrow("slope review no longer matches");
    }
    expect(runs.rows.size).toBe(1);
    const valid = await waitForReport(await service.start("site-1", login, request, "test"));
    expect(valid.status).toBe("done");
    expect(valid.report?.pipeSlopeReview?.groups.map((row) => row.status)).toEqual(["planned", "planned"]);
    const elementsOf = async (run: typeof valid) => Object.values((await (await host.open(run.branch?.modelId ?? ""))?.sequencer.head())?.elements ?? {});
    const elements = await elementsOf(valid);
    // Without the review, the destination's own rule finds two drains too flat: they land with their slope at import.
    const marked = (rows: typeof elements) => rows.filter((row) => row.kind === "run_segment" && row.provenance?.ifcSlopeAtImport !== undefined).length;
    expect([marked(await elementsOf(prior)), marked(elements)]).toEqual([2, 0]);
    expect(elements.filter((row) => row.kind === "mep_system" && row.design?.pipe?.slopes?.length)).toHaveLength(2);
    expect(await host.main.store.head()).toEqual(before);
  });

  it("lands a pipe of an unknown material only as the product this person chose for it from their own report", async () => {
    const t = start();
    const drain = segment(t, "IFCPIPESEGMENT", "Drain", [0, 0, 3100], [3000, 0, 3000], { r: 48.26 / 2 });
    t.pset("Mechanical", [drain.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "Plastic" });
    // The same material spelled another way, at a size only CPVC makes of the two products chosen below.
    const small = segment(t, "IFCPIPESEGMENT", "Small", [0, 1000, 3100], [3000, 1000, 3000], { r: 15.875 / 2 });
    t.pset("Mechanical", [small.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "PLASTIC" });
    const text = t.text();
    const body = {
      name: "Drains", personName: rao.name, referenceId: "ref-drain", versionId: "ver-drain-1",
      label: "Synthetic drains", disciplines: ["plumbing"], sourceUrl: "https://example.invalid/drain.ifc",
      sha256: createHash("sha256").update(text).digest("hex"),
    };
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const runs = new InMemoryImportRuns();
    const service = new ImportService({
      runs, verify: async (token) => ({ userId: token }), canRead: async () => true,
      servedModelId: (m) => m, mainHead: () => host.main.store.head(), landDeps: () => depsFor(host),
      convert: (input) => ({ result: fetchAndRead(input, async () => new Response(text)), cancel: () => undefined }),
      allowedSource: (url) => url === body.sourceUrl,
    });
    const server = createServer(async (req, res) => {
      await service.handle(req, res, new URL(req.url ?? "/", "http://localhost"));
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const post = async (values: object, status: number, user = rao.id) => {
      const response = await fetch(origin + "/models/site-1/import", {
        method: "POST", headers: { authorization: "Bearer " + user }, body: JSON.stringify({ ...body, ...values }),
      });
      const result = await response.json() as { runId: string };
      expect(response.status).toBe(status);
      return result.runId;
    };
    const finish = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const run = await service.progress(id, { userId: rao.id }, "site-1");
        if (run?.status === "done" || run?.status === "failed") return run;
        await settle();
      }
      throw new Error("Import did not finish in the test");
    };
    try {
      const prior = await finish(await post({}, 202));
      expect(prior.report?.pipeMaterialReview?.materials.map((m) => [m.wordings, m.count])).toEqual([[["Plastic", "PLASTIC"], 2]]);
      const offers = prior.report?.pipeMaterialReview?.materials[0]?.products ?? [];
      const pvc = offers.find((g) => g.product === "PVC DWV, schedule 40");
      const abs = offers.find((g) => g.product === "ABS DWV, schedule 40");
      const cpvc = offers.find((g) => g.product === "CPVC, SDR 11");
      if (!pvc || !abs || !cpvc) throw new Error("Missing a product offer");
      const choose = (groupIds: string[], runId = prior.runId) => ({ choosePipeMaterialsFromRun: { runId, groupIds } });
      await post(choose([pvc.id]), 409, "other-person");
      await post({ ...choose([pvc.id]), sha256: "f".repeat(64) }, 409);
      await post({ ...choose([pvc.id]), placement: { dx: 0, dy: 0, dz: 1, rotationDeg: 0 } }, 409);
      await post({ ...choose([pvc.id]), disciplines: ["plumbing", "mechanical"] }, 409);
      await post(choose([pvc.id, abs.id]), 409);
      await post(choose([pvc.id, cpvc.id]), 409);
      await post(choose([pvc.id, "unknown"]), 409);
      for (const ids of [[], ["x".repeat(2049)]]) await post(choose(ids), 400);
      const valid = await finish(await post({ ...choose([pvc.id]), name: "Chosen PVC" }, 202));
      expect(valid.status).toBe("done");
      expect(valid.report?.pipeMaterialReview?.materials[0]?.products).toContainEqual({ ...pvc, chosen: true, planned: 1 });
      const branch = await host.open(valid.branch?.modelId ?? "");
      const elements = Object.values((await branch?.sequencer.head())?.elements ?? {});
      expect(elements.flatMap((e) => e.kind === "run_segment" ? [[e.size, e.provenance?.importChoices]] : [])).toEqual([[
        { shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" },
        [{ kind: "pipe_material", fileMaterial: "Plastic", productId: pvc.productId, product: "PVC DWV, schedule 40" }],
      ]]);
      expect(await host.main.store.head()).toEqual(before);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("lands only the selected nominal pipe sizes on a proposal for the same person and file", async () => {
    const t = start();
    const pipes = [12.7, 12.8, 19.05].map((diameter, i) => {
      const pipe = segment(t, "IFCPIPESEGMENT", "Pipe", [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: diameter / 2 });
      t.pset("Dimensions", [pipe.id], { Size: i === 2 ? "20 mmø" : "15 mmø" });
      return pipe.id;
    });
    material(t, "Copper", pipes);
    t.pset("Mechanical", pipes, { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" });
    const text = t.text();
    const body = {
      name: "Water", personName: rao.name, referenceId: "ref-water", versionId: "ver-water-1",
      label: "Synthetic water", disciplines: ["plumbing", "mechanical"], sourceUrl: "https://example.invalid/water.ifc",
      sha256: createHash("sha256").update(text).digest("hex"),
    };
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const runs = new InMemoryImportRuns();
    let readable = true;
    let revokeOnRead = false;
    let revokeOnOpen = false;
    const makeService = () => new ImportService({
      runs, verify: async (token) => ({ userId: token }), canRead: async () => readable,
      servedModelId: (m) => m, mainHead: () => host.main.store.head(), landDeps: () => ({
        ...depsFor(host),
        openBranch: async (id) => {
          const branch = await depsFor(host).openBranch(id);
          if (revokeOnOpen) readable = false;
          return branch;
        },
      }),
      convert: (input) => ({ result: fetchAndRead(input, async () => {
        if (revokeOnRead) readable = false;
        return new Response(text);
      }), cancel: () => undefined }),
      allowedSource: (url) => url === body.sourceUrl,
    });
    const service = makeService();
    const server = createServer(async (req, res) => {
      await service.handle(req, res, new URL(req.url ?? "/", "http://localhost"));
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const post = async (values: object, status: number, user = rao.id, model = "site-1") => {
      const response = await fetch(origin + "/models/" + model + "/import", {
        method: "POST", headers: { authorization: "Bearer " + user }, body: JSON.stringify({ ...body, ...values }),
      });
      const result = await response.json() as { runId: string };
      expect(response.status).toBe(status);
      return result.runId;
    };
    const finish = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const run = await service.progress(id, { userId: rao.id }, "site-1");
        if (run?.status === "done" || run?.status === "failed") return run;
        await settle();
      }
      throw new Error("Import did not finish in the test");
    };
    try {
      // A first report can contain candidates even when the file yielded no records.
      const prior = await finish(await post({}, 202));
      const groups = prior.report?.pipeSizeReview?.groups;
      const half = groups?.find((g) => g.nominalMm === 12.7);
      expect(half).toMatchObject({ count: 2, outsideMm: 15.875, planned: 0, reviewed: false });
      if (!half) throw new Error("Missing copper group");
      const request = (groupIds: string[], runId = prior.runId) => ({ reviewPipeSizesFromRun: { runId, groupIds } });
      const selected = request([half.id]);
      await post(selected, 409, "other-person");
      await post(selected, 409, rao.id, "site-2");
      for (const changed of [{ referenceId: "other" }, { versionId: "new" }, { sha256: "f".repeat(64) }]) {
        await post({ ...selected, ...changed }, 409);
      }
      const originPlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 };
      for (const change of [{ dx: 1 }, { dy: -100 }, { dz: 50 }, { rotationDeg: 90 }]) {
        await post({ ...selected, placement: { ...originPlacement, ...change } }, 409);
      }
      await post({ ...selected, disciplines: ["plumbing"] }, 409);
      // A saved report from an older server can still be read. Without the
      // original placement, it cannot support a new clearance decision.
      const stored = (await runs.get(prior.runId))?.report;
      if (!stored || !prior.report) throw new Error("Expected a saved pipe review");
      expect(prior.report).not.toHaveProperty("reviewScope");
      const restored = makeService();
      const receipt = async () => (await restored.progress(prior.runId, { userId: rao.id }, "site-1"))?.report;
      await runs.update(prior.runId, { report: prior.report });
      expect(await receipt()).toEqual(prior.report);
      await post(selected, 409);
      await runs.update(prior.runId, { report: JSON.parse(JSON.stringify(stored)) as typeof stored });
      expect(await receipt()).toEqual(prior.report);
      await post(request([half.id, "unknown"]), 409);
      await post(request([half.id, half.id]), 409);
      for (const ids of [[], [""], ["x".repeat(513)], Array<string>(33).fill(half.id)]) await post(request(ids), 400);
      expect(runs.rows.size).toBe(1);

      const check = async (model: string, cancel = false) => {
        const path = origin + "/models/" + model + "/import/" + prior.runId + (cancel ? "/cancel" : "");
        const res = await fetch(path, { method: cancel ? "POST" : "GET", headers: { authorization: "Bearer " + rao.id } });
        await res.json();
        return res.status;
      };
      expect(await check("site-1")).toBe(200);
      expect(await check("site-2")).toBe(404);
      expect(await check("site-2", true)).toBe(404);
      readable = false;
      expect(await check("site-1")).toBe(404);
      expect(await check("site-1", true)).toBe(404);
      await post(selected, 403);
      readable = true;
      revokeOnRead = true;
      const revoked = await finish(await post(selected, 202));
      expect(revoked).toMatchObject({ status: "failed", report: null, branch: null });
      expect(await host.registry.list("site-1")).toEqual([]);
      revokeOnRead = false;
      readable = true;
      // If access ends after branch creation, a restored receipt must not offer
      // a link to the cancelled branch after the reviewer gets access back.
      revokeOnOpen = true;
      const interrupted = await finish(await post(selected, 202));
      expect(interrupted).toMatchObject({ status: "failed", report: null, branch: null });
      expect((await host.registry.list("site-1")).map(b => b.state)).toEqual(["closed"]);
      revokeOnOpen = false;
      readable = true;
      expect(await restored.progress(interrupted.runId, { userId: rao.id }, "site-1"))
        .toMatchObject({ status: "failed", report: null, branch: null });
      // The same set of disciplines and an explicit zero transform describe the same view.
      const valid = await finish(await post({ ...selected, name: "Reviewed copper",
        disciplines: ["mechanical", "plumbing"], placement: originPlacement }, 202));
      expect(valid.status).toBe("done");
      expect(valid.report?.pipeSizeReview?.groups).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: half.id, reviewed: true, planned: 2 }),
        expect.objectContaining({ nominalMm: 19.05, reviewed: false, planned: 0 }),
      ]));
      const branch = await host.open(valid.branch?.modelId ?? "");
      const elements = Object.values((await branch?.sequencer.head())?.elements ?? {});
      const sizes = elements.flatMap((e) => e.kind === "run_segment" && e.size.shape === "pipe" ? [e.size.nominalMm] : []);
      expect(sizes).toEqual([12.7, 12.7]);
      await post(request([half.id], valid.runId), 409);
      expect((await runs.get(prior.runId))?.report?.pipeSizeReview?.groups).toEqual(groups);
      expect(await host.main.store.head()).toEqual(before);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not submit any records if the branch cannot be recorded before the first chunk", async () => {
    const host = await InMemoryBranchHost.start(main());
    const runs = new InMemoryImportRuns();
    const update = runs.update.bind(runs);
    const base = depsFor(host);
    const openBranch = jest.fn(base.openBranch);
    const closeBranch = jest.fn(base.closeBranch);
    runs.update = async (id, patch) => {
      if (patch.branchModelId) throw new Error("cannot store the proposal id");
      await update(id, patch);
    };
    const open = () => new ImportService({
      runs,
      verify: async (token) => ({ userId: token }),
      canRead: async () => true,
      servedModelId: (m) => m,
      mainHead: () => host.main.store.head(),
      landDeps: () => ({ ...base, openBranch, closeBranch }),
      convert: ({ read }): RunningConvert => ({
        result: Promise.resolve(source(read.collectObjectEvidence ?? false)), cancel: () => {},
      }),
      allowedSource: () => true,
    });
    const owner = { userId: rao.id };
    const id = await open().start("site-1", owner, {
      name: "Proposal", personName: "J. Rao", referenceId: "ref-arch", versionId: "ver-arch-1", label: "Main St shell",
      disciplines: ["architecture"], sourceUrl: "https://example.invalid/storage/v1/object/sign/x", sha256: "b".repeat(64),
    }, "test");
    for (let i = 0; i < 20 && runs.rows.get(id)?.status !== "failed"; i++) await settle();
    expect(openBranch).not.toHaveBeenCalled();
    expect(closeBranch).toHaveBeenCalledTimes(1);
    expect(await runs.get(id)).toMatchObject({ status: "failed", landed: 0, branchModelId: null });
    expect(await runs.ownsProposal(closeBranch.mock.calls[0]![0], owner.userId)).toBe(false);
  });

  it.each([1, 2, 3])("recovers a completed proposal after %i missed final writes without replaying it", async (failures) => {
    const host = await InMemoryBranchHost.start(main());
    const runs = new InMemoryImportRuns();
    const update = runs.update.bind(runs);
    let attempts = 0;
    runs.update = async (id, patch) => {
      if (patch.status === "done" && ++attempts <= failures) throw new Error("receipt unavailable");
      await update(id, patch);
    };
    const open = () => new ImportService({
      runs,
      verify: async (token) => ({ userId: token }),
      canRead: async () => true,
      servedModelId: (m) => m,
      mainHead: () => host.main.store.head(),
      landDeps: () => depsFor(host),
      convert: ({ read }): RunningConvert => ({
        result: Promise.resolve(source(read.collectObjectEvidence ?? false)), cancel: () => {},
      }),
      allowedSource: () => true,
    });
    const owner = { userId: rao.id };
    const id = await open().start("site-1", owner, {
      name: "Proposal", personName: "J. Rao", referenceId: "ref-arch", versionId: "ver-arch-1", label: "Main St shell",
      disciplines: ["architecture"], sourceUrl: "https://example.invalid/storage/v1/object/sign/x", sha256: "b".repeat(64),
    }, "test");
    for (let i = 0; i < 20 && attempts < 2; i++) await settle();
    expect(attempts).toBe(2);
    const modelId = runs.rows.get(id)?.branchModelId ?? "";
    expect(await runs.ownsProposal(modelId, rao.id)).toBe(failures === 1);
    const reopened = open();
    expect(await reopened.progress(id, { userId: "other" }, "site-1")).toBeNull();
    expect(await reopened.progress(id, owner, "different-project")).toBeNull();
    if (failures === 3) {
      expect(await reopened.progress(id, owner, "site-1")).toMatchObject({ status: "landing", report: null });
      expect(await runs.ownsProposal(modelId, rao.id)).toBe(false);
    }
    expect(await reopened.progress(id, owner, "site-1")).toMatchObject({ status: "done", landed: 10, branch: { modelId }, report: { converted: 9 } });
    expect(await runs.get(id)).toMatchObject({ status: "done", branchModelId: modelId, report: { converted: 9 } });
    expect((await reopened.progress(id, owner, "site-1"))?.report).not.toHaveProperty("reviewScope");
    expect(runs.rows.get(id)?.report?.reviewScope).toBeDefined();
    expect(await proposalOwnerCanWrite(runs, { modelId, ...owner, canRead: true, canWrite: false })).toBe(true);
    expect(await proposalOwnerCanWrite(runs, { modelId, ...owner, canRead: false, canWrite: false })).toBe(false);
    expect(await proposalOwnerCanWrite(runs, { modelId, userId: "other", canRead: true, canWrite: false })).toBe(false);
    expect(await host.registry.list("site-1")).toHaveLength(1);
  });

  it("runs a conversion to a branch, reports progress to its starter only, and Cancel during conversion makes no branch", async () => {
    const host = await InMemoryBranchHost.start(main());
    const runs = new InMemoryImportRuns();
    let release: (() => void) | null = null;
    let mayRead = true;
    const service = new ImportService({
      runs,
      verify: async (token) => ({ userId: token }),
      canRead: async () => mayRead,
      servedModelId: (m) => m,
      mainHead: () => host.main.store.head(),
      landDeps: () => depsFor(host),
      convert: ({ read }): RunningConvert => {
        let cancel: (reason: Error) => void = () => undefined;
        const result = new Promise<ReturnType<typeof source>>((resolve, reject) => {
          cancel = reject;
          release = () => resolve(source(read.collectObjectEvidence ?? false));
        });
        return { result, cancel: () => cancel(new Error("stopped")) };
      },
      allowedSource: () => true,
    });
    const body = { name: "Proposal", personName: "J. Rao", referenceId: "ref-arch", versionId: "ver-arch-1", label: "Main St shell", disciplines: ["architecture"], sourceUrl: "https://example.invalid/storage/v1/object/sign/x", sha256: "b".repeat(64) };
    const runId = await service.start("site-1", { userId: rao.id }, body, "test");
    expect((await service.progress(runId, { userId: rao.id }, "site-1"))?.status).toBe("converting");
    expect(await service.progress(runId, { userId: "user-other" }, "site-1")).toBeNull();
    const releaseNow: () => void = release ?? (() => undefined);
    releaseNow();
    for (let i = 0; i < 20 && (await service.progress(runId, { userId: rao.id }, "site-1"))?.status !== "done"; i++) await settle();
    const done = await service.progress(runId, { userId: rao.id }, "site-1");
    expect(done).toMatchObject({ status: "done", landed: 10, report: { converted: 9 } });
    expect(done?.report?.objectEvidence?.rows.length).toBe(10);
    expect(await service.progress(runId, { userId: "user-other" }, "site-1")).toBeNull();
    expect(done?.branch?.modelId).toMatch(/^site-1~/);
    expect(runs.rows.get(runId)).toMatchObject({ status: "done", branchModelId: done?.branch?.modelId });
    expect(runs.rows.get(runId)?.report?.objectEvidence).toEqual(done?.report?.objectEvidence);

    expect(runs.rows.get(runId)?.hostJobId).toBeNull();

    // The host's own record of the import is kept with the run, under its current or its earlier wire name.
    const second = await service.start("site-1", { userId: rao.id }, { ...body, name: "Second", hoursJobId: "job-earlier-name" }, "test");
    expect(runs.rows.get(second)?.hostJobId).toBe("job-earlier-name");
    expect(service.cancel(second, { userId: "user-other" }, "site-1")).toBe(false);
    const server = createServer((req, res) => {
      void service.handle(req, res, new URL(req.url ?? "/", "http://localhost")).catch(() => res.destroy());
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No HTTP listener");
      const cancel = async (model: string, user: string) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/models/${model}/import/${second}/cancel`, {
          method: "POST", headers: { authorization: `Bearer ${user}` },
        });
        await response.text();
        return response.status;
      };
      expect(await cancel("site-1", "user-other")).toBe(404);
      expect(await cancel("site-2", rao.id)).toBe(404);
      mayRead = false;
      expect(await cancel("site-1", rao.id)).toBe(404);
      expect((await service.progress(second, { userId: rao.id }, "site-1"))?.status).toBe("converting");
      mayRead = true;
      expect(await cancel("site-1", rao.id)).toBe(200);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    for (let i = 0; i < 20 && (await service.progress(second, { userId: rao.id }, "site-1"))?.status === "converting"; i++) await settle();
    expect(await service.progress(second, { userId: rao.id }, "site-1")).toMatchObject({ status: "cancelled", branch: null, error: "Stopped. Nothing was converted and Main didn't change." });
    expect((await host.registry.list("site-1")).map((b) => b.name)).toEqual(["Proposal"]);
  });
});
