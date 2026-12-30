/**
 * @jest-environment node
 *
 * A run that leans is drawn in plan as the slope it is. Only one that stands upright gets a riser's symbol. A run up
 * to 8.6° off upright used to get it too, and single-line plans then lost part of its line.
 */
import { asElementId, DEFAULT_SETTINGS, type ModelState, type RunDomain, type RunFitting, type RunSegment, type RunSize } from "../src";
import { classifyRiseDrop, drawRunFitting, drawRunSegment } from "../src/drawing/runs";

const RAD = Math.PI / 180;
const SIZES: Readonly<Record<"duct" | "pipe" | "conduit", RunSize>> = {
  duct: { shape: "round", diameter: 250 },
  pipe: { shape: "pipe", nominalMm: 50.8, material: "copper" },
  conduit: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" },
};
const base = { version: 0, authoredRev: {}, systemId: asElementId("s"), levelId: asElementId("L") } as const;

/** A level run into an elbow, then a 2.5 m run `lean` degrees off upright. */
function corner(domain: RunDomain, size: RunSize, lean: number, z = 1000) {
  const up = { x: Math.sin(lean * RAD), y: 0, z: Math.cos(lean * RAD) };
  const at = { x: 0, y: 0, z };
  const elbow: RunFitting = {
    ...base, id: asElementId("elbow"), kind: "run_fitting", domain, fittingType: "elbow", label: "elbow", position: at,
    ports: [
      { id: "a", position: at, direction: { x: -1, y: 0, z: 0 }, size, link: { elementId: asElementId("level"), port: "end" } },
      { id: "b", position: at, direction: up, size, link: { elementId: asElementId("lean"), port: "start" } },
    ],
  };
  const run = (id: string, start: RunSegment["start"], end: RunSegment["end"], links: RunSegment["links"]): RunSegment =>
    ({ ...base, id: asElementId(id), kind: "run_segment", domain, size, start, end, links, flow: 0, branches: [] });
  const leaning = run("lean", at, { x: 2500 * up.x, y: 0, z: at.z + 2500 * up.z }, { start: { elementId: elbow.id, port: "b" } });
  const level = run("level", { x: -2000, y: 0, z: at.z }, at, { end: { elementId: elbow.id, port: "a" } });
  const model: ModelState = { modelId: "lean", revision: 0 as ModelState["revision"], elements: { elbow, lean: leaning, level }, connections: [], settings: DEFAULT_SETTINGS };
  return { model, elbow, leaning };
}

/** What a single-line plan draws for the elbow and the leaning run: circles of a riser's symbol, and how much of the run's own line. */
function drawn({ model, elbow, leaning }: ReturnType<typeof corner>) {
  let circles = 0;
  let along = 0;
  const opts = { detail: "coarse", circle: () => { circles += 1; } } as const;
  drawRunFitting(model, elbow, () => {}, false, 48, opts);
  drawRunSegment(model, leaning, (a, b) => { if (Math.abs(a.y) < 1e-6 && Math.abs(b.y) < 1e-6) along += Math.abs(b.x - a.x); }, null, 48, opts);
  return { circles, along };
}

describe.each(["duct", "pipe", "conduit"] as const)("%s that leans, in plan", (domain) => {
  const size = SIZES[domain];

  it.each([0, 0.3, 0.48])("%d° off upright: a riser's symbol", (lean) => {
    const c = corner(domain, size, lean);
    expect(classifyRiseDrop(c.model, c.elbow)?.kind).toBe("elbow_up");
    expect(drawn(c).circles).toBeGreaterThan(0);
  });

  it.each([0.5, 0.52, 0.7, 2, 5, 8, 15, 45])("%d° off upright: a slope, with no riser's symbol", (lean) => {
    const c = corner(domain, size, lean);
    expect(classifyRiseDrop(c.model, c.elbow)).toBeNull();
    expect(drawn(c).circles).toBe(0);
  });

  it.each([1000, 3000, 10000])("the half degree is a slope at elevation %d, and just under it is a riser", (z) => {
    expect(drawn(corner(domain, size, 0.5, z)).circles).toBe(0);
    expect(drawn(corner(domain, size, 0.498, z)).circles).toBeGreaterThan(0);
  });

  it("8° off upright: its line shows", () => {
    expect(drawn(corner(domain, size, 8)).along).toBeGreaterThan(100);
  });
});
