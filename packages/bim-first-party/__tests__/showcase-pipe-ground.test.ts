/**
 * @jest-environment node
 *
 * Showcase sheet C-303 (#2383): an 8" sanitary pipe under a terrain with a strip of no triangles. The profile view is
 * drawn only from civil.utility_ground_profile: one ground series per stretch with ground, the pipe from the first
 * and last stations, and bands of ground, crown and invert with NO GROUND where the surface has no face.
 */
import { buildSheetSceneFor, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { OUTER_DIAMETER_KEY } from "@permitzip/bim-pack/runtime";
import { utilityGroundProfile } from "@permitzip/bim-pack-civil";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";
import {
  PIPE_GROUND_NOTE, PIPE_GROUND_PIPE, PIPE_GROUND_SHEET, PIPE_GROUND_SURFACE, PIPE_GROUND_VIEW, pipeGroundRead,
} from "../src/seed/showcase-pipe-ground";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-pipe-ground");
}, 300_000);

const words = () => buildSheetSceneFor(model, PIPE_GROUND_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : []));

describe("Showcase C-303: pipe under sampled ground", () => {
  it("reads 13 stations from the one surface, two of them in the gap", () => {
    const { pipe, out } = pipeGroundRead(model);
    expect(out.surfaceId).toBe(PIPE_GROUND_SURFACE);
    expect(pipe.invertBasis).toBe("pipe_geometry");
    expect(pipe.diameterBasis).toBe("pipe_table");
    expect(pipe.coverage.requested).toBe(13);
    expect(pipe.coverage.known).toBe(11);
    expect(pipe.coverage.missingStationsMm).toHaveLength(2);
    for (const s of pipe.samples) {
      expect(s.crownMm - s.invertMm).toBeCloseTo(pipe.outerDiameterMm, 0);
      if (s.groundMm !== null) expect(s.coverMm).toBeGreaterThan(4 * 304.8);
    }
    expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("c303-")))).toEqual([]);
  });

  it("draws the profile from the read: the ground breaks at the gap and the pipe follows the stations", () => {
    const { pipe } = pipeGroundRead(model);
    const view = model.elements[PIPE_GROUND_VIEW];
    if (view?.kind !== "view" || !view.props?.profile) throw new Error("C-303 profile view missing");
    const profile = view.props.profile;
    expect(profile.series?.map((s) => s.id)).toEqual(["c303-ground-1", "c303-ground-2"]);
    const drawn = profile.series!.flatMap((s) => s.points.map((p) => p.stationMm));
    const withGround = pipe.samples.filter((s) => s.groundMm !== null).map((s) => Math.round(s.stationMm));
    expect(drawn).toEqual(withGround);
    expect(profile.runs?.[0]).toMatchObject({ startInvertMm: Math.round(pipe.samples[0]!.invertMm), endInvertMm: Math.round(pipe.samples[12]!.invertMm) });
    const ground = profile.bands?.find((b) => b.label === "GROUND");
    expect(ground?.values.flatMap((v) => v.elevationMm === undefined ? [] : [v.elevationMm])).toEqual(
      pipe.samples.flatMap((s) => s.groundMm === null ? [] : [s.groundMm]),
    );
    expect(ground?.values.filter((v) => v.text === "NO GROUND").map((v) => v.stationMm)).toEqual(pipe.coverage.missingStationsMm.map(Math.round));
    expect(model.elements[PIPE_GROUND_PIPE]).toMatchObject({ kind: "run_segment", domain: "pipe" });
  });

  it("hides both the distant terrain and the pipe outside the demonstration", () => {
    const groupId = "group-c303-pipe-ground";
    expect(model.elements[groupId]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
    expect(model.elements[PIPE_GROUND_PIPE]).toMatchObject({ groupId });
    expect(model.elements[PIPE_GROUND_SURFACE]).toMatchObject({ groupId });
  });

  it("does not substitute a drainage product for an unlisted pressure pipe", () => {
    const pipe = model.elements[PIPE_GROUND_PIPE];
    if (pipe?.kind !== "run_segment" || pipe.size.shape !== "pipe") throw new Error("C-303 pipe missing");
    const sample = (values: Record<string, number>) => {
      const pressure = { ...pipe, size: { ...pipe.size, materialId: "civil.pvc_c900" }, values };
      const changed = { ...model, elements: { ...model.elements, [pipe.id]: pressure } };
      return utilityGroundProfile(changed, { surfaceId: PIPE_GROUND_SURFACE, segmentIds: [pipe.id], spacingMm: 1500 }).segments[0];
    };
    expect(sample({})).toMatchObject({ state: "not_read", reason: "outer_diameter_unknown" });
    expect(sample({ [OUTER_DIAMETER_KEY]: 230 })).toMatchObject({
      state: "read", diameterBasis: "recorded_outer_diameter", outerDiameterMm: 230,
    });
  });

  it.each(["imperial", "metric"] as const)("prints the sampled elevations in the %s profile units", (unit) => {
    const current = showcaseInUnits(model, unit);
    expect(sheetProof(current, PIPE_GROUND_SHEET, { projectName: "Showcase" }).counts).toMatchObject({
      unit_leak: 0, viewport_overhang: 0, collision: 0, title_block_overflow: 0,
    });
  });

  it("prints the sheet with the profile, the gap and the note", () => {
    expect(model.elements[PIPE_GROUND_SHEET]).toMatchObject({ kind: "sheet", number: "C-303" });
    const text = words().join("\n");
    expect(text).toContain("NO GROUND");
    expect(text).toContain("GROUND (SAMPLED)");
    const note = JSON.stringify(model.elements[PIPE_GROUND_NOTE]);
    expect(note).toMatch(/not continuous ground and not a minimum-cover decision/);
    expect(note).toContain("The utility-ground-profile script draws the same view.");
    expect(note).toContain("11 had ground");
  });
});
