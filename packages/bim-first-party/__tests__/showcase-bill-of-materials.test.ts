/**
 * @jest-environment node
 *
 * Showcase sheet E-153 (#2285): the Building B bill of materials. Lead times
 * are stored on the switchboard, CRAH and UPS types with their sources; the
 * live schedule lists the four families with counts, products and cut
 * sheets, and LONG LEAD marks only the two over 12 weeks. The rack
 * transformer has no manufacturer and reads "Generic, not selected". The
 * sheet prints the schedule with the cut sheet cells linked.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { billOfMaterials, buildSheetSceneFor, sceneToSvg, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM } from "@permitzip/bim-kernel";
import {
  BILL_OF_MATERIALS_FAMILIES,
  BILL_OF_MATERIALS_LEAD_TIMES,
  BILL_OF_MATERIALS_LONG_LEAD_WEEKS,
  BILL_OF_MATERIALS_SHEET,
  BILL_OF_MATERIALS_VIEW,
} from "../src/seed/showcase-bill-of-materials";

describe("Showcase E-153: bill of materials by product type", () => {
  const m = createShowcaseDemoModel();

  it("stores each lead time on its part type with its source", () => {
    for (const { typeId, lead } of BILL_OF_MATERIALS_LEAD_TIMES) {
      const type = m.elements[typeId];
      if (type?.kind !== "part_type") throw new Error(`missing ${typeId}`);
      expect(type.definition.typeValues[LEAD_TIME_WEEKS_PARAM]).toBe(lead.weeks);
      expect(type.definition.typeValues[LEAD_TIME_SOURCE_PARAM]).toBe(lead.source);
    }
  });

  it("reads two long-lead types and one generic type", () => {
    const bill = billOfMaterials(m.elements, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS, families: BILL_OF_MATERIALS_FAMILIES });
    expect(bill.rows.map((r) => [r.family, r.quantity, r.leadTime?.weeks ?? null, r.longLead])).toEqual([
      ["Computer room air handler (CRAH)", 4, 26, true],
      ["Main distribution switchboard", 2, 40, true],
      ["Rack distribution transformer", 4, null, false],
      ["Uninterruptible power supply (UPS)", 4, 10, false],
    ]);
    const generic = bill.rows.find((r) => r.family === "Rack distribution transformer")!;
    expect(generic.product).toBe("Generic, not selected");
    expect(bill.notSelected).toEqual([generic.typeId]);
    // The CRAH bill also keeps the rejected coil option from revision 0 of SUB-26-02.
    expect(bill.rows.find((r) => r.family.startsWith("Computer room"))!.submittals.map((s) => s.id)).toEqual(["sub-campus-26-01", "sub-campus-26-02-r0"]);
  });

  it("E-153 prints the live schedule with linked cut sheets and two LONG LEAD marks", () => {
    const sheet = m.elements[BILL_OF_MATERIALS_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "E-153" });
    const view = m.elements[BILL_OF_MATERIALS_VIEW];
    expect(view).toMatchObject({ kind: "view", viewType: "schedule" });
    const scene = buildSheetSceneFor(m, BILL_OF_MATERIALS_SHEET, { projectName: "Showcase" });
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p] : []));
    const words = texts.map((t) => t.text);
    // The heading's first line and the two flagged rows.
    expect(words.filter((w) => w === "LONG LEAD")).toHaveLength(3);
    expect(words).toContain("(OVER 12 WK)");
    // Cells wrap: the generic row's product prints over two lines.
    expect(words.join(" ")).toContain("Generic, not selected");
    // The switchboard's and UPS's literature cells carry their links.
    expect(texts.filter((t) => "href" in t && typeof t.href === "string" && /^https:\/\//.test(t.href)).length).toBeGreaterThanOrEqual(2);
    expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("BUILDING B — BILL OF MATERIALS BY PRODUCT TYPE");
  });
});
