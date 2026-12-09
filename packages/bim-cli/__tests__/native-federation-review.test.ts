/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, sha256HexOf, withUpgradePolicy, type Command, type FederationPlan, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (text: string) => new TextEncoder().encode(text);

function specimen(modelId: string, revision: number, length: number): Uint8Array {
  let head: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "wall", levelId: "ground", size: { thicknessMm: 200, heightMm: 2500 },
      placement: { kind: "line", start: { x: 1000, y: 0 }, end: { x: length, y: 0 } } },
  ];
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(head, command));
    if (!result.ok) throw new Error(result.error.message);
    head = result.model;
  }
  return encode(modelFileText({ ...head, revision: asRevision(revision) }));
}

function fixture() {
  const a1 = specimen("architecture", 2, 4000), a2 = specimen("architecture", 3, 5000);
  const s1 = specimen("structure", 6, 3000), s2 = specimen("structure", 7, 4500);
  const disk = new Map<string, Uint8Array>([["a1.json", a1], ["s1.json", s1], ["a2.json", a2], ["s2.json", s2]]);
  const base: FederationPlan = {
    projectId: "synthetic-project", frameId: "coordination-grid", milestoneId: "first", reviewedOn: "2027-01-14",
    sources: [
      { id: "arch", modelId: "architecture", revision: 2, contentSha256: sha256HexOf(a1), discipline: "Architecture",
        registration: { coordinateSetupId: "control-1", translationMm: [0, 0, 0], rotationDeg: 0 } },
      { id: "struct", modelId: "structure", revision: 6, contentSha256: sha256HexOf(s1), discipline: "Structure",
        registration: { coordinateSetupId: "control-1", translationMm: [10000, 0, 0], rotationDeg: 90 } },
    ],
    members: [
      { id: "arch-wall", sourceId: "arch", elementId: "wall", state: "linked" },
      { id: "struct-wall", sourceId: "struct", elementId: "wall", state: "reviewed", reviewRef: "first-review" },
    ],
    activities: [
      { id: "finish", title: "Finish walls", memberIds: ["arch-wall"], start: "2027-01-02", finish: "2027-01-15" },
      { id: "frame", title: "Build frame", memberIds: ["struct-wall"], start: "2027-02-01", finish: "2027-02-15" },
    ],
    observations: [],
  };
  const later: FederationPlan = {
    ...base, milestoneId: "second", reviewedOn: "2027-01-20",
    sources: base.sources.map((row) => row.id === "arch" ? { ...row, revision: 3, contentSha256: sha256HexOf(a2) } : { ...row, revision: 7, contentSha256: sha256HexOf(s2) }),
    members: [base.members[0]!, { ...base.members[1]!, state: "provisional", reviewRef: undefined }],
    observations: [{ memberId: "struct-wall", date: "2027-01-17", state: "in-progress", evidenceRef: "field-photo-12" }],
  };
  async function invoke(...argv: string[]) {
    let out = "", err = "";
    const io: MutinyIo = {
      repoRoot: "not-used", readFile: async () => { throw new Error("Unscoped read"); }, readFileIfExists: async (name) => disk.get(name) ?? null,
      writeFile: async () => { throw new Error("No replacing files"); },
      writeNewFile: async (name, bytes) => { if (disk.has(name)) return false; disk.set(name, bytes); return true; },
      stdout: (text) => { out += text; }, stderr: (text) => { err += text; },
    };
    const code = await runMutiny(["federation", ...argv, "--json"], io);
    return { code, out, err };
  }
  async function prepare(plan: FederationPlan, name: string, previous?: string) {
    disk.set("plan.json", encode(JSON.stringify(plan)));
    const args = previous ? ["--previous", previous] : [];
    const result = await invoke("prepare", "plan.json", ...args);
    if (result.code === 0) disk.set(name, encode(result.out));
    return result;
  }
  const compare = (...args: string[]) => invoke("compare", "old.json", "new.json",
    "--retained-first", "a1.json", "--retained-second", "s1.json", "--current-first", "a2.json", "--current-second", "s2.json", ...args);
  return { disk, a1, a2, s1, s2, base, later, compare, prepare };
}

it("reopens both exact historical disciplines, keeps dated plan and observation separate, and exports native 3D without overwriting", async () => {
  const f = fixture();
  expect((await f.prepare(f.base, "old.json")).code).toBe(0);
  expect((await f.prepare(f.later, "new.json", "old.json")).code).toBe(0);
  const response = await f.compare("--frame", "current", "--out", "selected.glb");
  expect(response).toMatchObject({ code: 0, err: "" });
  const glb = f.disk.get("selected.glb")!;
  const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  expect(header.getUint32(0, true)).toBe(0x46546c67);
  expect(JSON.parse(response.out)).toMatchObject({
    retained: {
      date: "2027-01-14", sources: [{ revision: 2 }, { revision: 6 }],
      rows: [{ planned: "planned-in-progress", observed: "not-observed" }, { planned: "planned-not-started", observed: "not-observed" }],
      geometry: { boundsMm: { min: [1000, -100, 0], max: [10100, 3000, 2500] } },
    },
    current: {
      date: "2027-01-20", sources: [{ revision: 3 }, { revision: 7 }],
      rows: [
        { member: { state: "linked" }, planned: "planned-complete", observed: "not-observed" },
        { member: { state: "provisional" }, planned: "planned-not-started", observed: "in-progress", evidence: { evidenceRef: "field-photo-12" } },
      ],
      geometry: { boundsMm: { min: [1000, -100, 0], max: [10100, 4500, 2500] } },
    },
    exported: { frame: "current", sha256: sha256HexOf(glb) },
  });
  expect(f.disk.get("a2.json")).toEqual(f.a2);
  expect(f.disk.get("s1.json")).toEqual(f.s1);
  expect((await f.compare("--frame", "current", "--out", "selected.glb")).err).toContain("already exists");
  const observed = await f.compare("--mode", "observed", "--date", "2027-01-17");
  expect(JSON.parse(observed.out)).toMatchObject({
    retained: { rows: [{ geometry: "outside-date-filter" }, { geometry: "outside-date-filter" }] },
    current: { rows: [{ geometry: "outside-date-filter" }, { geometry: "included" }] },
  });
});

it("rejects detached history, stale carried review, unavailable sources and mismatches outside the render filter", async () => {
  const f = fixture();
  expect((await f.prepare(f.base, "old.json")).code).toBe(0);
  const oldReview = { ...f.later, members: f.base.members };
  expect((await f.prepare(oldReview, "new.json", "old.json")).err).toContain("earlier drawing or placement");
  await f.prepare(f.later, "new.json");
  expect((await f.compare()).err).toContain("direct successor");
  await f.prepare(f.later, "new.json", "old.json");
  f.disk.delete("s1.json");
  expect((await f.compare("--mode", "observed")).err).toContain("unavailable");
  f.disk.set("s1.json", f.s2);
  expect((await f.compare("--mode", "observed", "--frame", "current", "--out", "wrong.glb")).err).toContain("do not match its saved source digest");
  expect(f.disk.has("wrong.glb")).toBe(false);
});
