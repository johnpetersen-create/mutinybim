// SPDX-License-Identifier: Apache-2.0
/**
 * #2523: LBNL Radiance ZIP file export via EXPORT_TARGET_POINT ("radiance" / "electrical.radiance"),
 * electrical.exportRadianceFile, and documents.exportModel({ format: "radiance" }).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinPartType, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportTo, ExportTargetError } from "@permitzip/bim-kernel/formats";
import { exportScriptRequests } from "@permitzip/bim-mcp";
import { defineScript, documents, electrical, runScript, sliceModel, units } from "@permitzip/bim-script";

beforeAll(() => installFirstPartyAddOns());

/** Minimal stored-ZIP reader for verifying deterministic entry names and UTF-8 contents. */
function readStoredZipEntries(bytes: Uint8Array): Readonly<Record<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: Record<string, string> = {};
  const decoder = new TextDecoder();
  let off = 0;
  while (off + 30 <= bytes.length && view.getUint32(off, true) === 0x04034b50) {
    const compMethod = view.getUint16(off + 8, true);
    expect(compMethod).toBe(0);
    const size = view.getUint32(off + 22, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = decoder.decode(bytes.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    entries[name] = decoder.decode(bytes.subarray(dataStart, dataStart + size));
    off = dataStart + size;
  }
  return entries;
}

function litRoomModel(): ModelState {
  const FT = 304.8;
  const commands: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "add_architecture",
      levelId: "L1",
      walls: [
        { wallId: "w1", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 }, thicknessMm: 150, heightMm: 10 * FT },
        { wallId: "w2", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 16 * FT }, thicknessMm: 150, heightMm: 10 * FT },
        { wallId: "w3", start: { x: 20 * FT, y: 16 * FT }, end: { x: 0, y: 16 * FT }, thicknessMm: 150, heightMm: 10 * FT },
        { wallId: "w4", start: { x: 0, y: 16 * FT }, end: { x: 0, y: 0 }, thicknessMm: 150, heightMm: 10 * FT },
      ],
      rooms: [
        {
          roomId: "r1",
          number: "101",
          name: "Studio",
          outline: [
            { x: 0, y: 0 },
            { x: 20 * FT, y: 0 },
            { x: 20 * FT, y: 16 * FT },
            { x: 0, y: 16 * FT },
          ],
        },
      ],
      openings: [],
      casework: [],
    },
    {
      type: "place_part",
      partId: "lum-1",
      typeId: "builtin:troffer-2x4-led@1",
      partType: builtinPartType("builtin:troffer-2x4-led@1")!.definition,
      levelId: "L1",
      position: { x: 10 * FT, y: 8 * FT },
      offsetMm: 9 * FT,
      mark: "L1",
    } as unknown as Command,
    {
      type: "set_element_values",
      elementIds: ["lum-1"],
      values: { "electrical.photometric_profile": "troffer_2x4_led" },
    } as unknown as Command,
  ];
  return withUpgradePolicy(
    () => true,
    () => {
      let m: ModelState = { modelId: "radiance-2523", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      for (const cmd of commands) {
        const res = executeCommand(m, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        m = res.model;
      }
      return m;
    },
  );
}

describe("Radiance ZIP EXPORT_TARGET_POINT writer (#2523)", () => {
  const TIME = "2026-12-29T12:00:00Z";

  it("packages sky.rad, materials.rad, geometry.rad, luminaires.rad, sensors.pts, commands.txt, and ies/*.ies into a deterministic ZIP", () => {
    const model = litRoomModel();
    const a = exportTo("radiance", {
      model,
      project: { id: "lit-1", name: "Lighting Study" },
      timeStamp: TIME,
      scope: { kind: "model" },
      options: { skyModel: "cie_clear", sunAzimuthDeg: 180, sunElevationDeg: 45, gridSpacingFt: 4 },
    });
    const b = exportTo("electrical.radiance", {
      model,
      project: { id: "lit-1", name: "Lighting Study" },
      timeStamp: TIME,
      scope: { kind: "model" },
      options: { skyModel: "cie_clear", sunAzimuthDeg: 180, sunElevationDeg: 45, gridSpacingFt: 4 },
    });

    expect(a.bytes).toEqual(b.bytes);
    expect(a.row.digest).toBe(b.row.digest);
    expect(a.row.fileName).toBe("Lighting-Study-radiance.zip");
    expect(a.row.mediaType).toBe("application/zip");
    expect(a.row.counts.walls).toBe(4);
    expect(a.row.counts.luminaires).toBe(1);
    expect(a.row.counts.iesFiles).toBe(1);
    expect(a.row.counts.sensors).toBeGreaterThan(0);
    expect(a.row.summary).toContain("wall(s)");
    expect(a.row.summary).toContain("luminaire(s)");
    expect(a.row.summary).toContain("sensor(s)");

    const entries = readStoredZipEntries(a.bytes);
    expect(Object.keys(entries)).toEqual([
      "sky.rad",
      "materials.rad",
      "geometry.rad",
      "luminaires.rad",
      "sensors.pts",
      "commands.txt",
      "ies/troffer_2x4_led.ies",
    ]);
    expect(entries["sky.rad"]).toContain("!gensky -ang 45.0000 0.0000 +s");
    expect(entries["luminaires.rad"]).toContain("ies/troffer_2x4_led.ies");
    expect(entries["ies/troffer_2x4_led.ies"]).toContain("IESNA:LM-63-2002");
    expect(entries["commands.txt"]).toContain("oconv sky.rad materials.rad geometry.rad luminaires.rad > scene.oct");
    expect(entries["commands.txt"]).toContain("< sensors.pts");
    expect(entries["sensors.pts"]!.trim().split("\n").length).toBe(a.row.counts.sensors);
  });

  it("refuses invalid Radiance options with ExportTargetError", () => {
    const model = litRoomModel();
    expect(() =>
      exportTo("radiance", {
        model,
        project: { id: "lit-1", name: "Lighting Study" },
        timeStamp: TIME,
        scope: { kind: "model" },
        options: { skyModel: "mars_dust" },
      }),
    ).toThrow(ExportTargetError);

    expect(() =>
      exportTo("radiance", {
        model,
        project: { id: "lit-1", name: "Lighting Study" },
        timeStamp: TIME,
        scope: { kind: "model" },
        options: { gridSpacingFt: -2 },
      }),
    ).toThrow(ExportTargetError);
  });

  it("writes the full saved scene through electrical.exportRadianceFile and documents.exportModel even with empty script reads", async () => {
    const model = litRoomModel();
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.exportRadianceFile(ctx, {
          skyModel: "cie_overcast",
          gridSpacing: units.ft(4),
          workplaneHeight: units.in(30),
          fileName: "studio-daylight.zip",
        });
        documents.exportModel(ctx, {
          format: "radiance",
          options: { includeLuminaires: false, gridSpacingFt: 4 },
          fileName: "daylight-only",
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, {}), values: {}, scriptHash: "sha256:radiance-2523" });
    if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}`);
    expect(out.exports).toHaveLength(2);

    const files = await exportScriptRequests(model, out.exports ?? [], { timeStamp: TIME });
    expect(files).toHaveLength(2);
    expect(files[0]!.fileName).toBe("studio-daylight.zip");
    expect(files[0]!.mime).toBe("application/zip");
    expect(files[0]!.metadata?.counts).toMatchObject({ walls: 4, luminaires: 1, iesFiles: 1 });

    expect(files[1]!.fileName).toBe("daylight-only.zip");
    expect(files[1]!.metadata?.counts).toMatchObject({ luminaires: 0, iesFiles: 0 });
  });
});
