/**
 * @jest-environment node
 *
 * #2291: the installed-status view filter. Each element in a construction
 * stage, or with an installed record, takes one class on a day: inspected,
 * installed, late (its stage's planned finish has passed with no install),
 * not installed yet, or a record that can't be read. Other elements keep
 * their own look. A step recorded after the day doesn't count yet.
 */
import { INSTALL_FILTER_CLASSES, installStatusFilter, installStatusFilterProblem, type BimElement, type InstallFilterClass, type InstallStatusFilter, type ModelState } from "../src";
import { commit, threeOffices } from "./q7-fixtures";

/** Stage A (W-11..W-13, D-12) runs 2027-01-04 to 2027-01-29; stage B (W-14, W-15) runs through February; stage C has no dates. */
function planned(): ModelState {
  let m = threeOffices();
  m = commit(m, { type: "add_construction_stage", stageId: "st-a", name: "Stage A", plannedStart: "2027-01-04", plannedFinish: "2027-01-29" });
  m = commit(m, { type: "add_construction_stage", stageId: "st-b", name: "Stage B", plannedStart: "2027-02-01", plannedFinish: "2027-02-26" });
  m = commit(m, { type: "add_construction_stage", stageId: "st-c", name: "Stage C, undated" });
  m = commit(m, { type: "set_construction_stage", elementIds: ["W-11", "W-12", "W-13", "D-12"], stageId: "st-a" });
  m = commit(m, { type: "set_construction_stage", elementIds: ["W-14", "W-15"], stageId: "st-b" });
  return m;
}

const set = (elementIds: string[], rest: Record<string, unknown>) => ({ type: "set_install_status", elementIds, ...rest });
const classes = (f: InstallStatusFilter): Record<InstallFilterClass, readonly string[]> =>
  Object.fromEntries(f.groups.map((g) => [g.status, g.elementIds])) as Record<InstallFilterClass, readonly string[]>;

describe("#2291 installed-status view filter", () => {
  it("classes staged and recorded elements on a day, late from the stage's planned finish, and leaves the rest alone", () => {
    let m = planned();
    m = commit(m, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10" }));
    m = commit(m, set(["W-11"], { status: "inspected", on: "2027-01-12" }));
    m = commit(m, set(["W-14"], { status: "installed", on: "2027-02-20" }));

    const before = installStatusFilter(m.elements, "2027-01-28");
    expect(classes(before)).toEqual({ inspected: ["W-11"], installed: ["W-12"], late: [], not_started: ["D-12", "W-13", "W-14", "W-15"], unreadable: [] });

    // The finish day counts as due: W-13 and D-12 are late from 2027-01-29.
    const due = installStatusFilter(m.elements, "2027-01-29");
    expect(classes(due).late).toEqual(["D-12", "W-13"]);
    expect(due.groups.map((g) => g.status)).toEqual([...INSTALL_FILTER_CLASSES]);
    expect(due.classed).toBe(6);
    // Elements in no stage and with no record are not classed.
    const classed = new Set(due.groups.flatMap((g) => g.elementIds));
    const unclassed = Object.keys(m.elements).filter((id) => !classed.has(id));
    expect(unclassed.length).toBeGreaterThan(0);
    expect(unclassed.every((id) => !("installStatus" in m.elements[id]!))).toBe(true);

    // W-14's install was recorded after 2027-02-10, so it doesn't count yet; later it does.
    expect(classes(installStatusFilter(m.elements, "2027-02-10")).not_started).toContain("W-14");
    expect(classes(installStatusFilter(m.elements, "2027-02-27"))).toMatchObject({ installed: ["W-12", "W-14"], late: ["D-12", "W-13", "W-15"] });
  });

  it("classes a recorded element outside any stage, and names a record it can't read instead of calling it not started", () => {
    let m = planned();
    m = commit(m, { type: "set_construction_stage", elementIds: ["W-15"], stageId: null });
    m = commit(m, set(["W-15"], { status: "installed", on: "2027-01-05" }));
    const bad = { ...m, elements: { ...m.elements, "W-12": { ...m.elements["W-12"]!, installStatus: { installed: { on: "soon" } } } as BimElement } };
    const f = installStatusFilter(bad.elements, "2027-02-01");
    expect(classes(f).installed).toEqual(["W-15"]);
    expect(classes(f).unreadable).toEqual(["W-12"]);
    expect(classes(f).late).not.toContain("W-12");
    expect(f.problems).toEqual([{ elementId: "W-12", message: "its installed day is not a date" }]);
  });

  it("leaves out a deleted element (a tombstone), even one with the same installed record as a live one", () => {
    let m = planned();
    m = commit(m, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10" }));
    // A tombstone keeps its last record. W-12 was installed; W-13, staged with no install, would be late by the 29th.
    const tomb = (id: string) => ({ ...m.elements[id]!, deleted: true }) as BimElement;
    const elements = { ...m.elements, "W-12": tomb("W-12"), "W-13": tomb("W-13") };
    const f = installStatusFilter(elements, "2027-01-29");
    expect(classes(f)).toEqual({ inspected: [], installed: ["W-11"], late: ["D-12"], not_started: ["W-14", "W-15"], unreadable: [] });
    expect(f.classed).toBe(4);
  });

  it("follows an edit and its undo, and refuses a day that isn't a date", () => {
    const m = planned();
    const after = commit(m, set(["W-13"], { status: "installed", on: "2027-01-20" }));
    expect(classes(installStatusFilter(after.elements, "2027-01-29")).late).toEqual(["D-12", "W-11", "W-12"]);
    expect(classes(installStatusFilter(m.elements, "2027-01-29")).late).toEqual(["D-12", "W-11", "W-12", "W-13"]);
    expect(installStatusFilterProblem("2027-13-01")).toMatch(/is not a date/);
    expect(() => installStatusFilter(m.elements, "today")).toThrow(/"today" is not a date/);
  });
});
