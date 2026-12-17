/**
 * @jest-environment node
 *
 * Resizing a leg next to an elbow adds a transition between the elbow and the
 * resized leg. The transition has to start at the elbow's face, not at the
 * corner, and the room check has to count the elbow's take-off as well as the
 * transition, or the resized duct is drawn inside the elbow and a leg that is
 * really too short passes.
 */
import { DEFAULT_SETTINGS, asElementId, commandSchema, executeCommand, fittingBody, len3, portInfo, straightPiece, sub3, withUpgradePolicy, type ModelState, type RunFitting, type RunPoint, type RunSegment } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
const TRUNK = { shape: "round", diameter: 10 * IN } as const;
const SA = { id: "sys-sa", kind: "supply_air", name: "SA-1" } as const;
const EMPTY: ModelState = { modelId: "elbow-face", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(model: ModelState, command: unknown): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.model;
}

const dist = (a: RunPoint, b: RunPoint) => len3(sub3(a, b));

describe("a transition added next to an elbow", () => {
  it.each([
    ["horizontal", { x: 20 * FT, y: 20 * FT }],
    ["vertical", { x: 20 * FT, y: 0, elevationMm: 20 * FT }],
  ] as const)("keeps the %s leg out of the elbow", (_direction, end) => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, end],
    });
    model = apply(model, { type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } });

    const elbow = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow");
    const transition = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition");
    expect(elbow && transition).toBeTruthy();
    if (!elbow || !transition) return;

    // How far the elbow reaches along the resized leg, measured by the kernel itself.
    const elbowPort = elbow.ports.find((p) => p.link?.elementId === transition.id)!;
    const elbowReach = fittingBody(model.elements, elbow).takeoffs[elbowPort.id] ?? 0;
    expect(elbowReach).toBeGreaterThan(300);

    // The transition's body starts at that face, not at the corner.
    const transitionNear = transition.ports.find((p) => p.link?.elementId === elbow.id)!;
    const transitionFar = transition.ports.find((p) => p.id !== transitionNear.id)!;
    const corner = elbow.position;
    const transitionBody = fittingBody(model.elements, transition);
    if (transitionBody.lengthMm === undefined) throw new Error("missing transition length");
    const elbowFace = fittingBody(model.elements, elbow).faces[elbowPort.id]!;
    expect(dist(transitionBody.faces[transitionNear.id]!.center, elbowFace.center)).toBeLessThan(1e-6);
    expect(dist(transitionBody.faces[transitionNear.id]!.center, corner)).toBeCloseTo(elbowReach, 3);

    // The resized leg is cut back by the elbow's reach plus the transition, so none of it is inside the elbow.
    const leg = model.elements["R-s2"] as RunSegment;
    const piece = straightPiece(model.elements, leg);
    const farTakeoff = transitionBody.takeoffs[transitionFar.id] ?? 0;
    // The far side of the transition carries the elbow's reach plus the transition's own length.
    expect(farTakeoff).toBeCloseTo(elbowReach + transitionBody.lengthMm, 3);
    expect(piece.cutStart).toBeCloseTo(farTakeoff, 3);
    expect(dist(piece.start, transitionBody.faces[transitionFar.id]!.center)).toBeLessThan(1e-6);
  });

});

describe("what the offset must not change", () => {
  it("keeps a transition between two pieces of duct where its ports are", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }],
    });
    model = apply(model, {
      type: "route_run", idPrefix: "S", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: 10 * FT, system: SA,
      points: [{ x: 60 * FT, y: 0 }], from: { kind: "run_end", elementId: "R-s1", port: "end" },
    });
    const transition = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition")!;
    const body = fittingBody(model.elements, transition);
    // No fitting behind it, so the body starts on its own port: the near face sits on the node
    // and the far take-off is the transition's own length, with nothing added for a neighbour.
    const near = transition.ports.find((p) => p.id === "a")!;
    const far = transition.ports.find((p) => p.id === "b")!;
    expect(dist(body.faces[near.id]!.center, near.position)).toBeLessThan(1e-6);
    if (body.lengthMm === undefined) throw new Error("missing transition length");
    expect(body.takeoffs[far.id]).toBeCloseTo(body.lengthMm, 6);
  });

  it("lets two transitions grow away from one shared anchor without recursing", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }],
    });
    model = apply(model, {
      type: "route_run", idPrefix: "S", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: 10 * FT, system: SA,
      points: [{ x: 60 * FT, y: 0 }], from: { kind: "run_end", elementId: "R-s1", port: "end" },
    });
    const t = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition")!;
    const [a, b] = t.ports;
    const left = model.elements["R-s1"];
    if (!a?.link || !b?.link || left?.kind !== "run_segment") throw new Error("missing transition links");
    const id = asElementId("reverse");
    const reverse: RunFitting = { ...t, id, ports: [
      { ...a, direction: b.direction, link: { elementId: t.id, port: a.id } },
      { ...b, direction: a.direction, link: a.link },
    ] };
    const forward: RunFitting = { ...t, ports: [{ ...a, link: { elementId: id, port: a.id } }, b] };
    const elements = {
      ...model.elements,
      [id]: reverse,
      [t.id]: forward,
      [left.id]: { ...left, size: b.size, links: { end: { elementId: id, port: b.id } } },
    };
    for (const fitting of [forward, reverse]) {
      const body = fittingBody(elements, fitting);
      expect(body.faces[a.id]?.center).toEqual(a.position);
      expect(body.takeoffs[b.id]).toBe(body.lengthMm);
    }
  });

  it("keeps every linked pair of ports on the same point after the resize", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }],
    });
    model = apply(model, { type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } });
    let checked = 0;
    for (const element of Object.values(model.elements)) {
      if (element.kind !== "run_fitting") continue;
      for (const port of element.ports) {
        if (!port.link) continue;
        const theirPort = portInfo(model.elements, port.link);
        if (!theirPort) throw new Error("missing linked port");
        expect(theirPort.link).toEqual({ elementId: element.id, port: port.id });
        expect(dist(port.position, theirPort.position)).toBeLessThan(1e-6);
        checked += 1;
      }
    }
    // Two elbow-to-transition ports and the two outer connections to straight pieces.
    expect(checked).toBe(4);
  });

  it("refuses a leg too short for the elbow's reach and the transition together", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 16 * IN }],
    });
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({ type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } })));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("min_straight_length");
    expect(result.error.message).toMatch(/doesn't fit|shortest straight piece/);
  });
});
