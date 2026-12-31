// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  gatedRecordFeatures,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { KML_ZONES_EXPORT_TARGET, KML_ZONES_MEDIA_TYPE, exportTo, readSiteZonesKml } from "@permitzip/bim-kernel/formats";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, documents, runScript, sliceModel } from "../src";

const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

function geoModel(): ModelState {
  const empty: ModelState = {
    modelId: "kml-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    { type: "create_zone", zoneId: "z-hoist", name: "Hoist Exclusion", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(10_000, 5_000, 6_000), topMm: 18_000 } } as Command,
    { type: "create_zone", zoneId: "z-muster", name: "North Muster", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(-5_000, 0, 3_000) } } as Command,
    { type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "set_element_values", elementIds: ["z-hoist"], values: { "site_safety.zone": "restricted" } } as Command,
    { type: "set_element_values", elementIds: ["z-muster"], values: { "site_safety.zone": "muster" } } as Command,
    { type: "set_element_values", elementIds: ["slab-1"], values: { "site_safety.zone": "level_boundary" } } as Command,
    {
      type: "set_site_location",
      location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, elevationMm: 50_000, label: "Richmond, VA" },
    },
  ]);
}

describe("documents.exportModel kml-zones script kit integration (#2283)", () => {
  it("queues a valid kml-zones export from civil.safetyZones and exports valid KML 2.2 bytes", async () => {
    const model = geoModel();
    const reads = { levels: true, kinds: ["site", "zone", "space", "room", "slab", "construction_stage"] };
    const script = defineScript({
      kind: "layout",
      reads,
      parameters: {},
      run(ctx) {
        const zones = civil.safetyZones(ctx);
        const req = documents.exportModel(ctx, {
          format: "kml-zones",
          zones,
          fileName: "site-safety.kml",
          label: "Site safety zones (KML 2.2)",
        });
        ctx.report("queued", { target: req.target, fileName: req.fileName, zoneCount: req.zones?.length });
      },
    });
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
    const slice = sliceModel(model, reads, [], features);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:kml-zones-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits/export output, got ${out.kind}`);
    expect(out.exports).toHaveLength(1);
    const req = out.exports?.[0];
    if (!req) throw new Error("Expected one export request");
    expect(req.target).toBe(KML_ZONES_EXPORT_TARGET.id);
    expect(req.fileName).toBe("site-safety.kml");
    expect(req.zones).toHaveLength(3);

    // Execute through the kernel export target just as the host does.
    const artifact = exportTo(req.target, {
      model,
      project: { id: "p1", name: "KML Test" },
      timeStamp: "2027-01-15T12:00:00Z",
      scope: { kind: "model" },
      fileName: req.fileName,
      options: { ...(req.options ?? {}), zones: req.zones },
    });
    expect(artifact.row.mediaType).toBe(KML_ZONES_MEDIA_TYPE);
    expect(artifact.row.counts.zones).toBe(3);
    const parsed = readSiteZonesKml(new TextDecoder().decode(artifact.bytes));
    expect(parsed.folders.map((f) => f.name)).toEqual(["Level 1"]);
    expect(parsed.folders[0]!.placemarks.map((p) => p.id)).toEqual(["z-hoist", "z-muster", "level-boundary:L1"]);
  });

  it("refuses kml-zones without zones and refuses zones on unrelated formats", async () => {
    const model = geoModel();
    const reads = { levels: true, kinds: ["site", "zone", "space", "room", "slab", "construction_stage"] };
    const script = defineScript({
      kind: "layout",
      reads,
      parameters: {},
      run(ctx) {
        const zones = civil.safetyZones(ctx);
        expect(() => documents.exportModel(ctx, { format: "kml-zones" })).toThrow(/needs its zones/);
        expect(() => documents.exportModel(ctx, { format: "glb", zones })).toThrow(/site-zones-geojson.*kml-zones/);
        expect(() => documents.exportModel(ctx, { format: "kml-zones", zones, scope: { level: "L1" } })).toThrow(/leave scope out/);
        ctx.report("refusals", { ok: true });
      },
    });
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
    const slice = sliceModel(model, reads, [], features);
    await runScript(script, { slice, values: {}, scriptHash: "sha256:kml-zones-refusals" });
  });
});
