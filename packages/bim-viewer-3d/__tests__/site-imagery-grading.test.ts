/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { querySurfaceElevation } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveStandingOf } from "../src/live-display";
import { elementSolids } from "../src/native-geometry";
import { SiteContextRenderer } from "../src/site-context";
import { TuftField, TuftMaterial, coverWith, topWith } from "../src/tufts";

beforeAll(() => installFirstPartyAddOns());

function site(rotationDeg: number, existing = true) {
  const m = twoLevels("aerial over cut");
  const grade = (role: "existing" | "proposed", lo: number, hi: number, base: number) => m.ok({
    type: "civil.build_grading_surface", id: role, name: role, role, levelId: "L1", featureLineIds: [],
    spotPoints: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(([x = 0, y = 0]) => ({
      xMm: x, yMm: y, elevationMm: base + x / 10,
    })),
  });
  if (existing) grade("existing", -30_000, 30_000, 1000);
  m.ok({ type: "set_site_visual_context", imageryDrape: { uri: "/a.png", rotationDeg,
    boundsMm: { minX: -16_000, minY: -16_000, maxX: 16_000, maxY: 16_000 } } });
  const survey = m.head;
  // A 2 m cut entirely between 4 m grid lines.
  grade("proposed", 1000, 3000, -300);
  return { survey, cut: m.head };
}

function imageAt(renderer: SiteContextRenderer, x: number, y: number): number {
  const photo = renderer.imageryGroup.children[0];
  if (!photo?.visible) throw new Error("Expected a visible photo");
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 4, -y), new THREE.Vector3(0, -1, 0));
  const hits = ray.intersectObject(photo);
  const first = hits[0];
  if (!first) throw new Error("The photo has a hole");
  for (const hit of hits) expect(hit.point.y).toBeCloseTo(first.point.y, 5);
  return first.point.y;
}

it("keeps the uncut photo until the proposal stands in the displayed phase", () => {
  const { cut } = site(27);
  const phase = (phaseId: string) => ({ force: false, standing: liveStandingOf(cut, { phaseId }) });
  const existing = phase("phase-existing");
  const proposed = cut.elements.proposed;
  if (!proposed) throw new Error("Missing proposed pad");
  expect(existing.standing?.of(proposed)).toBe("absent");
  const renderer = new SiteContextRenderer({ textureLoader: (_uri, load) => load(new THREE.Texture()) });
  try {
    renderer.sync(cut, existing);
    expect(imageAt(renderer, 1.7, 2.4)).toBeCloseTo(1.195, 5);
    expect(renderer.sync(cut, phase("phase-existing"))).toBe(false);
    expect(renderer.sync(cut, phase("phase-new"))).toBe(true);
    expect(imageAt(renderer, 1.7, 2.4)).toBeCloseTo(-0.105, 5);
    expect(renderer.sync(cut, existing)).toBe(true);
    expect(imageAt(renderer, 1.7, 2.4)).toBeCloseTo(1.195, 5);
  } finally {
    renderer.dispose();
  }
});

it.each([0, 27, 90, 179.9])("keeps the aerial on both sides of a lower pad with a %d degree image", rotation => {
  const { survey, cut } = site(rotation);
  const renderer = new SiteContextRenderer({ textureLoader: (_uri, onLoad) => onLoad(new THREE.Texture()) });
  function at(x: number, y: number) {
    const photo = renderer.imageryGroup.children[0]!;
    const hits = new THREE.Raycaster(new THREE.Vector3(x, 4, -y), new THREE.Vector3(0, -1, 0)).intersectObject(photo);
    expect(hits.length).toBeGreaterThan(0);
    const angle = rotation * Math.PI / 180;
    for (const hit of hits) {
      expect(hit.uv?.x).toBeCloseTo(0.5 + (Math.cos(angle) * x + Math.sin(angle) * y) / 32, 5);
      expect(hit.uv?.y).toBeCloseTo(0.5 + (Math.cos(angle) * y - Math.sin(angle) * x) / 32, 5);
    }
    return hits.map(hit => hit.point.y);
  }
  renderer.sync(survey);
  expect(at(1.7, 2.4)[0]).toBeCloseTo(1.195, 5);
  expect(renderer.sync(cut)).toBe(true);
  for (const x of [0.999, 1.001, 1.7, 2.999, 3.001]) {
    for (const z of at(x, 2.4)) expect(z).toBeCloseTo((x < 1 || x > 3 ? 1 : -0.3) + x / 10 + 0.025, 5);
  }
  // The survey still exists and the normal engineering query still returns the highest surface.
  expect(querySurfaceElevation(cut.elements, 1700, 2400)?.elevationMm).toBeCloseTo(1170);
  expect(renderer.sync(survey)).toBe(true);
  expect(at(1.7, 2.4)[0]).toBeCloseTo(1.195, 5);
  renderer.dispose();
});

it("grows blades on the remaining surveyed terrain only, including after the pad is added", () => {
  const { survey, cut } = site(0);
  const blades = new THREE.MeshStandardMaterial();
  coverWith(blades, { material: new TuftMaterial({ map: new THREE.Texture(), color: new THREE.Color(1, 1, 1), roughness: 0.8 }), width: 0.1, height: 0.1 });
  const field = new TuftField(() => blades);
  const grass = new THREE.MeshStandardMaterial();
  topWith(grass, "blades");
  function inside(model: typeof survey) {
    const [solid] = elementSolids(model.elements.existing!, undefined, model);
    const shape = new THREE.BufferGeometry();
    shape.setAttribute("position", new THREE.BufferAttribute(solid!.mesh!.positions, 3));
    shape.setIndex(new THREE.BufferAttribute(solid!.mesh!.indices, 1));
    const ground = new THREE.Mesh(shape, grass);
    ground.position.set(...solid!.center);
    field.sync([new THREE.Group().add(ground)]);
    field.look(new THREE.Vector3(2, 2, -2));
    const mesh = field.group.children.find(child => child.name === "tufts:standing") as THREE.InstancedMesh;
    expect(mesh.count).toBeGreaterThan(100);
    const p = new THREE.Matrix4();
    let count = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, p);
      const x = p.elements[12], y = -p.elements[14];
      if (x > 1 && x < 3 && y > 1 && y < 3) count++;
    }
    return count;
  }
  expect(inside(survey)).toBeGreaterThan(0);
  expect(inside(cut)).toBe(0);
  field.dispose();
});

it("captures a small proposed pad even without a background survey", () => {
  const { cut } = site(0, false);
  const renderer = new SiteContextRenderer({ textureLoader: (_uri, load) => load(new THREE.Texture()) });
  try {
    renderer.sync(cut);
    expect(imageAt(renderer, 1.7, 2.4)).toBeCloseTo(-0.105, 5);
  } finally {
    renderer.dispose();
  }
});
