/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * `building.foundationHandoff` (#2348): selected pads with level and local position, anchor references as offsets
 * and modeled anchor assemblies, site coordinates ONLY when a saved site record names its CRS and vertical datum,
 * supplied reactions with their signs preserved, and geotechnical/structural basis gaps. Read-only on a saved revision.
 */
import { DEFAULT_SETTINGS, executeCommand, SITE_ID, withUpgradePolicy, type ModelState, type Revision, type SiteElement } from "@permitzip/bim-kernel";
import { ANCHOR_ASSEMBLY_CATEGORY, ANCHOR_ASSEMBLY_CLASS, ANCHOR_KEYS, encodePattern, encodeRods, rectangularPattern } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  runScript,
  sliceModel,
  units,
  type FoundationHandoffReport,
  type FoundationHandoffSpec,
} from "@permitzip/bim-script";
import foundationHandoffExample from "../examples/foundation-anchor-handoff";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
const FEATURES = serverProtocol().features;

const sha256 = (c: string) => "sha256:" + c.repeat(64);
const sha512 = (c: string) => "sha512:" + c.repeat(128);
const pin = (id: string, digest: string, locator = "Sheet S-101, table 1") => ({ underlayId: id, digest, locator });

const STRUCT_DOC = pin("struct-reactions", sha256("d"), "Reaction schedule, grid A");
const GEOTECH_DOC = pin("geotech-doc", sha256("e"), "Geotech report, section 3.1");
const READS = ["ftg-1", "ftg-2", "bp-1", "col-1", "struct-reactions", "geotech-doc", "missing-doc"];

async function fixture(siteMode: "defined" | "no_datum" | "no_crs" | "absent" = "defined") {
  let head: ModelState = { modelId: "foundation-handoff-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const rect = rectangularPattern(400, 300, { nx: 2, ny: 2, spacingXMm: 250, spacingYMm: 150 });
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      ctx.edit({
        type: "create_element",
        elementId: "col-1",
        levelId: L1,
        kind: "column",
        classId: "struct.column_steel",
        placement: { kind: "point", position: { x: 2000, y: 3000 } },
        size: { widthMm: 250, depthMm: 250 },
        values: { mark: "C1", "struct.section": "W10X49" },
      });
      ctx.edit({
        type: "create_element",
        elementId: "ftg-1",
        levelId: L1,
        kind: "component",
        category: "footing",
        classId: "struct.footing_pad",
        placement: { kind: "point", position: { x: 2000, y: 3000 } },
        baseOffsetMm: -200,
        size: { widthMm: 1500, depthMm: 1500 },
        values: { mark: "F1", "struct.footing_thickness_mm": 450 },
      });
      ctx.edit({ type: "set_element_supports", elementId: "ftg-1", supports: ["col-1"] });
      ctx.edit({
        type: "create_element",
        elementId: "ftg-2",
        levelId: L1,
        kind: "component",
        category: "footing",
        classId: "struct.footing_pad",
        placement: { kind: "point", position: { x: 6000, y: 3000 } },
        baseOffsetMm: -200,
        size: { widthMm: 1200, depthMm: 1200 },
        values: { mark: "F2", "struct.footing_thickness_mm": 400 },
      });
      ctx.edit({
        type: "create_element",
        elementId: "bp-1",
        levelId: L1,
        kind: "component",
        category: ANCHOR_ASSEMBLY_CATEGORY,
        classId: ANCHOR_ASSEMBLY_CLASS,
        placement: { kind: "point", position: { x: 2000, y: 3000 } },
        baseOffsetMm: -200,
        size: { widthMm: 400, depthMm: 300 },
        values: {
          mark: "BP1",
          [ANCHOR_KEYS.plateThickness]: 25,
          [ANCHOR_KEYS.holeDiameter]: 24,
          [ANCHOR_KEYS.rodDiameter]: 20,
          [ANCHOR_KEYS.rodLength]: 450,
          [ANCHOR_KEYS.rodEmbedment]: 300,
          [ANCHOR_KEYS.rods]: encodeRods(rect.rods),
          [ANCHOR_KEYS.pattern]: encodePattern(rect.pattern),
          [ANCHOR_KEYS.rodCount]: rect.rods.length,
          [ANCHOR_KEYS.column]: "col-1",
          [ANCHOR_KEYS.support]: "ftg-1",
          [ANCHOR_KEYS.plateMaterial]: "ASTM A36",
          [ANCHOR_KEYS.rodMaterial]: "ASTM F1554 Gr. 36",
        },
      });
      if (siteMode === "defined") {
        ctx.edit({
          type: "set_site_crs",
          crs: { crsCode: "EPSG:2283", crsLabel: "NAD83 / State Plane", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "m" },
        });
        ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 100000, northSouth: 200000, elevation: 30000 } });
      } else if (siteMode === "no_datum") {
        ctx.edit({ type: "set_site_crs", crs: { crsCode: "EPSG:2283", linearUnit: "m" } });
      } else if (siteMode === "no_crs") {
        ctx.edit({ type: "set_site_crs", crs: { verticalDatum: "NAVD88", linearUnit: "m" } });
      }
      for (const p of [STRUCT_DOC, GEOTECH_DOC]) {
        ctx.edit({
          type: "place_underlay",
          underlayId: p.underlayId,
          levelId: L1,
          source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest },
        });
      }
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "fnd-setup" });
  if (out.kind !== "edits") throw new Error("Failed to build foundation fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  if (siteMode === "absent") {
    const { [SITE_ID]: _site, ...rest } = head.elements;
    head = { ...head, elements: rest };
  }
  return head;
}

function review(head: ModelState, spec: FoundationHandoffSpec, ids = READS, edit = false) {
  const script = defineScript({
    kind: "layout",
    reads: { ids, levels: true, kinds: ["component"] },
    parameters: {},
    run(ctx) {
      if (edit) ctx.edit({ type: "set_element_values", elementIds: ["ftg-1"], values: { mark: "F1-EDITED" } });
      ctx.report("Foundation handoff", building.foundationHandoff(ctx, spec));
    },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "foundation-handoff" });
}

async function reportOf(head: ModelState, spec: FoundationHandoffSpec): Promise<FoundationHandoffReport> {
  const res = await review(head, spec);
  if (res.kind !== "edits") throw new Error(`Expected read-only report, got ${res.kind}`);
  expect(res.steps).toBe(0);
  return res.report?.[0]?.value as FoundationHandoffReport;
}

const FULL: FoundationHandoffSpec = {
  pads: ["ftg-1", "ftg-2"],
  anchors: [
    { id: "A1", padId: "ftg-1", assemblyId: "bp-1", source: STRUCT_DOC },
    {
      id: "A2",
      padId: "ftg-2",
      offsets: [
        { x: units.mm(-100), y: units.mm(-100) },
        { x: units.mm(100), y: units.mm(-100) },
        { x: units.mm(100), y: units.mm(100) },
        { x: units.mm(-100), y: units.mm(100) },
      ],
      source: STRUCT_DOC,
    },
  ],
  reactions: [
    {
      id: "R1",
      padId: "ftg-1",
      loadCase: "Service D+L",
      signConvention: "positive vertical downward, +X east, +Y north",
      vertical: units.of("force", 180, "kN"),
      shearX: units.of("force", 12, "kN"),
      momentY: units.of("moment", -25, "kN.m"),
      source: STRUCT_DOC,
    },
    {
      id: "R2-UPLIFT",
      padId: "ftg-2",
      loadCase: "0.6D + 0.6W (net uplift)",
      signConvention: "positive vertical downward, negative vertical uplift",
      vertical: units.of("force", -45, "kN"),
      shearY: units.of("force", -18.5, "kN"),
      source: STRUCT_DOC,
    },
  ],
  basisInputs: [
    { id: "geo-1", kind: "geotechnical", description: "Geotechnical report bearing & frost depth basis", source: GEOTECH_DOC },
  ],
};

describe("building.foundationHandoff", () => {
  it("reads pads, modeled anchor assemblies, site coordinates when CRS+datum exist, and signed reactions", async () => {
    const head = await fixture("defined");
    const before = JSON.stringify(head);
    const report = await reportOf(head, { ...FULL, expected: { modelId: head.modelId, revision: head.revision } });

    expect(report.schema).toBe("foundation-handoff/1");
    expect(report.purpose).toBe("foundation_handoff_only");
    expect(report.state).toBe("ready_for_review");
    expect(report.missing).toEqual([]);
    expect(report.digest).toMatch(/^sha256:[a-f0-9]{64}$/);

    // Site CRS + vertical datum defined -> site coordinates included
    expect(report.site).toMatchObject({ state: "defined", crsCode: "EPSG:2283", verticalDatum: "NAVD88", coordinatesIncluded: true });

    const pad1 = report.pads[0];
    expect(pad1).toMatchObject({
      id: "ftg-1",
      state: "read",
      readiness: "ready_for_review",
      mark: "F1",
      levelId: "L1",
      localPosition: { x: { value: 2000, unit: "mm" }, y: { value: 3000, unit: "mm" }, zTop: { value: -200, unit: "mm" } },
      sitePosition: { eastWest: { value: 102000, unit: "mm" }, northSouth: { value: 203000, unit: "mm" }, elevation: { value: 29800, unit: "mm" } },
      dimensions: { width: { value: 1500 }, depth: { value: 1500 }, thickness: { value: 450 }, bearingArea: { value: 2.25, unit: "m2" } },
    });
    expect(pad1?.supportedMembers).toEqual([{ id: "col-1", kind: "column", mark: "C1", section: "W10X49" }]);
    expect(pad1?.modeledAnchorAssemblies).toHaveLength(1);
    expect(pad1?.modeledAnchorAssemblies[0]).toMatchObject({
      id: "bp-1",
      mark: "BP1",
      rodCount: 4,
      rodEmbedment: { value: 300, unit: "mm" },
      rodProjection: { value: 150, unit: "mm" },
      plateMaterial: "ASTM A36",
      rodMaterial: "ASTM F1554 Gr. 36",
    });
    expect(pad1?.modeledAnchorAssemblies[0]?.rodOffsetsFromPad).toHaveLength(4);

    // Signed reactions preserve negative uplift and negative moments verbatim!
    const r1 = report.reactions.find((r) => r.id === "R1");
    const r2 = report.reactions.find((r) => r.id === "R2-UPLIFT");
    expect(r1?.evidenced).toBe(true);
    expect(r1?.values.vertical).toEqual({ kind: "force", unit: "kN", value: 180 });
    expect(r1?.values.momentY).toEqual({ kind: "moment", unit: "kN.m", value: -25 });
    expect(r2?.evidenced).toBe(true);
    expect(r2?.values.vertical).toEqual({ kind: "force", unit: "kN", value: -45 });
    expect(r2?.values.shearY).toEqual({ kind: "force", unit: "kN", value: -18.5 });

    // Verify geotech pin and sha512 algorithm-agile digest pins via CONTENT_DIGEST_RE
    expect(report.basisInputs[0]).toMatchObject({ id: "geo-1", status: "supplied", source: { status: "pinned" } });
    const geoEl = head.elements["geotech-doc"];
    if (geoEl?.kind !== "drawing_underlay") throw new Error("Expected geotech-doc underlay");
    const sha512Digest = sha512("e");
    const head512: ModelState = {
      ...head,
      elements: { ...head.elements, "geotech-doc": { ...geoEl, source: { ...geoEl.source!, sourceDigest: sha512Digest } } },
    };
    const r512 = await reportOf(head512, {
      ...FULL,
      basisInputs: [{ id: "geo-1", kind: "geotechnical", description: "Geotech report", source: pin("geotech-doc", sha512Digest) }],
    });
    expect(r512.basisInputs[0]).toMatchObject({ id: "geo-1", status: "supplied", source: { status: "pinned" } });
    expect(report.summary.totalBearingArea).toEqual({ kind: "area", unit: "m2", value: 3.69 });
    expect(JSON.stringify(head)).toBe(before);
  });

  it("withholds site coordinates whenever the saved site record is absent or lacks CRS or vertical datum", async () => {
    for (const mode of ["absent", "no_datum", "no_crs"] as const) {
      const head = await fixture(mode);
      const report = await reportOf(head, FULL);
      expect(report.site.coordinatesIncluded).toBe(false);
      expect(report.site.state).toBe(mode === "absent" ? "absent" : "incomplete");
      for (const pad of report.pads) expect(pad.sitePosition).toBeNull();
      expect(report.state).toBe("unverified");
      expect(report.missing.some((m) => m.includes("site coordinates are withheld"))).toBe(true);
    }
    // Also verify deleted site record is treated as absent
    const defined = await fixture("defined");
    const siteEl = defined.elements[SITE_ID] as SiteElement;
    const removedSite = { ...siteEl, deleted: true };
    const deletedSite = await reportOf({ ...defined, elements: { ...defined.elements, [SITE_ID]: removedSite } }, FULL);
    expect(deletedSite.site.state).toBe("absent");
    expect(deletedSite.pads[0]?.sitePosition).toBeNull();
  });

  it("reports missing geotechnical basis, stale/missing reaction pins, wrong-support anchor assemblies, and unstated thickness", async () => {
    const head = await fixture("defined");
    const ftg2 = head.elements["ftg-2"];
    if (ftg2?.kind !== "component") throw new Error("Expected ftg-2");
    const { typeId: _t, ...ftg2NoType } = ftg2;
    const withoutThickness: ModelState = {
      ...head,
      elements: { ...head.elements, "ftg-2": { ...ftg2NoType, values: { mark: "F2" } } },
    };
    const report = await reportOf(withoutThickness, {
      pads: ["ftg-1", "ftg-2"],
      anchors: [{ id: "A-WRONG", padId: "ftg-2", assemblyId: "bp-1" }], // bp-1 supports ftg-1, not ftg-2
      reactions: [{ ...FULL.reactions![0]!, source: pin("struct-reactions", sha256("9")) }], // stale pin, and no reaction for ftg-2
      basisInputs: [],
    });
    expect(report.state).toBe("unverified");
    expect(report.anchors[0]?.assemblyState).toBe("other_support");
    expect(report.reactions[0]?.source.status).toBe("stale");
    expect(report.reactions[0]?.evidenced).toBe(false);
    expect(report.pads[1]?.dimensions.thickness).toBeNull();
    expect(report.missing.some((m) => m.includes("soil bearing capacity is not assumed"))).toBe(true);
    expect(report.missing.some((m) => m.includes("no stated thickness"))).toBe(true);
    expect(report.missing.some((m) => m.includes("not ftg-2"))).toBe(true);
  });

  it("refuses edited models, revision mismatches, unread elements, and unknown options", async () => {
    const head = await fixture("defined");
    await expect(review(head, FULL, READS, true)).rejects.toThrow(/saved model without proposing edits/);
    await expect(review(head, { ...FULL, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
    await expect(review(head, FULL, READS.filter((id) => id !== "geotech-doc"))).rejects.toThrow(/Include "geotech-doc" in reads.ids/);
    await expect(review(head, { ...FULL, extraField: true } as unknown as FoundationHandoffSpec)).rejects.toThrow(/extraField/);
    await expect(review(head, { ...FULL, reactions: [{ ...FULL.reactions![0]!, extraRx: 1 } as never] })).rejects.toThrow(/extraRx/);
  });

  it("runs the foundation-anchor-handoff worked example cleanly on the saved Showcase without editing the model", async () => {
    const model = showcase();
    const before = JSON.stringify(model.elements);
    const out = await runScript(foundationHandoffExample, {
      slice: sliceModel(model, foundationHandoffExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:showcase-foundation-handoff",
    });
    if (out.kind !== "edits") throw new Error("Expected read-only report");
    expect(out.steps).toBe(0);
    const report = out.report?.find((r) => r.label === "Full foundation handoff report")?.value as FoundationHandoffReport | undefined;
    if (!report) throw new Error("Expected full foundation handoff report");
    expect(report.schema).toBe("foundation-handoff/1");
    expect(report.site).toMatchObject({ state: "defined", crsCode: "EPSG:2283", verticalDatum: "NAVD88", coordinatesIncluded: true });
    expect(report.pads).toHaveLength(3);
    expect(report.pads[0]?.sitePosition).not.toBeNull();
    // s521-f1 has modeled anchor assembly s521-bp1 with 4 rods
    const s521Pad = report.pads.find((p) => p.id === "s521-f1");
    expect(s521Pad?.modeledAnchorAssemblies[0]).toMatchObject({ id: "s521-bp1", mark: "BP1", rodCount: 4 });
    // Uplift reaction preserves negative sign
    const uplift = report.reactions.find((r) => r.id === "RX-2A-UPLIFT");
    expect(uplift?.values.vertical?.value).toBeLessThan(0);
    expect(uplift?.source.status).toBe("missing");
    expect(report.state).toBe("unverified");
    expect(JSON.stringify(model.elements)).toBe(before);
  });
});
