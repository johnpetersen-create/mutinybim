/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * `building.roofInterface` (#2348): one roof's plan area minus openings, access/clearance reservations,
 * placed equipment footprints from part geometry, curb/penetration status, and supplied mass or weight
 * kept strictly separate with source pins. Read-only on a saved revision.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  equipment,
  runScript,
  sliceModel,
  units,
  type RoofInterfaceReport,
  type RoofInterfaceSpec,
} from "@permitzip/bim-script";
import roofInterfaceExample from "../examples/roof-interface";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
const FEATURES = serverProtocol().features;

const sha256 = (c: string) => "sha256:" + c.repeat(64);
const sha384 = (c: string) => "sha384:" + c.repeat(96);
const pin = (id: string, digest: string, locator = "Sheet M-101, note 1") => ({ underlayId: id, digest, locator });

const SUBMITTAL = pin("submittal-page", sha256("a"), "RTU submittal, weights & curb");
const ACCESS_DOC = pin("access-page", sha256("b"), "Roof access & clearance diagram");
const ROOF_DOC = pin("roof-doc", sha256("c"), "Structural roof plan S-201");
const RTU_TYPE = "builtin:panelboard-225@1";
const READS = ["roof-1", "rtu-1", "submittal-page", "access-page", "roof-doc", "missing-page"];

async function fixture() {
  let head: ModelState = { modelId: "roof-interface-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true, partTypes: [RTU_TYPE] },
    parameters: {},
    run(ctx) {
      const L2 = building.level(ctx, { id: "L2", name: "Roof Level", elevation: units.m(6) });
      // 10 m x 8 m roof (80 m²) with one 2 m x 1 m opening (2 m²) -> 78 m² net plan area.
      ctx.edit({
        type: "create_element",
        kind: "architecture.roof",
        elementId: "roof-1",
        levelId: L2,
        placement: {
          kind: "area",
          outline: [
            { x: 0, y: 0 },
            { x: 10000, y: 0 },
            { x: 10000, y: 8000 },
            { x: 0, y: 8000 },
          ],
          holes: [[
            { x: 1000, y: 1000 },
            { x: 3000, y: 1000 },
            { x: 3000, y: 2000 },
            { x: 1000, y: 2000 },
          ]],
        },
        size: { thicknessMm: 200 },
        values: { "architecture.roof_form": "shed", "architecture.slope_rise": 0.02, "architecture.slope_direction_deg": 90 },
      });
      equipment.place(ctx, { id: "rtu-1", level: L2, type: RTU_TYPE, at: { x: units.m(6), y: units.m(5) }, mark: "RTU-1" });
      for (const p of [SUBMITTAL, ACCESS_DOC, ROOF_DOC]) {
        ctx.edit({
          type: "place_underlay",
          underlayId: p.underlayId,
          levelId: L2,
          source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest },
        });
      }
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "roof-setup" });
  if (out.kind !== "edits") throw new Error("Failed to build roof fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: RoofInterfaceSpec, ids = READS, edit = false) {
  const script = defineScript({
    kind: "layout",
    reads: { ids, levels: true, kinds: ["part_type"] },
    parameters: {},
    run(ctx) {
      if (edit) ctx.edit({ type: "set_parameters", id: "rtu-1", scope: "instance", values: { aic: 10000 } });
      ctx.report("Roof interface", building.roofInterface(ctx, spec));
    },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "roof-interface" });
}

async function reportOf(head: ModelState, spec: RoofInterfaceSpec): Promise<RoofInterfaceReport> {
  const res = await review(head, spec);
  if (res.kind !== "edits") throw new Error(`Expected read-only report, got ${res.kind}`);
  expect(res.steps).toBe(0);
  return res.report?.[0]?.value as RoofInterfaceReport;
}

const FULL: RoofInterfaceSpec = {
  roofId: "roof-1",
  roofSource: ROOF_DOC,
  reserve: [
    { id: "walk-1", kind: "access", label: "Service walkway", area: units.of("area", 6, "m2"), source: ACCESS_DOC },
    {
      id: "clear-1",
      kind: "clearance",
      label: "Service clearance zone",
      outline: [
        { x: units.m(4), y: units.m(3) },
        { x: units.m(6), y: units.m(3) },
        { x: units.m(6), y: units.m(4.5) },
        { x: units.m(4), y: units.m(4.5) },
      ],
      source: ACCESS_DOC,
    },
  ],
  installations: [
    {
      id: "RTU-1",
      label: "Rooftop packaged unit",
      partId: "rtu-1",
      curb: { stated: "14 in insulated curb", openingIndex: 0, source: SUBMITTAL },
      mass: { value: units.of("mass", 500, "kg"), source: SUBMITTAL },
      weight: { value: units.of("force", 4.9, "kN"), source: SUBMITTAL },
      powerBasis: { note: "480V 3ph 25A circuit per panel schedule", source: SUBMITTAL },
    },
  ],
};

describe("building.roofInterface", () => {
  it("reads net roof plan area minus openings, reservations, equipment footprint, and pinned mass/weight kept apart", async () => {
    const head = await fixture();
    const before = JSON.stringify(head);
    const report = await reportOf(head, { ...FULL, expected: { modelId: head.modelId, revision: head.revision } });

    expect(report.schema).toBe("roof-interface-handoff/1");
    expect(report.purpose).toBe("interface_handoff_only");
    expect(report.snapshot).toEqual({ modelId: head.modelId, revision: head.revision });
    expect(report.state).toBe("ready_for_review");
    expect(report.missing).toEqual([]);
    expect(report.digest).toMatch(/^sha256:[a-f0-9]{64}$/);

    // Roof area: 80 m² gross - 2 m² opening = 78 m² net
    expect(report.roof).toMatchObject({
      id: "roof-1",
      state: "read",
      levelId: "L2",
      levelElevation: { kind: "length", unit: "mm", value: 6000 },
      openingCount: 1,
      grossPlanArea: { kind: "area", unit: "m2", value: 80 },
      openingsArea: { kind: "area", unit: "m2", value: 2 },
      netPlanArea: { kind: "area", unit: "m2", value: 78 },
      form: "shed",
      slope: { directionDeg: 90, rise: 0.02 },
      source: { status: "pinned" },
    });

    // Reservations: 6 m² + (2m x 1.5m = 3 m²) = 9 m², both pinned
    expect(report.reservations).toHaveLength(2);
    expect(report.reservations[0]).toMatchObject({ id: "walk-1", area: { value: 6, unit: "m2" }, evidenced: true, source: { status: "pinned" } });
    expect(report.reservations[1]).toMatchObject({ id: "clear-1", area: { value: 3, unit: "m2" }, evidenced: true, source: { status: "pinned" } });
    expect(report.summary.reservedPlanArea).toEqual({ kind: "area", unit: "m2", value: 9 });
    expect(report.summary.evidencedReservationCount).toBe(2);

    // Also verify sha384 algorithm-agile digest pins work against a saved underlay carrying sha384
    const accessEl = head.elements["access-page"];
    if (accessEl?.kind !== "drawing_underlay") throw new Error("Expected access-page underlay");
    const sha384Digest = sha384("b");
    const head384: ModelState = {
      ...head,
      elements: { ...head.elements, "access-page": { ...accessEl, source: { ...accessEl.source!, sourceDigest: sha384Digest } } },
    };
    const r384 = await reportOf(head384, {
      ...FULL,
      reserve: [{ id: "walk-1", kind: "access", label: "Walkway", area: units.of("area", 6, "m2"), source: pin("access-page", sha384Digest) }],
    });
    expect(r384.reservations[0]?.source?.status).toBe("pinned");
    expect(r384.reservations[0]?.evidenced).toBe(true);

    // Installation: modeled vs supplied kept apart; mass (kg) and weight (kN) kept separate
    const inst = report.installations[0];
    expect(inst?.state).toBe("ready_for_review");
    expect(inst?.modeled.state).toBe("read");
    expect(inst?.modeled.onRoofPlan).toBe("inside");
    expect(inst?.modeled.roofSurfaceZ).not.toBeNull();
    expect(inst?.modeled.roofSurfaceZ?.value).toBeGreaterThan(6200);
    expect(inst?.modeled.footprint.length).toBe(4);
    expect(inst?.modeled.footprintArea?.value).toBeGreaterThan(0);
    expect(inst?.supplied.mass).toMatchObject({ value: { kind: "mass", unit: "kg", value: 500 }, evidenced: true });
    expect(inst?.supplied.weight).toMatchObject({ value: { kind: "force", unit: "kN", value: 4.9 }, evidenced: true });
    expect(inst?.supplied.curb).toMatchObject({ openingIndex: 0, openingMatchesModel: true, evidenced: true });
    expect(report.summary.evidencedMassTotal).toEqual({ kind: "mass", unit: "kg", value: 500 });
    expect(report.summary.evidencedMassRows).toBe(1);
    expect(report.summary.evidencedWeightTotal).toEqual({ kind: "force", unit: "kN", value: 4.9 });
    expect(report.summary.evidencedWeightRows).toBe(1);
    expect(JSON.stringify(head)).toBe(before);
  });

  it("flags stale, missing, and unverified pins and never counts unpinned mass or weight", async () => {
    const head = await fixture();
    const report = await reportOf(head, {
      ...FULL,
      roofSource: pin("roof-doc", sha256("f")), // stale
      reserve: [{ id: "walk-1", kind: "access", label: "Walkway", area: units.of("area", 4, "m2"), source: pin("missing-page", sha256("1")) }],
      installations: [
        {
          id: "RTU-1",
          label: "RTU",
          partId: "rtu-1",
          curb: { stated: "Curb", openingIndex: 4, source: pin("submittal-page", sha256("a"), "  ") }, // bad index + blank locator -> unverified
          mass: { value: units.of("mass", 500, "kg"), source: pin("submittal-page", sha256("9")) }, // stale
        },
      ],
    });
    expect(report.state).toBe("unverified");
    expect(report.roof.source?.status).toBe("stale");
    expect(report.reservations[0]?.source?.status).toBe("missing");
    expect(report.reservations[0]?.evidenced).toBe(false);
    expect(report.installations[0]?.supplied.curb?.openingMatchesModel).toBe(false);
    expect(report.installations[0]?.supplied.curb?.source?.status).toBe("unverified");
    expect(report.installations[0]?.supplied.mass?.evidenced).toBe(false);
    expect(report.summary.evidencedMassTotal).toBeNull();
    expect(report.summary.evidencedMassRows).toBe(0);
    expect(report.missing.some((m) => m.includes("roof opening index 4"))).toBe(true);
    expect(report.missing.some((m) => m.includes("mass source pin is stale"))).toBe(true);
  });

  it("detects equipment footprints placed outside the roof or over a roof opening", async () => {
    const head = await fixture();
    const part = head.elements["rtu-1"];
    if (part?.kind !== "part") throw new Error("Expected rtu-1 part");
    // Place rtu-1 directly over the roof opening (1000..3000, 1000..2000)
    const overHole: ModelState = {
      ...head,
      elements: { ...head.elements, "rtu-1": { ...part, position: { x: 2000, y: 1500 } } },
    };
    const rHole = await reportOf(overHole, FULL);
    expect(rHole.installations[0]?.modeled.onRoofPlan).toBe("over_opening");
    expect(rHole.state).toBe("unverified");
    expect(rHole.missing.some((m) => m.includes("overlaps an opening"))).toBe(true);

    // Place rtu-1 outside the roof (x = 15000)
    const outside: ModelState = {
      ...head,
      elements: { ...head.elements, "rtu-1": { ...part, position: { x: 15000, y: 4000 } } },
    };
    const rOut = await reportOf(outside, FULL);
    expect(rOut.installations[0]?.modeled.onRoofPlan).toBe("outside");
    expect(rOut.missing.some((m) => m.includes("lies outside roof"))).toBe(true);
  });

  it("withholds coordinates for planned parts or missing levels and never revives deleted part types", async () => {
    const head = await fixture();
    const plannedRes = withUpgradePolicy(() => true, () => executeCommand(head, { type: "unplace_part", partId: "rtu-1" }));
    if (!plannedRes.ok) throw new Error(plannedRes.error.message);
    const planned = await reportOf({ ...plannedRes.model, revision: (head.revision + 1) as Revision }, FULL);
    expect(planned.installations[0]?.modeled).toMatchObject({ state: "planned_not_placed", at: null, footprint: [], onRoofPlan: "unknown" });
    expect(planned.missing.some((m) => m.includes("planned but not yet placed"))).toBe(true);

    // Deleted stored part_type must not fall back to builtin
    const typeEl = head.elements[RTU_TYPE];
    if (typeEl?.kind !== "part_type") throw new Error("Expected saved part_type");
    const removedType = { ...typeEl, deleted: true };
    const delTypeModel: ModelState = { ...head, elements: { ...head.elements, [RTU_TYPE]: removedType } };
    const delType = await reportOf(delTypeModel, FULL);
    expect(delType.installations[0]?.modeled.state).toBe("no_part_type");
    expect(delType.missing.some((m) => m.includes("no available part type"))).toBe(true);
  });

  it("refuses edited models, revision mismatches, unread elements, and unknown options", async () => {
    const head = await fixture();
    await expect(review(head, FULL, READS, true)).rejects.toThrow(/saved model without proposing edits/);
    await expect(review(head, { ...FULL, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
    await expect(review(head, FULL, READS.filter((id) => id !== "submittal-page"))).rejects.toThrow(/Include "submittal-page" in reads.ids/);
    await expect(review(head, { ...FULL, bogusOption: 1 } as unknown as RoofInterfaceSpec)).rejects.toThrow(/bogusOption/);
    await expect(review(head, { ...FULL, installations: [{ ...FULL.installations[0]!, extra: 1 } as never] })).rejects.toThrow(/extra/);
  });

  it("runs the roof-interface worked example cleanly on the saved Showcase without editing the model", async () => {
    const model = showcase();
    const before = JSON.stringify(model.elements);
    const out = await runScript(roofInterfaceExample, {
      slice: sliceModel(model, roofInterfaceExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:showcase-roof-interface",
    });
    if (out.kind !== "edits") throw new Error("Expected read-only report");
    expect(out.steps).toBe(0);
    const report = out.report?.find((r) => r.label === "Full roof interface report")?.value as RoofInterfaceReport | undefined;
    if (!report) throw new Error("Expected full roof interface report");
    expect(report.schema).toBe("roof-interface-handoff/1");
    expect(report.roof).toMatchObject({ id: "roof-east-flat", state: "read", openingCount: 1, slopeZonesCount: 5 });
    expect(report.roof.netPlanArea?.value).toBeLessThan(report.roof.grossPlanArea?.value ?? 0);
    expect(report.installations[0]?.modeled).toMatchObject({ partId: "rtu-1", state: "read", mark: "RTU-1", onRoofPlan: "inside" });
    expect(report.installations[0]?.modeled.untypedWeightParams.length).toBeGreaterThan(0);
    expect(report.installations[0]?.supplied.mass?.source.status).toBe("missing");
    expect(report.state).toBe("unverified");
    expect(JSON.stringify(model.elements)).toBe(before);
  });
});
