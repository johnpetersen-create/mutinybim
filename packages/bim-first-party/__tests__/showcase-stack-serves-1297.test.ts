/**
 * @jest-environment node
 *
 * #1297 on the Showcase: P-111's stack 1 serves six rooms, a rooms code of 29
 * characters, longer than the 24 a stack's rooms code once took. The stack
 * schedule there lists it in a SERVES column, and Print Proof finds every
 * value of that schedule on the sheet.
 */
import { sheetProof, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { stacksOf } from "@permitzip/bim-pack-plumbing";
import { VENT_HEADER_SERVES, VENT_HEADER_SHEET } from "../src/seed/showcase-vent-header";
import { createShowcaseDemoModel } from "../src/seed";

const VIEW = "sched-p109-header-stacks";

describe("Showcase P-111: a stack's long rooms code (#1297)", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it("names stack 1 with a rooms code longer than 24 characters and prints it in its tag", () => {
    const code = VENT_HEADER_SERVES["1"] ?? "";
    expect(code.length).toBeGreaterThan(24);
    const stack1 = stacksOf(m.elements).stacks.find((s) => s.number === "1" && s.record?.id === "stack-p109-a");
    expect(stack1?.servesCode).toBe(code);
    expect(stack1?.tag).toContain(`/${code}//1`);
  });

  it("lists each stack's rooms code in the P-111 schedule's SERVES column", () => {
    const view = m.elements[VIEW];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`no schedule ${VIEW}`);
    const def: ScheduleDefinitionV2 = view.props.scheduleV2;
    expect(def.columns.find((c) => c.id === "serves")).toMatchObject({ path: "stack.serves", heading: "SERVES" });
    const serves = openScheduleWithFallback(m, def, { viewId: VIEW, revision: m.revision }).rows().values.get("serves");
    expect(serves?.type === "text" ? [...serves.values] : null).toEqual([VENT_HEADER_SERVES["1"], VENT_HEADER_SERVES["3"]]);
  });

  it("prints every value of that schedule on P-111", () => {
    const r = sheetProof(m, VENT_HEADER_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(r.findings.filter((f) => f.kind === "value_mismatch" && f.ids.includes(VIEW))).toEqual([]);
    expect(r.findings.filter((f) => f.kind === "viewport_overlap" || f.kind === "viewport_overhang")).toEqual([]);
  });
});
