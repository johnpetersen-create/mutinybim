// SPDX-License-Identifier: Apache-2.0
/**
 * #2523: End-to-end script -> host EXPORT_TARGET_POINT file export for LandXML 1.2
 * and LBNL Radiance ZIP archives, proving host exports read the saved model rather
 * than depending on the script's partial `reads` slice.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { civil, defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { syntheticSiteModel } from "../../bim-pack-civil/__tests__/fixtures/synthetic-site";
import { exportScriptRequests } from "../src/scripts/export-files";

beforeAll(() => installFirstPartyAddOns());

const SAMPLE_SURFACE_XML = `<?xml version="1.0"?>
<LandXML version="1.2">
  <Units><Imperial linearUnit="foot"/></Units>
  <Surfaces>
    <Surface name="Existing Grade">
      <Definition surfType="TIN">
        <Pnts>
          <P id="1">0 0 100</P>
          <P id="2">0 100 100</P>
          <P id="3">100 100 101</P>
          <P id="4">100 0 101</P>
        </Pnts>
        <Faces>
          <F>1 2 3</F>
          <F>1 3 4</F>
        </Faces>
      </Definition>
    </Surface>
  </Surfaces>
</LandXML>`;

function siteWithSurface(): ModelState {
  const base = syntheticSiteModel("site-2523-mcp");
  return withUpgradePolicy(
    () => true,
    () => {
      const res = executeCommand(base, {
        type: "civil.import_landxml_surfaces",
        landXml: SAMPLE_SURFACE_XML,
        levelId: "lvl-site",
      } as unknown as Command);
      if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
      return res.model;
    },
  );
}

describe("Host script export for LandXML 1.2 (#2523)", () => {
  const TIME = "2026-12-29T12:00:00Z";

  it("writes the full saved model through civil.exportLandXmlFile and documents.exportModel even when the script reads only parts", async () => {
    const model = siteWithSurface();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["part"] },
      parameters: {},
      run(ctx) {
        civil.exportLandXmlFile(ctx, { linearUnit: "foot", includeSurfaces: true, fileName: "from-helper.xml" });
        documents.exportModel(ctx, {
          format: "landxml",
          unit: "m",
          options: { includeSurfaces: false },
          fileName: "from-documents.xml",
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, { kinds: ["part"] }), values: {}, scriptHash: "sha256:landxml-2523" });
    if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}`);
    expect(out.exports).toHaveLength(2);

    const files = await exportScriptRequests(model, out.exports ?? [], { timeStamp: TIME });
    expect(files).toHaveLength(2);
    expect(files[0]!.fileName).toBe("from-helper.xml");
    expect(files[0]!.mime).toBe("application/xml");
    expect((files[0]!.metadata?.counts as Record<string, number>)?.surfaces).toBe(1);
    expect(files[0]!.sizeBytes).toBeGreaterThan(200);

    expect(files[1]!.fileName).toBe("from-documents.xml");
    expect((files[1]!.metadata?.counts as Record<string, number>)?.surfaces).toBe(0);
  });
});
