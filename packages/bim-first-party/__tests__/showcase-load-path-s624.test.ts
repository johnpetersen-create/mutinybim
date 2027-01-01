/**
 * @jest-environment node
 *
 * Showcase S-624: supplier trusses carried to footings, a stud pack and a joist designed under what reaches them.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { gravityTransferOf, woodDesignRecords, woodDesignState } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { GRAVITY_TRANSFER_IDS } from "../src/seed/showcase-gravity-transfer";
import { girderTruss, LOAD_PATH_GROUP, LOAD_PATH_IDS as ids, LOAD_PATH_SHEET, PACK_KEYS, trussType } from "../src/seed/showcase-load-path";

const model = guestStudy("showcase-s624", LOAD_PATH_GROUP);
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const designs = (m: ModelState, transfer: string = ids.transfer) => withModelStatePacks(m, () => woodDesignRecords(m.elements, transfer).map((r) => ({ key: r.memberKey, status: r.status, util: r.maxUtilisation, ...woodDesignState(m.elements, r, "imperial") })));

describe("Showcase S-624: truss load path", () => {
  it("carries the suppliers' reactions to the footings with nothing left over", () => {
    const r = withModelStatePacks(model, () => gravityTransferOf(model.elements, model.elements[ids.transfer]!, "imperial")!);
    const lb = (n: number) => Math.round(n / 4.4482216152605);
    expect(r.findings.map((f) => `${f.severity} ${f.message}`)).toEqual([]);
    expect(r.complete).toBe(true);
    // Each wall: four T1 and GT1; and 80 plf over 16 ft of wall.
    expect(r.result.foundations.map((f) => [lb(f.load.dead), lb(f.load.snow), lb(f.load.wind_up)])).toEqual([[4 * 330 + 1400 + 1280, 4 * 510 + 2400, -(4 * 400 + 1600)], [4 * 330 + 1400 + 1280, 4 * 510 + 2400, -(4 * 400 + 1600)]]);
  });
  it("designs the packs and S-611's joist under it, and a truss revision makes only the packs stale", () => {
    expect(designs(model)).toEqual([...PACK_KEYS].sort().map((key) => expect.objectContaining({ key, status: "passes", stale: false })));
    // The joist, and S-659's timber post.
    expect(designs(model, GRAVITY_TRANSFER_IDS.transfer)).toEqual([expect.objectContaining({ status: "passes", stale: false }), expect.objectContaining({ status: "passes", stale: false })]);
    const revised = run(model, { type: "save_part_types", label: "GT1 revision B", types: [trussType("s624-gt1", girderTruss(3200, "B"))] } as Command);
    expect(designs(revised).map((d) => d.stale)).toEqual([true, true]);
    expect(designs(revised, GRAVITY_TRANSFER_IDS.transfer).map((d) => d.stale)).toEqual([false, false]);
  });
  it("prints clean on its sheet, and a guest's copy holds no reaction or design value", () => {
    expect(sheetProof(model, LOAD_PATH_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    const guest = playCopy(model, GUEST_STUDY).model;
    expect(JSON.stringify(guest.elements[ids.transfer] ?? {})).not.toMatch(/Synthetic/);
    expect(JSON.stringify(guest)).not.toMatch(/drawing GT1/);
    // The packs are drawn, but numbered: a name can say what a pack carries.
    expect(JSON.stringify(guest.elements[ids.wallFraming[0]])).toContain('{\\"id\\":\\"P1\\"');
  });
});
