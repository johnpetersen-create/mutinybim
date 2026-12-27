/**
 * IRC 2021 R602.10.6: least lengths, lengths counted and limits against the
 * code's text (Tables R602.10.4, R602.10.5, R602.10.6.1 and R602.10.6.4,
 * codes.iccsafe.org, read 2026-12-26). Forces are round test numbers.
 */
import { alternatePanel, type AlternateMethod, type AlternatePanelInput } from "../src";

const source = "test source";
const stated = {
  headerFt: 8, garageDoor: true, roofCoveringPsf: 3,
  holdDown: { needLb: 3600, wallFt: 12, haveLb: 4000, source }, strap: { needLb: 1000, openingFt: 18, wallFt: 12, ponyFt: 4, haveLb: 1200, source },
};
type Over = { -readonly [K in keyof AlternatePanelInput]?: AlternatePanelInput[K] } & { sdc?: "B" | "D1"; mph?: number; exposure?: "B" | "D"; supports?: "roof" | "roof_1_floor" | "roof_2_floors"; say?: object };
const panel = (method: AlternateMethod, lengthIn: number, o: Over = {}) => {
  const { sdc = "B", mph = 115, exposure = "B", supports = "roof", say, ...rest } = o;
  return alternatePanel({
    method, lengthIn, wallHeightFt: 9, beside: [{ widthFt: 16, headFt: 7 }], stories: supports === "roof" ? 1 : supports === "roof_1_floor" ? 2 : 3,
    basis: { dwelling: { kind: "detached", source }, wind: { mph, exposure, source }, seismic: { sdc, source }, veneer: { kind: "none", source } },
    story: { level: "L", supports, heightFt: 12, eaveToRidgeFt: 6, source }, stated: { ...stated, ...say }, ...rest,
  });
};
const least = (m: AlternateMethod, wallHeightFt: number, o: Over = {}) => panel(m, 100, { wallHeightFt, say: { headerFt: Math.min(10, wallHeightFt) }, ...o }).leastIn;

describe("Table R602.10.5, least lengths", () => {
  it.each<[string, AlternateMethod, Over, (number | null)[]]>([
    ["ABW", "ABW", {}, [28, 32, 34, 38, 42]],
    ["ABW in SDC D: none over 10 ft", "ABW", { sdc: "D1" }, [32, 32, 34, null, null]],
    ["CS-G", "CS-G", {}, [24, 27, 30, 33, 36]],
    ["PFH under a roof", "PFH", {}, [16, 16, 16, 16, 16]],
    ["PFH under a floor", "PFH", { supports: "roof_1_floor" }, [24, 24, 24, 24, 24]],
    ["PFG", "PFG", {}, [24, 27, 30, 30, 30]],
    ["CS-PF", "CS-PF", {}, [16, 18, 20, 20, 20]],
  ])("%s at 8 to 12 ft walls", (_n, m, o, expected) => { expect([8, 9, 10, 11, 12].map((h) => least(m, h, o))).toEqual(expected); });
  it("runs straight between rows, and an inch under is no panel", () => {
    expect(least("ABW", 8.5)).toBeCloseTo(30, 6);
    expect(panel("PFG", 24)).toMatchObject({ counted: true, problem: null });
    expect(panel("PFG", 23)).toMatchObject({ counted: false, creditIn: 0, problem: null, why: expect.stringMatching(/under the 24.0 in/) });
  });
});

describe("what each counts for", () => {
  it("48 in for ABW and PFH, 1.5 times for PFG and CS-PF, its length for CS-G and for CS-PF in SDC D", () => {
    expect([panel("ABW", 36), panel("PFH", 16), panel("PFH", 60), panel("PFG", 24), panel("CS-PF", 20), panel("CS-PF", 20, { sdc: "D1" }), panel("CS-G", 30)].map((p) => p.creditIn)).toEqual([48, 48, 48, 36, 30, 20, 30]);
  });
});

describe("where a method isn't allowed", () => {
  it.each<[string, AlternateMethod, Over, RegExp]>([
    ["PFG in SDC D", "PFG", { sdc: "D1" }, /not for Seismic Design Categories D0 to D2/],
    ["the top of two stories", "PFH", { stories: 2 }, /single story or the first of two/],
    ["under two floors", "ABW", { supports: "roof_2_floors" }, /single story or the first of two/],
    ["CS-G under a floor", "CS-G", { supports: "roof_1_floor" }, /roof or gable end wall only/],
    ["CS-G beside a full-height opening", "CS-G", { beside: [{ widthFt: 9, headFt: 9 }] }, /full-height opening/],
    ["CS-G in SDC D under a heavy roof", "CS-G", { sdc: "D1", say: { roofCoveringPsf: 4 } }, /3 psf at most/],
    ["an opening over 18 ft", "PFH", { beside: [{ widthFt: 18.5, headFt: 7 }] }, /over the 18 ft/],
    ["wind past the strap table", "CS-PF", { mph: 135 }, /stop at 130 mph/],
    ["exposure D", "CS-PF", { exposure: "D" }, /no strap for exposure D/],
    ["a header over 10 ft", "PFH", { wallHeightFt: 12, say: { headerFt: 10.5 } }, /over 10 ft/],
    ["a wall over 12 ft", "PFH", { wallHeightFt: 12.5, say: { headerFt: 10 } }, /over 12 ft/],
    ["a pony wall over 4 ft", "PFH", { wallHeightFt: 12, say: { headerFt: 7.5 } }, /pony wall is 4.5 ft/],
    ["a header below the opening's head", "PFH", { say: { headerFt: 6 } }, /isn't between/],
  ])("%s", (_n, m, o, why) => { expect(panel(m, 48, o)).toMatchObject({ counted: false, creditIn: 0, problem: "limit", why: expect.stringMatching(why) }); });
  it("a pier with no opening beside it is only not a portal panel", () => { expect(panel("PFH", 48, { beside: [] })).toMatchObject({ counted: false, problem: null }); expect(panel("ABW", 48, { beside: [] }).counted).toBe(true); });
});

describe("a reading below what the code starts at is refused", () => {
  const { holdDown, strap } = stated;
  // Table R602.10.6.1: 1,800 lb for one story to 10 ft, 2,000 at 11 ft and so 1,900 at 10.5 ft; 3,000 lb under a story.
  const abw = (needLb: number, wallHeightFt: number, supports: "roof" | "roof_1_floor" = "roof") => panel("ABW", 60, { wallHeightFt, supports, say: { holdDown: { ...holdDown, needLb, haveLb: 9000 } } });
  it("alternate panels by story and height", () => {
    expect(abw(1799, 9).why).toMatch(/asks for 1800 lb/);
    expect(abw(1800, 9).counted).toBe(true);
    expect(abw(1899, 10.5).why).toMatch(/asks for 1900 lb/);
    expect(abw(2999, 9, "roof_1_floor").why).toMatch(/asks for 3000 lb/);
  });
  it("a portal frame's 3,500 lb hold-down and 1,000 lb strap", () => {
    expect(panel("PFH", 24, { say: { holdDown: { ...holdDown, needLb: 3499 } } }).why).toMatch(/asks for 3500 lb/);
    expect(panel("PFH", 24, { say: { strap: { ...strap, needLb: 999 } } }).why).toMatch(/starts at 1000 lb/);
  });
});

describe("the forces the engineer read", () => {
  it("asks for each one missing, and counts nothing until then", () => {
    const missing = (m: AlternateMethod, key: string) => panel(m, 48, { say: { [key]: undefined } });
    for (const [m, key] of [["ABW", "holdDown"], ["PFH", "holdDown"], ["PFH", "strap"], ["PFG", "strap"], ["CS-PF", "strap"], ["CS-PF", "headerFt"], ["PFG", "garageDoor"], ["CS-G", "garageDoor"]] as const) expect([m, key, missing(m, key).counted, missing(m, key).problem]).toEqual([m, key, false, "inputs"]);
  });
  it("refuses a weaker device, and a force read for a smaller wall, opening or pony wall", () => {
    const strap = stated.strap, holdDown = stated.holdDown;
    const why = (say: object, m: AlternateMethod = "PFH") => panel(m, 48, { say }).why;
    expect(why({ holdDown: { ...holdDown, haveLb: 3599 } })).toMatch(/carries 3599 lb and Figure R602.10.6.2 asks for 3600/);
    expect(why({ holdDown: { ...holdDown, wallFt: 8 } }, "ABW")).toMatch(/read for a 8 ft wall/);
    expect(why({ strap: { ...strap, haveLb: 999 } })).toMatch(/strap carries 999 lb/);
    for (const past of [{ openingFt: 15 }, { wallFt: 8 }, { ponyFt: 0.5 }]) expect(why({ strap: { ...strap, ...past } })).toMatch(/Read Table R602.10.6.4 again/);
  });
});
