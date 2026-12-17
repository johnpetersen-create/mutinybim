/**
 * @jest-environment node
 *
 * An inline item on a pipe (a valve, a cleanout, a drip leg) is joined to the pipe it sits on (#258, item 5). The
 * kernel stores no ports on it, since the pipe stays one piece through it, and the export skipped a hosted fitting
 * with no ports: the showcase's cleanouts and drip legs were written with no port and no connection at all.
 *
 * Now each item has a port at each face of its laying length along the pipe, facing out along the pipe, and the pipe
 * a port at the same point facing into the item; each pair is joined by an IfcRelConnectsPorts.
 */
import { fittingBody, hostedPoints, type BimElement, type RunFitting } from "@permitzip/bim-kernel";
import type { ReadEntity } from "../src";
import { ref, text } from "./a13a-ifc-support";
import { dist, dot, exportShowcase, SHOWCASE_INLINE_ITEMS, type ShowcaseFile, type V3 } from "./showcase-ports-support";

let x: ShowcaseFile;
let items: RunFitting[];

beforeAll(() => {
  x = exportShowcase();
  items = Object.values(x.model.elements).filter((e: BimElement): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "accessory");
}, 120_000);

describe("inline items on a pipe", () => {
  it("the showcase has the expected inline items this checks, with no ports of their own in the model", () => {
    expect(items.map((item) => [item.id, item.family]).sort()).toEqual([...SHOWCASE_INLINE_ITEMS].sort());
    expect(items.find((f) => f.id === "p109-stack-co")).toMatchObject({
      family: "dwv.cleanout_tee", host: { segmentId: "p109-stack-s1" },
    });
    for (const item of items) expect({ id: item.id, ports: item.ports.length, hosted: item.host !== undefined }).toEqual({ id: item.id, ports: 0, hosted: true });
  });

  it("each has a port at each face of its laying length, on the pipe's axis, facing out along the pipe", () => {
    for (const item of items) {
      const run = item.host ? x.model.elements[item.host.segmentId] : undefined;
      if (run?.kind !== "run_segment" || !item.host) throw new Error(`${item.id}: no run`);
      const level = x.model.elements[run.levelId];
      const z = level?.kind === "level" ? level.elevationMm : 0;
      const half = (fittingBody(x.model.elements, item).lengthMm ?? NaN) / 2;
      expect(half).toBeGreaterThan(0);
      const span = Math.hypot(run.end.x - run.start.x, run.end.y - run.start.y, run.end.z - run.start.z);
      const u: V3 = [(run.end.x - run.start.x) / span, (run.end.y - run.start.y) / span, (run.end.z - run.start.z) / span];
      const centre = hostedPoints(run, item.host.s, item.host.side).onAxis;
      const ports = x.portsOf(item.id);
      expect({ id: item.id, names: ports.map((p) => text(p, 2)), types: ports.map((p) => text(p, 4)) }).toEqual({ id: item.id, names: ["Start", "End"], types: ["Inline", "Inline"] });
      ports.forEach((port, i) => {
        const k = i === 0 ? -1 : 1;
        const frame = x.frameOf(ref(port, 5));
        const want: V3 = [centre.x + k * half * u[0], centre.y + k * half * u[1], centre.z + z + k * half * u[2]];
        expect({ id: item.id, port: i, off: dist(frame.origin, want) < 0.01 }).toEqual({ id: item.id, port: i, off: true });
        expect({ id: item.id, port: i, along: dot(frame.z, u) * k > 0.9999 }).toEqual({ id: item.id, port: i, along: true });
      });
    }
  });

  it("each of its ports is joined to a port of the pipe at the same point, facing into it", () => {
    let pairs = 0;
    for (const item of items) {
      const runProduct = x.productOf(item.host?.segmentId ?? "");
      const runPorts = new Set(x.portsOf(item.host?.segmentId ?? "").map((p) => p.id));
      for (const port of x.portsOf(item.id)) {
        const partners = x.partnersOf(port);
        expect({ id: item.id, partners: partners.length }).toEqual({ id: item.id, partners: 1 });
        const theirs = partners[0] as ReadEntity;
        expect({ id: item.id, onRun: runPorts.has(theirs.id), type: text(theirs, 4) }).toEqual({ id: item.id, onRun: true, type: "Inline" });
        const a = x.frameOf(ref(port, 5));
        const b = x.frameOf(ref(theirs, 5));
        expect(dist(a.origin, b.origin)).toBeLessThan(0.01);
        expect(dot(a.z, b.z)).toBeLessThan(-0.9999);
        pairs++;
      }
      expect(runProduct.type).toBe("IFCPIPESEGMENT");
    }
    expect(pairs).toBe(2 * items.length);
  });
});
