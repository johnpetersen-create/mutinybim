/**
 * @jest-environment node
 *
 * Showcase A-1108: a wall's thickness checked against its type's on the Showcase model itself. Of two walls of one
 * 6 in. partition type, the one drawn 4 1/2 in. thick is a warning and the one that takes the type's thickness is not.
 * The sheet quotes the finding; this holds the quote to the check.
 */
import { buildSheetSceneFor, groupOf, organizationOf, sceneToSvg, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import {
  WALL_TYPE_THICKNESS_DIFFERS, WALL_TYPE_THICKNESS_FINDING, WALL_TYPE_THICKNESS_GROUP, WALL_TYPE_THICKNESS_MATCHES, WALL_TYPE_THICKNESS_RULE,
  WALL_TYPE_THICKNESS_SHEET, WALL_TYPE_THICKNESS_TYPE, WALL_TYPE_THICKNESS_VIEW,
} from "../src/seed/showcase-wall-type-thickness";

describe("Showcase A-1108: a wall whose thickness differs from its type's", () => {
  let m: ModelState;
  let all: Finding[];
  beforeAll(() => {
    installFirstPartyAddOns();
    m = createShowcaseDemoModel();
    const engine = new LintEngine();
    engine.build(m);
    all = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
  });

  it("warns on the wall drawn 4 1/2 in. thick with the 6 in. type, with the message the sheet quotes", () => {
    const hits = all.filter((f) => f.rule === WALL_TYPE_THICKNESS_RULE);
    // The only wall on the Showcase whose thickness differs from its type's.
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ severity: "warning", elementIds: [WALL_TYPE_THICKNESS_DIFFERS, WALL_TYPE_THICKNESS_TYPE].sort() });
    expect(hits[0]!.message).toBe(WALL_TYPE_THICKNESS_FINDING);
  });

  it("leaves the wall that takes its type's thickness alone, and the demo adds no other finding or model problem", () => {
    const type = m.elements[WALL_TYPE_THICKNESS_TYPE];
    const matches = m.elements[WALL_TYPE_THICKNESS_MATCHES];
    const differs = m.elements[WALL_TYPE_THICKNESS_DIFFERS];
    expect(type).toMatchObject({ kind: "element_type", size: { thicknessMm: 152.4 } });
    expect(matches).toMatchObject({ kind: "wall", typeId: WALL_TYPE_THICKNESS_TYPE, thickness: 152.4 });
    expect(differs).toMatchObject({ kind: "wall", typeId: WALL_TYPE_THICKNESS_TYPE, thickness: 114.3 });
    const demo = all.filter((f) => f.elementIds.some((id) => id === WALL_TYPE_THICKNESS_MATCHES || id === WALL_TYPE_THICKNESS_DIFFERS));
    expect(demo.map((f) => f.rule)).toEqual([WALL_TYPE_THICKNESS_RULE]);
    const issues = validateModel(m).filter((i) => i.elementIds?.some((id) => String(id).startsWith("a1108-")));
    expect(issues).toEqual([]);
  });

  it("puts the plan and the quoted finding on sheet A-1108, and keeps the walls out of every other view", () => {
    expect(m.elements[WALL_TYPE_THICKNESS_SHEET]).toMatchObject({ kind: "sheet", number: "A-1108" });
    const viewports = Object.values(m.elements).filter((e) => e.kind === "viewport" && (e as { sheetId?: string }).sheetId === WALL_TYPE_THICKNESS_SHEET);
    expect(viewports.map((v) => (v as { viewId?: string }).viewId)).toEqual([WALL_TYPE_THICKNESS_VIEW]);
    const note = m.elements["note-a1108-wall-type-thickness"];
    expect(JSON.stringify(note)).toContain(JSON.stringify(WALL_TYPE_THICKNESS_FINDING).slice(1, -1));
    // Both walls are in the A-1108 group, hidden in every view but the A-1108 plan.
    const org = organizationOf(m);
    for (const id of [WALL_TYPE_THICKNESS_MATCHES, WALL_TYPE_THICKNESS_DIFFERS]) {
      const group = groupOf(org, m.elements[id]!);
      expect(group).toMatchObject({ id: WALL_TYPE_THICKNESS_GROUP, entry: { defaultVisibility: "hide" } });
    }
    expect(m.elements[WALL_TYPE_THICKNESS_VIEW]).toMatchObject({ kind: "view", props: { groupDisplay: { [WALL_TYPE_THICKNESS_GROUP]: "show" } } });
    // The printed sheet carries both plan labels and the quoted finding.
    const svg = sceneToSvg(buildSheetSceneFor(m, WALL_TYPE_THICKNESS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'");
    expect(svg).toContain("WALL: WARNING");
    expect(svg).toContain("WALL: MATCHES");
    expect(svg).toContain("(1.5\" thinner)");
  });
});
