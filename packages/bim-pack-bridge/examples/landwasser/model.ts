import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, runPackLint, withPackSet, type Pack } from "@permitzip/bim-pack";
import { storedBridgeElement } from "../../src/elements";
import { BRIDGE_COMMAND as B, BRIDGE_PACK, type BridgeAccessoryRecord } from "../../src";
import { alignmentId, Detail, halfLength, levelId, pitch, plan, radius, spring } from "./geometry";
import { addSite } from "./site";
import type { Point, Scenery } from "./scenery";

export class Landwasser {
  constructor(public model: ModelState) {}

  apply(input: Record<string, unknown>) {
    const cmd = commandSchema.parse(input);
    const result = executeCommand(this.model, cmd);
    if (!result.ok) throw new Error(cmd.type + ": " + result.error.message);
    this.model = result.model;
  }

  material(id: string, name: string, color: string, pattern?: string) {
    this.apply({ type: "save_catalog_entry", entry: {
      type: "material", id, name, color, category: pattern === "stone" ? "masonry" : "finish", roughness: 0.85, pattern,
    } });
  }

  finish(id: string, material: string) {
    const element = this.model.elements[id];
    if (!element || !("values" in element)) throw new Error("Missing element " + id);
    this.model = { ...this.model, elements: { ...this.model.elements,
      [id]: Object.assign({}, element, { values: { ...element.values, "material.id": material } }),
    } };
  }

  accessories(records: readonly BridgeAccessoryRecord[]) {
    const elements = { ...this.model.elements };
    for (const record of records) {
      if (elements[record.id]) throw new Error("Duplicate accessory " + record.id);
      // The pack's accessory kind has a stored mesh but no authoring command.
      elements[record.id] = storedBridgeElement(record);
    }
    this.model = { ...this.model, elements };
  }

  visual(id: string, typeName: string, asset: Scenery, size: Point, center: Point) {
    this.apply({ type: "save_part_types", types: [{ typeId: id, definition: {
      familyName: "Landwasser", typeName, category: "generic", typeParams: [], typeValues: {},
      instanceParams: [], connectors: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
      geometry: [{ kind: "box", center, size }],
      symbol: [{ kind: "rect", center: center.slice(0, 2), size: size.slice(0, 2) }],
      visualAsset: { format: "glb", uri: asset.uri(id) },
    } }] });
  }

  place(typeId: string, partId: string, position: Vec2, rotationDeg = 0) {
    this.apply({ type: "place_part", partId, typeId, levelId, position, rotationDeg, mark: partId });
  }
}

function buildBridge(scene: Landwasser) {
  scene.apply({ type: "create_level", levelId, name: "Landwasser · track datum", elevationMm: 0 });
  scene.apply({ type: B.createAlignment, id: alignmentId, levelId, name: "Albula line · R100", railHeadDistanceMm: 1070,
    horizontal: [{ kind: "circular_arc", startPoint: plan(-halfLength), startDirectionRad: -halfLength / radius,
      lengthMm: 2 * halfLength, startRadiusMm: radius, endRadiusMm: radius }],
    vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 2 * halfLength, startHeightMm: 0, startGradient: 0 }],
  });
  scene.material("project.limestone", "Graubünden limestone", "#cfb99a", "stone");
  scene.material("project.trim", "Dressed arch stones", "#eedbb7", "stone");
  scene.material("project.cap", "Deck and coping", "#bfbaae", "concrete");
  scene.material("project.iron", "Painted steel", "#344d55");
  const stone = "Illustrative limestone masonry";
  const section = (s: number, w: number, bottom: number, top: number) => ({
    distanceAlongMm: s + halfLength,
    outer: [{ x: -w, y: bottom }, { x: w, y: bottom }, { x: w, y: top }, { x: -w, y: top }],
  });
  const details: BridgeAccessoryRecord[] = [];
  for (let i = 0; i < 6; i++) {
    // Sample by angle so sections cluster at the steep springing of the semicircle.
    const center = (i - 2.5) * pitch, id = "vault-" + (i + 1);
    const profiles = [section(i === 0 ? -halfLength : center - pitch / 2, 2180, spring, -980)];
    for (let j = 0; j <= 56; j++) {
      const angle = j * Math.PI / 56;
      profiles.push(section(center - 10000 * Math.cos(angle), 2180, spring + 10000 * Math.sin(angle), -980));
    }
    profiles.push(section(i === 5 ? halfLength : center + pitch / 2, 2180, spring, -980));
    scene.apply({ type: B.createDeckSegment, id, levelId, alignmentId, name: "20 m arch " + (i + 1),
      stepMm: 500, concreteGrade: stone, profileStations: profiles });
    scene.finish(id, "project.limestone");
    const ring = new Detail();
    ring.archRing(center);
    details.push(ring.record("ring-" + i, "Arch ring " + (i + 1), "accessory", "project.trim"));
  }
  scene.apply({ type: B.createDeckSegment, id: "cap", levelId, alignmentId, name: "Continuous deck",
    concreteGrade: "Illustrative slab", stepMm: 500,
    profileStations: [-halfLength, halfLength].map(s => section(s, 2500, -980, -480)) });
  scene.finish("cap", "project.cap");

  // Depths below the track datum accommodate the sloping rock and the riverbed.
  [44000, 63000, 67500, 59500, 32500, 21200, 16000].forEach((depth, i) => {
    const end = i === 0 || i === 6, s = end ? (i === 0 ? -69700 : 69700) : (i - 3) * pitch;
    const width = end ? 2700 : 1400, role = end ? "abutment" : "pier", id = role + "-" + i;
    const outline = (w: number, d: number) => [plan(s - w, -d), plan(s + w, -d), plan(s + w, d), plan(s - w, d)];
    scene.apply({ type: B.placeSubstructure, id, name: id, role, levelId, concreteGrade: stone,
      baseOutlineMm: outline(width + depth * 0.029, 2180 + depth * 0.030), topOutlineMm: outline(width, 2180),
      baseZMm: -depth, topZMm: spring });
    scene.finish(id, "project.limestone");
    if (!end) {
      const impost = new Detail();
      impost.box(s - 1540, s + 1540, -2350, 2350, spring - 460, spring);
      impost.box(s - 1660, s + 1660, -2460, 2460, spring - 170, spring + 40);
      details.push(impost.record("impost-" + i, "Springing course " + i, "accessory", "project.trim"));
    }
  });
  for (const y of [-2340, 2340]) {
    const coping = new Detail(), guard = new Detail();
    for (let s = -halfLength; s < halfLength; s += 1000) {
      coping.box(s, s + 1000, y - 135, y + 135, -480, -90);
      coping.box(s, s + 1000, y - 270, y + 270, -780, -585);
      for (const z of [220, 555, 915]) guard.box(s, s + 1000, y - 28, y + 28, z, z + 55);
    }
    for (let s = -halfLength; s <= halfLength; s += 2000) guard.box(s - 36, s + 36, y - 36, y + 36, -90, 957);
    details.push(coping.record("coping" + y, "Walkway edge", "accessory", "project.cap"),
      guard.record("guard" + y, "Maintenance railing", "parapet", "project.iron"));
  }
  scene.accessories(details);
}

function addViews(scene: Landwasser) {
  const xyz = ([x, y, z]: Point) => ({ x: x * 1000, y: y * 1000, z: z * 1000 });
  const atmosphere = { lightingPreset: "noon", useSolarTime: true, dayOfYear: 185, localTimeHours: 14,
    hdriMode: "auto", exposureOffset: -0.18, siteContext: { terrain: false, imagery: true, scatter: true } };
  const views = [
    ["viaduct", "01 · Landwasser", [67, 100, 16], [-16, 9, -18], 50],
    ["deck", "02 · Albula line", [35, 14, 9], [-1, 1.5, 1.1], 46],
    ["vaults", "03 · River gorge", [-13, 34, -53], [-26, 4, -21], 66],
    ["line", "04 · Alignment", [-4, 18, 140], [0, 9, 0], 43],
    ["valley", "05 · Valley", [-89, -80, 19], [-5, 7, -20], 53],
  ] as const;
  const shots = [views[0], ["", "Crossing", [20, 75, 14], [-16, 6, -13], 50] as const,
    views[1], ["", "Across the river", [4, 40, 4], [-28, 7, -9], 52] as const, views[0]]
    .map(([, label, eye, target, fovDeg], i) => ({
      label, eyeMm: xyz(eye), targetMm: xyz(target), fovDeg, timeSec: i * 6, easing: "ease_in_out", atmosphere,
    }));
  for (const [viewId, name, eye, target, fovDeg] of views) {
    scene.apply({ type: "create_view", viewId, name, viewType: "three_d", props: {
      visualStyle: "realistic", projection: "perspective", detailLevel: "fine", atmosphere,
      ...(viewId === "viaduct" ? { flythrough: { fps: 30, shots } } : {}),
    } });
    scene.apply({ type: "set_3d_view_camera", viewId, projection: "perspective", camera: {
      eye: xyz(eye), target: xyz(target), up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 110000,
    } });
    scene.apply({ type: "set_3d_crop_box", viewId, enabled: false, show: false,
      box: { center: xyz([-20, 4, 0]), halfSize: xyz([165, 165, 118]), rotationDeg: 0 } });
  }
}

export interface Extension {
  pack: Pack;
  infrastructure: (scene: Landwasser) => void;
  scenery: (scene: Landwasser) => void;
}

export function buildLandwasser(extension?: Extension) {
  const packs = extension ? [BRIDGE_PACK, extension.pack] : [BRIDGE_PACK];
  const set = PackSet.create([...FIRST_PARTY_ADDONS, ...packs]);
  return withPackSet(set, () => withUpgradePolicy(() => true, () => {
    const scene = new Landwasser({
      modelId: extension ? "landwasser-rail" : "landwasser-bridge", revision: asRevision(0), elements: {}, connections: [],
      settings: { ...DEFAULT_SETTINGS, unitSystem: "metric", packs: set.pins() },
    });
    buildBridge(scene);
    extension?.infrastructure(scene);
    // Keep visual proxies out of the engineering exchange.
    const infrastructure = scene.model;
    const { text: ifc } = exportIfc({
      model: infrastructure, project: { id: infrastructure.modelId, name: "Landwasser · illustrative reconstruction" },
      facility: extension ? { kind: "railway", predefinedType: "USERDEFINED", objectType: "TRACKSTRUCTURE" }
        : { kind: "bridge", predefinedType: "ARCHED" },
      timeStamp: "2026-01-01T00:00:00Z",
    });
    addSite(scene);
    extension?.scenery(scene);
    addViews(scene);
    return { model: scene.model, packs, infrastructure, ifc, findings: runPackLint(scene.model, set) };
  }));
}
