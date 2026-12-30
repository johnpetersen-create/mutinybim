// SPDX-License-Identifier: Apache-2.0
/**
 * #2523: LandXML 1.2 file export via EXPORT_TARGET_POINT ("landxml" / "civil.landxml").
 */
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { exportTo, ExportTargetError } from "@permitzip/bim-kernel/formats";
import "../src/index";
import { syntheticSiteModel } from "./fixtures/synthetic-site";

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
  const base = syntheticSiteModel("site-2523");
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

describe("LandXML EXPORT_TARGET_POINT writer (#2523)", () => {
  const TIME = "2026-12-29T12:00:00Z";

  it("writes deterministic LandXML 1.2 bytes with surface, pipe, structure, and alignment counts for both 'landxml' and 'civil.landxml'", () => {
    const model = siteWithSurface();
    const a = exportTo("landxml", {
      model,
      project: { id: "site-1", name: "Sample Site" },
      timeStamp: TIME,
      scope: { kind: "model" },
      options: { linearUnit: "foot", includeSurfaces: true, includeAlignments: true },
    });
    const b = exportTo("civil.landxml", {
      model,
      project: { id: "site-1", name: "Sample Site" },
      timeStamp: TIME,
      scope: { kind: "model" },
      options: { linearUnit: "foot", includeSurfaces: true, includeAlignments: true },
    });

    expect(a.bytes).toEqual(b.bytes);
    expect(a.row.fileName).toBe("Sample-Site-landxml.xml");
    expect(a.row.mediaType).toBe("application/xml");
    expect(a.row.schema).toBe("LandXML-1.2");
    expect(a.row.digest).toBe(b.row.digest);
    expect(a.row.counts.surfaces).toBe(1);
    expect(a.row.counts.pipes).toBeGreaterThanOrEqual(1);
    expect(a.row.counts.structures).toBeGreaterThanOrEqual(1);
    expect(a.row.summary).toContain("surface(s)");
    expect(a.row.summary).toContain("pipe(s)");
    expect(a.row.summary).toContain("structure(s)");
    expect(a.row.summary).toContain("alignment(s)");

    const xml = new TextDecoder().decode(a.bytes);
    expect(xml).toContain("<LandXML ");
    expect(xml).toContain("<Surfaces>");
    expect(xml).toContain("<PipeNetworks>");
    expect(xml).toContain('linearUnit="foot"');
  });

  it("respects linearUnit / unit fallback and includeSurfaces: false, and refuses invalid options", () => {
    const model = siteWithSurface();
    const metricNoSurfaces = exportTo("landxml", {
      model,
      project: { id: "site-1", name: "Sample Site" },
      timeStamp: TIME,
      scope: { kind: "model" },
      fileName: "pipes-only",
      options: { unit: "m", includeSurfaces: false },
    });
    expect(metricNoSurfaces.row.fileName).toBe("pipes-only.xml");
    expect(metricNoSurfaces.row.counts.surfaces).toBe(0);
    const xml = new TextDecoder().decode(metricNoSurfaces.bytes);
    expect(xml).toContain('linearUnit="meter"');
    expect(xml).not.toContain("<Surfaces>");

    expect(() =>
      exportTo("landxml", {
        model,
        project: { id: "site-1", name: "Sample Site" },
        timeStamp: TIME,
        scope: { kind: "model" },
        options: { linearUnit: "furlong" },
      }),
    ).toThrow(ExportTargetError);

    expect(() =>
      exportTo("landxml", {
        model,
        project: { id: "site-1", name: "Sample Site" },
        timeStamp: TIME,
        scope: { kind: "model" },
        options: { includeSurfaces: "yes" },
      }),
    ).toThrow(ExportTargetError);
  });
});
