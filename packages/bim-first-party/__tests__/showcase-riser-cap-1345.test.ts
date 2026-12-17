/**
 * @jest-environment node
 *
 * #1345 on Showcase sheet M-206: three outside air risers whose open feet
 * were closed with the kernel's own commands. A is capped where it is, B is
 * capped at its tap's end clearance, and C is trimmed to 2 ft and capped.
 * None of them is an open end, the model is valid, and M-206 shows them.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, openEndsOf, validateModel, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import {
  RISER_CAP_AT_CLEARANCE,
  RISER_CAP_AT_HEIGHT,
  RISER_CAP_C_FOOT_MM,
  RISER_CAP_ELEVATION,
  RISER_CAP_FOOT_MM,
  RISER_CAP_IN_PLACE,
  RISER_CAP_PLAN,
  RISER_CAP_SHEET,
  RISER_CAP_TAP_MM,
} from "../src/seed/showcase-duct-riser-cap";

describe("Showcase M-206: open duct riser feet capped (#1345)", () => {
  const m = createShowcaseDemoModel();
  const riser = (prefix: string) => m.elements[`${prefix}-s1`] as RunSegment;
  const foot = (r: RunSegment) => (r.start.z < r.end.z ? "start" : "end");
  const l1 = (m.elements["L1"] as unknown as { elevationMm: number }).elevationMm;

  it.each([
    [RISER_CAP_IN_PLACE, RISER_CAP_FOOT_MM],
    [RISER_CAP_AT_CLEARANCE, RISER_CAP_TAP_MM - m.settings.tapEndClearanceMm],
    [RISER_CAP_AT_HEIGHT, RISER_CAP_C_FOOT_MM],
  ])("%s: its foot is capped at the expected height and its tap stays", (prefix, footMm) => {
    const r = riser(prefix);
    const end = foot(r);
    expect(r[end].z - l1).toBeCloseTo(footMm, 0);
    const cap = m.elements[r.links[end]!.elementId] as RunFitting;
    expect(cap.fittingType).toBe("cap");
    expect(cap.ports[0]!.link).toEqual({ elementId: r.id, port: end });
    expect(r.branches).toHaveLength(1);
  });

  it("none of the three feet is an open end, and the model holds them", () => {
    const ids = [RISER_CAP_IN_PLACE, RISER_CAP_AT_CLEARANCE, RISER_CAP_AT_HEIGHT].map((p) => asElementId(`${p}-s1`));
    const open = openEndsOf(m.elements, { ids }).filter((e) => {
      const r = m.elements[e.elementId] as RunSegment;
      return e.port === foot(r);
    });
    expect(open).toEqual([]);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => String(id).startsWith("m206-")))).toEqual([]);
  });

  it("M-206 shows the elevation and the plan", () => {
    expect(m.elements[RISER_CAP_SHEET]).toMatchObject({ number: "M-206" });
    expect(m.elements["vp-m206-riser-cap-elev"]).toMatchObject({ kind: "viewport", sheetId: RISER_CAP_SHEET, viewId: RISER_CAP_ELEVATION });
    expect(m.elements["vp-m206-riser-cap"]).toMatchObject({ kind: "viewport", sheetId: RISER_CAP_SHEET, viewId: RISER_CAP_PLAN });
  });
});
