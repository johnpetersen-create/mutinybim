/**
 * @jest-environment node
 *
 * Graphic style eligibility on the real Showcase: the drawing engine's own solids name their source element, and a
 * style set that binds structural wall classes reaches those walls and nothing else, although architectural concrete
 * walls share their material and drawing role.
 */
import { canonicalJson, elementValues, resolveGraphicStyle, ORGANIZATION_PARTITION, asElementId, type BimElement, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
// The solid builder is the engine's own and is not part of the kernel's public surface.
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { shareableIssueModel } from "../src/shareable-issue-model";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";

const STYLE = { id: asElementId("gs-t"), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry: { type: "graphic_style", name: "t", fill: "opaque" } };
const SET = { id: asElementId("gss-t"), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry: { type: "graphic_style_set", name: "t", version: 1, bindings: [{ match: { classIds: ["struct.wall", "struct.stem_wall"] }, styleId: "gs-t" }] } };

describe("graphic style eligibility on the Showcase", () => {
  let model: ModelState;
  beforeAll(() => {
    installFirstPartyAddOns();
    const base = copyOfShowcase("gs-real");
    model = { ...base, elements: { ...base.elements, [STYLE.id]: STYLE, [SET.id]: SET } as unknown as ModelState["elements"] };
  });
  const live = () => elementValues(model.elements).filter((e) => !(e as { deleted?: boolean }).deleted);
  const view = { id: "v", kind: "view", props: { graphicStyleSetId: "gss-t" } } as unknown as ViewElement;

  it("restyles exactly the elements whose own classId the set names", () => {
    const hit = live().filter((e) => resolveGraphicStyle(model, view, e.id) !== null).map((e) => e.id).sort();
    const expected = live().filter((e) => e.kind === "wall" && /^struct\.(stem_)?wall$/.test((e as { classId?: string }).classId ?? "")).map((e) => e.id).sort();
    expect(expected.length).toBeGreaterThanOrEqual(1);
    expect(hit).toEqual(expected);
  });

  it("keeps architectural concrete walls out, though solids give them the same role as structural walls", () => {
    const walls = live().filter((e): e is BimElement & { kind: "wall" } => e.kind === "wall");
    const structural = walls.filter((w) => /^struct\./.test(w.classId ?? ""));
    const arch = walls.filter((w) => w.classId === "arch.wall");
    expect(arch.length).toBeGreaterThan(structural.length);
    const sa = elementSolid(model, structural[0]!, 0);
    const aa = elementSolid(model, arch[0]!, 0);
    expect(sa && aa).toBeTruthy();
    // The trap: nothing on the solid tells the two apart ...
    expect({ role: sa!.role, category: sa!.category }).toEqual({ role: aa!.role, category: aa!.category });
    // ... but the owner id on each solid leads back to the element, and the element's class decides.
    expect(sa!.owner).toBe(structural[0]!.id);
    expect(resolveGraphicStyle(model, view, sa!.owner)).not.toBeNull();
    for (const w of arch) {
      const s = elementSolid(model, w, 0);
      if (s) expect(resolveGraphicStyle(model, view, s.owner)).toBeNull();
    }
  });

  it("styles nothing for a view that does not opt in", () => {
    const plain = { id: "v2", kind: "view", props: {} } as unknown as ViewElement;
    expect(live().some((e) => resolveGraphicStyle(model, plain, e.id) !== null)).toBe(false);
  });

  it("keeps style entries and a view's style set in the model an issue freezes", () => {
    const firstView = live().find((e) => e.kind === "view") as unknown as ViewElement;
    const withRef = { ...model, elements: { ...model.elements, [firstView.id]: { ...firstView, props: { ...firstView.props, graphicStyleSetId: "gss-t" } } } } as unknown as ModelState;
    const frozen = canonicalJson(shareableIssueModel(withRef));
    expect(frozen).toContain('"graphic_style_set"');
    expect(frozen).toContain('"graphic_style"');
    expect(frozen).toContain('"graphicStyleSetId":"gss-t"');
    // And it is the same frozen text every time, so a hash of it can be checked later.
    expect(canonicalJson(shareableIssueModel(withRef))).toBe(frozen);
  });
});
