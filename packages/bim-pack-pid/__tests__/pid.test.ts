/** @jest-environment node */
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackConformance, withPackSet } from "@permitzip/bim-pack";
import { PACK_READ_POINT } from "@permitzip/bim-pack/runtime";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { PID_RECORD, PID_RULE, PID_STATUS_READ, pidStatus, PLACE_ON_PID, PID_PACK, PID_SHOWCASE, PID_VALUE, symbolFor } from "../src";
import { device, drawn, lettering, run, SET, skid } from "./helpers/skid";

const PID = PID_SHOWCASE.pid;
const set = (mark: string, values: Record<string, string | null>) => ({ type: "set_element_values", elementIds: [device(mark)], values });
const place = (kind: string, id: string, values: Record<string, string>) => ({ type: PLACE_ON_PID, diagram: PID, records: [{ id, kind, values }] });
const remove = (ids: readonly string[], policy = "disconnect") => ({ type: "delete_elements", ids, policy });
const pin = (pins: Record<string, { dx: number; dy: number }>) => ({ type: "set_view_properties", viewId: PID_SHOWCASE.viewId, props: { diagram: { kind: "pid.diagram", hints: { systemScope: PID, pins } } } });

describe("the example P&ID", () => {
  const base = skid();

  it("is a pack that passes the conformance suite", () => {
    expect(runPackConformance(PID_PACK)).toEqual({ ok: true, problems: [] });
  });

  it("matches the model it was placed from", () => {
    expect(pidStatus(base.elements, PID)).toEqual({ pid: PID, notPlaced: [], notInModel: [], sharedTags: [], linesNotInModel: [], missingSymbols: [], sharedSymbols: [] });
  });

  it("reports the pipe, type and sheet dependencies of the live drawing in id order", () => {
    const valve = base.elements[device("V-EX1")];
    if (valve?.kind !== "part") throw new Error("Missing valve");
    const reads = drawn(base).reads;
    expect(reads).toEqual([...new Set(reads)].sort());
    expect(reads).toEqual(expect.arrayContaining([valve.id, valve.typeId, "pid-ex-run1-s1", PID_SHOWCASE.viewId, "pid-ex-viewport", PID_SHOWCASE.sheetId]));
  });

  it("prints tags, pipe sizes and normal positions the model holds now", () => {
    expect(lettering(base)).toEqual(expect.arrayContaining(["P-EX1", "V-EX1", "V-EX3 NC", '4" RW-EX1']));
    const changed = run(base, { type: "set_parameters", id: device("V-EX1"), scope: "instance", values: {}, mark: "V-EX9" }, set("V-EX9".replace("9", "3"), { [PID_VALUE.normalPosition]: "Open" }));
    const text = lettering(changed);
    expect(text).toEqual(expect.arrayContaining(["V-EX9", "V-EX3"]));
    expect(text).not.toContain("V-EX1");
    expect(text).not.toContain("V-EX3 NC");
  });

  it("keeps the tag and says so when its device is deleted", () => {
    const gone = run(base, remove([device("V-EX2")]));
    expect(lettering(gone)).toEqual(expect.arrayContaining(["V-EX2", "NOT IN MODEL"]));
    expect(pidStatus(gone.elements, PID).notInModel).toEqual(["V-EX2"]);
    expect(() => run(base, remove([device("V-EX2")], "refuse"))).toThrow("pid-ex-tag-v-ex2");
  });

  it("lists a device that names the P&ID, by its name or its sheet's number, until it is placed or left out", () => {
    const record = "pid-ex-tag-v-ex2";
    const removed = run(base, remove([record]));
    expect(pidStatus(removed.elements, PID).notPlaced).toEqual(["V-EX2"]);
    expect(lettering(removed).join(" ")).toContain("NOT PLACED YET: V-EX2");
    const renumbered = run(removed, { type: "set_sheet_properties", sheetId: PID_SHOWCASE.sheetId, number: "D-900" }, set("V-EX2", { [PID_VALUE.drawnOn]: "D-900" }));
    expect(pidStatus(renumbered.elements, PID).notPlaced).toEqual(["V-EX2"]);
    const leftOut = run(removed, place(PID_RECORD.sheet, "pid-ex-sheet-record", { left_out: "V-EX2" }));
    expect(pidStatus(leftOut.elements, PID).notPlaced).toEqual([]);
  });
});

describe("moving a symbol", () => {
  const linePoints = (model: ModelState) =>
    drawn(model).items.flatMap((item) => ("points" in item && Array.isArray(item.points) ? [JSON.stringify(item.points)] : []));

  it("takes the pipes that name it along", () => {
    const base = skid();
    const moved = run(base, pin({ [device("V-EX3")]: { dx: 20, dy: 30 } }));
    const at = (model: ModelState) => drawn(model).boxes.find((b) => b.elementId === device("V-EX3"));
    expect((at(moved)?.min.x ?? 0) - (at(base)?.min.x ?? 0)).toBeCloseTo(20, 1);
    // The header ended on V-EX3 at 560, 150. It ends 20 to the right and 30 up now.
    expect(linePoints(base).some((p) => p.includes('"x":580'))).toBe(false);
    expect(linePoints(moved).some((p) => p.includes('"x":580'))).toBe(true);
    // The control signal ends on the pump's edge, 12 symbol units over its middle, before and after a move.
    const lifted = run(base, pin({ [device("P-EX1")]: { dx: 0, dy: 10 } }));
    expect(linePoints(base).some((p) => p.includes('"x":80,"y":-142.62'))).toBe(true);
    expect(linePoints(lifted).some((p) => p.includes('"x":80,"y":-132.62'))).toBe(true);
  });
});

describe("placing on a P&ID", () => {
  const base = skid();
  it.each([
    [place(PID_RECORD.tag, "t-x", { at: "12;40" }), /at takes places in millimetres/],
    [place(PID_RECORD.tag, "t-x", { of: device("V-EX1") }), /give the symbol a fixed point/],
    [place(PID_RECORD.tag, "t-x", { at: "@V-EX1" }), /one fixed point/],
    [place(PID_RECORD.tag, "t-x", { at: "1,2 3,4" }), /one fixed point/],
    [place(PID_RECORD.tag, "t-x", { colour: "red" }), /has no "colour"/],
    [place(PID_RECORD.markup, "m-x", { form: "cloud" }), /form is one of/],
    [place(PID_RECORD.line, "l-x", { path: "10,10 20,20/sideways" }), /"20,20\/sideways" is not one/],
    [place(PID_RECORD.tag, device("V-EX1"), { at: "1,1" }), /already another item/],
  ])("refuses %# in words", (command, words) => {
    expect(() => run(base, command)).toThrow(words);
  });

  it("names a symbol a line leans on that isn't there, and draws no line to the wrong spot", () => {
    const model = run(base, place(PID_RECORD.line, "pid-ex-line-x", { line: PID_SHOWCASE.line.header, path: "10,10 @NOWHERE" }));
    expect(pidStatus(model.elements, PID).missingSymbols).toEqual(["NOWHERE"]);
    expect(lettering(model).join(" ")).toContain("FOLLOWS ONE: NOWHERE");
  });

  it("does not count a soft-deleted device as a match or a duplicate", () => {
    const twin = run(base, { type: "set_parameters", id: device("V-EX2"), scope: "instance", values: {}, mark: "V-EX1" });
    const id = device("V-EX2"), valve = twin.elements[id];
    if (valve?.kind !== "part") throw new Error("Missing second valve");
    const elements = { ...twin.elements, [id]: { ...valve, deleted: true as const } };
    expect(pidStatus(elements, PID).notInModel).toEqual(["V-EX2"]);
    expect(pidStatus(elements, PID).sharedSymbols).toEqual([]);
  });

  it("reports an instrument bubble tied to an unknown symbol", () => {
    const model = run(base, place(PID_RECORD.tag, "pid-ex-tag-fe-ex1", { of: device("FE-EX1"), at: "470,150", bubble: "@NOWHERE" }));
    expect(pidStatus(model.elements, PID).missingSymbols).toEqual(["NOWHERE"]);
  });

  it("doesn't guess between two devices that share a tag", () => {
    const twin = run(base, { type: "set_parameters", id: device("V-EX2"), scope: "instance", values: {}, mark: "V-EX1" }, place(PID_RECORD.tag, "pid-ex-tag-v-ex1", { tag: "V-EX1", at: "240,150" }));
    expect(pidStatus(twin.elements, PID).sharedTags).toEqual(["V-EX1"]);
  });

  it("follows no symbol by a name that two of them share, says so, and still follows each by its record's id", () => {
    // Both tags name their own device by id, so only the name a line follows is in doubt.
    const twin = run(base, { type: "set_parameters", id: device("V-EX2"), scope: "instance", values: {}, mark: "V-EX1" });
    const following = (path: string) => run(twin, place(PID_RECORD.line, "pid-ex-line-x", { path }));
    // Only the added line starts at 10,10, so its other end says which symbol it followed.
    const ends = (model: ModelState) => drawn(model).items.flatMap((item) => (item.kind === "drawing_item" && item.shape === "polyline" && item.points[0]?.x === 10 ? [item.points.at(-1)] : []));

    const byMark = following("10,10 @V-EX1");
    expect(pidStatus(byMark.elements, PID)).toMatchObject({ sharedTags: [], missingSymbols: [], sharedSymbols: ["V-EX1"] });
    expect(ends(byMark)).toEqual([]);
    expect(lettering(byMark).join(" ")).toContain("SEVERAL SYMBOLS SHARE THIS NAME, SO NO LINE OR NOTE FOLLOWS IT: V-EX1");

    expect(ends(following("10,10 @pid-ex-tag-v-ex1"))).toEqual([{ x: 240, y: -150 }]);
    expect(ends(following("10,10 @pid-ex-tag-v-ex2"))).toEqual([{ x: 240, y: -230 }]);
    // The tag it was placed with is still its own.
    expect(ends(following("10,10 @V-EX2"))).toEqual([{ x: 240, y: -230 }]);
  });
});

it("builds a skid the other checks find nothing wrong with", () => {
  const model = skid();
  const found = withPackSet(SET, () => {
    const engine = new LintEngine();
    engine.build(model);
    return engine.check({ config: DEFAULT_LINT_CONFIG });
  });
  // unit-sanity asks any small view for a bigger crop, a live diagram's too, which has none to set.
  expect(found.filter((f) => f.rule !== "unit-sanity").map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
});

describe("the check", () => {
  const findings = (model: ModelState) =>
    withPackSet(SET, () => {
      const engine = new LintEngine();
      engine.build(model);
      return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === PID_RULE);
    });

  it("passes the example and gives one finding naming what doesn't match", () => {
    const base = skid();
    expect(findings(base)).toEqual([]);
    const found = findings(run(base, remove([device("V-EX2"), "pid-ex-tag-v-ex1"])));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("In the model but not placed on it: V-EX1. Drawn on it but not in the model: V-EX2.");
  });
});

describe("the status read", () => {
  const read = SET.rowsByPack(PACK_READ_POINT).flatMap(({ rows }) => rows).find((r) => r.id === PID_STATUS_READ);
  it("answers for every P&ID, and refuses a slice that would read as missing devices", () => {
    const { elements, ...rest } = skid();
    expect(read?.run({ elements, ...rest }, {}, { holdsAll: () => true })).toEqual({ pids: [pidStatus(elements, PID)] });
    expect(read?.run({ elements, ...rest }, {}, { holdsAll: (kind) => kind !== "part" })).toEqual({ refused: expect.stringContaining('kinds: ["part"]') });
  });
});

it("picks a symbol from a device's family name, the more exact word first", () => {
  expect(["Ball check valve", "Motorized ball valve", "Ball valve", "Swing check valve", "Magnetic flow meter", "Pressure gauge", "End suction pump", "Tank"].map(symbolFor)).toEqual(["check", "motor_valve", "ball", "check", "flow_meter", "instrument", "pump", null]);
});

it("adds nothing to a model that doesn't have it", () => {
  expect(PackSet.create([]).rowsByPack(PACK_READ_POINT).flatMap(({ rows }) => rows).some((r) => r.id.startsWith("pid."))).toBe(false);
  expect(asElementId(PID_SHOWCASE.sheetId)).toBe("pid-ex-sheet");
});
