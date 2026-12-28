/** @jest-environment node */
// Showcase sheet G-456 states what stops one truck empty and loaded. Here its script asks Moves, and so does the check the walk uses.
import { SHOWCASE_CARRY } from "@permitzip/bim-first-party/seed";
import { asElementId, forkLoadOf, partTypeIssues, type LoadPlace } from "@permitzip/bim-kernel";
import { openDrive } from "@permitzip/bim-moves";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import example from "../examples/carry-a-load";
import { parts, runScript, searchReference, sliceModel, units } from "../src";

const freshShowcase = withShowcaseFixture();
const { crate, faceMm, gate, gateAt, inMm, long, stopsMm, truck } = SHOWCASE_CARRY;

it.each(["lift a crate", "crate on forks", "forks", "empty truck", "load a truck", "carry a load"])("finds the gate example for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("carry-a-load");
});

it("backs out empty and not with the crate, where the sheet and the arithmetic say", async () => {
  expect([inMm, stopsMm]).toEqual([13_930 - 930, 8000 + 100 - 930]);
  const out = await runScript(example, { slice: sliceModel(freshShowcase(), { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {}), scriptHash: "sha256:g456", values: {} });
  expect(out).toMatchObject({ kind: "edits", steps: 0 });
  const [empty, loaded] = (out.report ?? []).map((r) => r.value) as unknown as Record<string, unknown>[];
  expect(empty).toEqual({ state: "not-proven", hits: "Nothing found in the way.", confirmedAtMm: null, stopsMm: null, clearBeforeMm: 0, unresolvedCount: expect.any(Number) });
  expect(loaded).toMatchObject({ state: "blocked", hits: "CRATE-1 meets LOWBEAM-2" });
  expect(loaded?.confirmedAtMm).toBeCloseTo(stopsMm, 0);
  // No inventory attestation. An unknown obstacle could precede even the confirmed gate contact.
  for (const trip of [empty, loaded]) {
    expect(trip).toMatchObject({ stopsMm: null, clearBeforeMm: 0 });
    expect(trip?.unresolvedCount).toBeGreaterThan(0);
  }
}, 180_000);

it("stops the drive in a walk there too: in empty, up with the crate, and back to the gate", () => {
  const model = freshShowcase(), check = openDrive(model, truck), near = [gate, crate, SHOWCASE_CARRY.floor];
  const forks = check?.forks;
  if (!check || !forks) throw new Error("the forklift should have forks");
  const pose = (xMm: number) => ({ xMm, yMm: 0, headingDeg: 0 });
  const met = check.step(pose(0), pose(14_000), {}, 0, near);
  expect(met).toMatchObject({ obstacleId: crate, piece: "Carriage" });
  expect((met?.share ?? NaN) * 14_000).toBeCloseTo(inMm, 1);
  expect(check.step(pose(inMm), pose(0), { lift: 150 }, 0, near)).toBeNull();

  const loads = new Map<string, LoadPlace>();
  const scene = { pose: pose(inMm - 0.01), upMm: 0, nearIds: near, loads, valuesAt: (share: number) => ({ lift: 150 * share }) };
  const lifted = forks.under(scene);
  if (!lifted?.place) throw new Error(`it should lift: ${lifted?.refused}`);
  loads.set(crate, lifted.place);
  const back = check.step(pose(inMm - 0.01), pose(0), { lift: 150 }, 0, near, loads);
  expect(back).toMatchObject({ obstacleId: gate, loadId: crate });
  expect(inMm - (back?.share ?? NaN) * inMm).toBeCloseTo(stopsMm, 0);
  // It is wider than the gate, and the truck isn't.
  expect(long.long).toBeGreaterThan(gateAt.clear);
  expect(faceMm).toBe(930);
}, 180_000);

it("lifts the small crates, and leaves the one that says it is too heavy", () => {
  const model = freshShowcase();
  const kg = (id: string) => { const part = model.elements[asElementId(id)], type = part?.kind === "part" ? model.elements[part.typeId] : undefined; return type?.kind === "part_type" ? forkLoadOf(type.definition)?.massKg : undefined; };
  expect(["crate-1", "crate-2", "crate-3", "crate-4"].map((id) => kg(`showcase-carry-${id}`))).toEqual([900, 400, 400, 3400]);
});

it("writes a load and the forks that lift it from a script", () => {
  const made = parts.part("Crate", { type: "Test", category: "generic" }).box({ length: units.mm(1200), width: units.mm(1000), height: units.mm(900) }).load({ massKg: 400 }).build();
  expect(forkLoadOf(made)).toEqual({ kind: "load", massKg: 400 });
  expect(partTypeIssues(made).filter(({ message }) => /load/i.test(message))).toEqual([]);
});
