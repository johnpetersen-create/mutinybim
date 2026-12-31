/**
 * @jest-environment node
 *
 * A part seated on a finish face of a linked wall (`host.kind ===
 * "linked_wall_face"`) meets that wall by design: its recessed box stands in
 * the wall, and a link holds no opening of ours to cut for it. Fails before
 * the fix: every such part was a hard clash with its own host, so each apply
 * answered "verified with new findings".
 *
 * Still tested, and still a clash: a body that comes out of the wall (its far
 * face, an end, its top or base), any other linked element, the same
 * GlobalId in another linked model, and a part that names the wall as its
 * host but does not sit on its face.
 */
import { builtinPartType, withUpgradePolicy, type PartHost, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { Finding, LinkedElement, LinkedModelIndex } from "../src";
import { config, engineFor, Model } from "./fixtures";

const DUPLEX = builtinPartType("builtin:duplex-receptacle@1");

/** A partition along x, 150 mm thick, its south finish face on y = 3000. */
const DIVIDER: LinkedElement = { globalId: "divider", name: "Studio divider", ifcClass: "IFCWALL", kind: "wall", storey: "LEVEL 01", box: [0, 3000, 0, 6000, 3150, 3000] };
/** A return wall meeting the divider's south face at x = 2000. */
const RETURN_WALL: LinkedElement = { globalId: "return", name: "Return wall", ifcClass: "IFCWALL", kind: "wall", storey: "LEVEL 01", box: [1950, 2000, 0, 2050, 3100, 3000] };

function link(over: Partial<LinkedModelIndex> = {}): LinkedModelIndex {
  return { modelId: "arch-v2", linkId: "link-arch", label: "Architecture", discipline: "architecture", storeys: [{ name: "LEVEL 01", elevationMm: 0 }], elements: [DIVIDER, RETURN_WALL], ...over };
}

/** The divider's south face at a station, as `ctx.model.snapToLinkedWall` writes it. */
function southFace(stationMm: number, linkedModelId = "link-arch"): Extract<PartHost, { kind: "linked_wall_face" }> {
  return { kind: "linked_wall_face", linkedModelId, globalId: "divider", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 }, stationMm, side: -1 };
}

function clashes(m: Model, linked: LinkedModelIndex[], include_linked = true): Finding[] {
  return engineFor(m.head, linked).check({ config: config({ ruleset: "issue", include_linked }) }).filter((f) => f.rule.startsWith("clash-"));
}

function ids(findings: readonly Finding[]): string[] {
  return findings.flatMap((f) => (f.linked ?? []).map((l) => `${f.rule}:${l.modelId}:${l.globalId}`)).sort();
}

function mounted(host: PartHost | undefined, position = { x: 4000, y: 3000 }): Model {
  if (!DUPLEX) throw new Error("starter library is missing the duplex receptacle");
  const duplex = DUPLEX;
  const m = new Model();
  // Facing south (local +Y into the room), as the linked face frame turns it. Every peer mounts parts on linked wall faces.
  withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "r-1", typeId: duplex.id, partType: duplex.definition, levelId: "lvl-1", position, rotationDeg: 180, offsetMm: 450, mark: "R-1", ...(host ? { host } : {}) }));
  return m;
}

describe("a part on a linked wall face and its host wall", () => {
  it("without a host, the recessed box is a hard clash with the linked wall", () => {
    expect(ids(clashes(mounted(undefined), [link()]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("seated on the wall's face, it is no clash with that wall", () => {
    const m = mounted(southFace(4000));
    expect(m.head.elements["r-1"]).toMatchObject({ position: { x: 4000, y: 3000 }, rotationDeg: 180 });
    expect(clashes(m, [link()])).toEqual([]);
  });

  it("checks the declared local front against the finish face without changing its normal", () => {
    const m = mounted({ ...southFace(4000), frontAxis: "+x" });
    expect(m.head.elements["r-1"]).toMatchObject({ position: { x: 4000, y: 3000 }, rotationDeg: 270 });
    expect(clashes(m, [link()])).toEqual([]);
  });

  it("reads the host by the link's stable id or, without one, by the model id", () => {
    expect(clashes(mounted(southFace(4000, "arch-v2")), [link()])).toEqual([]);
    expect(clashes(mounted(southFace(4000, "arch-v2")), [link({ linkId: undefined })])).toEqual([]);
    // The link was replaced by another: the host names a model that is not this one.
    expect(ids(clashes(mounted(southFace(4000, "link-arch")), [link({ linkId: "link-other" })]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("still clashes with another linked wall it passes through", () => {
    expect(ids(clashes(mounted(southFace(2000)), [link()]))).toEqual(["clash-hard:arch-v2:return"]);
  });

  it("still clashes with the same GlobalId in another linked model", () => {
    const copy = link({ modelId: "struct-v1", linkId: "link-struct", label: "Structure", elements: [DIVIDER] });
    expect(ids(clashes(mounted(southFace(4000)), [link({ elements: [DIVIDER] }), copy]))).toEqual(["clash-hard:struct-v1:divider"]);
  });

  it("still clashes with its host when it does not sit on the face", () => {
    // Named as hosted there, but left 75 mm inside the wall.
    const m = mounted(undefined, { x: 4000, y: 3075 });
    withUpgradePolicy(() => true, () => m.ok({ type: "set_part_host", ids: ["r-1"], host: southFace(4000), seat: false }));
    expect(m.head.elements["r-1"]).toMatchObject({ position: { x: 4000, y: 3075 }, host: { kind: "linked_wall_face" } });
    expect(ids(clashes(m, [link()]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("checks nothing linked when linked models are left out", () => {
    expect(clashes(mounted(undefined), [link()], false)).toEqual([]);
  });

  describe("only while its body stays in the wall", () => {
    /** A flush box this deep into the wall and this high above its insertion, with a 4 mm plate on the face. */
    function box(depth: number, over: { host?: PartHost; position?: { x: number; y: number }; offsetMm?: number; rotationDeg?: number; width?: number } = {}): Model {
      const type: PartTypeDefinition = {
        familyName: "Outlet", typeName: `Box ${depth}`, category: "electrical_device", hosting: "wall_face",
        typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
        geometry: [
          { kind: "box", center: [0, -depth / 2, 0], size: [over.width ?? 60, depth, 100] },
          { kind: "box", center: [0, 2, 0], size: [(over.width ?? 60) + 26, 4, 125] },
        ],
        symbol: [{ kind: "rect", center: [0, 0], size: [60, 70] }], source: { kind: "script" },
      };
      const host = over.host ?? southFace(4000);
      const m = new Model();
      withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "b-1", typeId: "box", partType: type, levelId: "lvl-1", position: over.position ?? { x: 4000, y: 3000 }, rotationDeg: 180, offsetMm: over.offsetMm ?? 450, mark: "B-1", host }));
      if (over.rotationDeg !== undefined) {
        const part = m.head.elements["b-1"];
        if (part?.kind !== "part") throw new Error("lost the box");
        m.head = { ...m.head, elements: { ...m.head.elements, "b-1": { ...part, rotationDeg: over.rotationDeg } } };
      }
      return m;
    }
    const only = [link({ elements: [DIVIDER] })];
    const HIT = ["clash-hard:arch-v2:divider"];

    it.each([
      ["column", "IFCCOLUMN"],
      ["beam", "IFCBEAM"],
      ["mep", "IFCDUCTSEGMENT"],
    ] as const)("reports a clash when the link changes the wall kind to %s but keeps its GlobalId and bounds", (kind, ifcClass) => {
      const part = box(70);
      expect(ids(clashes(part, only))).toEqual([]);
      const updated = link({ elements: [{ ...DIVIDER, kind, ifcClass }] });
      expect(ids(clashes(part, [updated]))).toEqual(HIT);
    });

    it.each([[70, []], [140, []], [150, HIT], [151, HIT], [400, HIT]])("a box %d mm deep in a 150 mm wall", (depth, expected) => {
      expect(ids(clashes(box(depth), only))).toEqual(expected);
    });

    it("says that it comes out of the wall it is mounted on", () => {
      const [found] = clashes(box(400), only);
      expect(found?.message).toMatch(/^B-1 passes .* into Studio divider \(linked\), the wall it is mounted on, and comes out of it$/);
      expect(found?.fix?.hint).toContain("opening for it in the linked model");
    });

    it("clashes past the wall's end, top or base", () => {
      expect(ids(clashes(box(70, { host: southFace(5960), position: { x: 5960, y: 3000 } }), only))).toEqual([]);
      expect(ids(clashes(box(70, { host: southFace(5980), position: { x: 5980, y: 3000 } }), only))).toEqual(HIT);
      expect(ids(clashes(box(70, { offsetMm: 2940 }), only))).toEqual([]);
      expect(ids(clashes(box(70, { offsetMm: 2980 }), only))).toEqual(HIT);
      expect(ids(clashes(box(70, { offsetMm: 20 }), only))).toEqual(HIT);
    });

    it("reads the wall where the link has it now, not where it was when the part was mounted", () => {
      const moved = (dy: number, thickness = 150) => [link({ elements: [{ ...DIVIDER, box: [0, 3000 + dy, 0, 6000, 3000 + dy + thickness, 3000] }] })];
      expect(ids(clashes(box(70), moved(5)))).toEqual([]);
      const [buried] = clashes(box(70), moved(-60));
      expect(ids(buried ? [buried] : [])).toEqual(HIT);
      expect(buried?.fix?.hint).toContain("equipment.hostOnLinkedWall");
      // The same face on a wall that is thinner now.
      expect(ids(clashes(box(70), moved(0, 60)))).toEqual(HIT);
    });

    it("clashes when it is sunk past the face or turned round into the wall", () => {
      expect(ids(clashes(box(70, { host: { ...southFace(4000), faceOffsetMm: -40 } }), only))).toEqual(HIT);
      expect(ids(clashes(box(70, { rotationDeg: 90 }), only))).toEqual(HIT);
    });

    it("reads a wall at an angle from its outline, or from bounds the mounted face still explains", () => {
      // 6 m long and 150 mm thick, turned 30 degrees about its start.
      const u = { x: Math.cos(Math.PI / 6), y: 0.5 }, n = { x: -u.y, y: u.x };
      const at = (along: number, across: number) => ({ x: 1000 + u.x * along + n.x * across, y: 1000 + u.y * along + n.y * across });
      const plan = [at(0, -75), at(6000, -75), at(6000, 75), at(0, 75)];
      const xs = plan.map((p) => p.x), ys = plan.map((p) => p.y);
      const bounds = [Math.min(...xs), Math.min(...ys), 0, Math.max(...xs), Math.max(...ys), 3000] as const;
      const host: PartHost = { kind: "linked_wall_face", linkedModelId: "link-arch", globalId: "divider", start: at(0, -75), end: at(6000, -75), wallAxis: { start: at(0, 0), end: at(6000, 0) }, stationMm: 3000, side: -1 };
      const outlined = [link({ elements: [{ ...DIVIDER, box: bounds, hull: plan.flatMap((p) => [p.x, p.y]) }] })];
      const boundsOnly = [link({ elements: [{ ...DIVIDER, box: bounds }] })];
      const shifted = [link({ elements: [{ ...DIVIDER, box: [bounds[0], bounds[1] + 300, 0, bounds[3], bounds[4] + 300, 3000] }] })];
      const over = { host, position: at(3000, -75) };
      for (const links of [outlined, boundsOnly]) {
        expect(ids(clashes(box(70, over), links))).toEqual([]);
        expect(ids(clashes(box(400, over), links))).toEqual(HIT);
      }
      expect(ids(clashes(box(70, over), shifted))).toEqual(HIT);
    });

    it("still clashes with one of our own walls it stands into", () => {
      const m = box(70);
      withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "ours", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 120, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 3075 }, end: { x: 6000, y: 3075 } } }));
      expect(clashes(m, only).filter((f) => f.rule === "clash-hard").map((f) => [...f.elementIds].sort())).toEqual([["b-1", "ours"]]);
    });
  });
});
