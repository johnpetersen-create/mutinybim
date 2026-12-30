/** @jest-environment node */
/**
 * What someone with a guest link gets of a model (kernel `play/`): the same
 * building to look at and use, and nothing else that was written in it.
 */
import { z } from "zod";
import { asElementId, AvatarGait, avatarOf, type BimElement, canonicalJson, displayContextOf, driveOf, elementsOfKind, elementValues, forkLoadOf, GLOBAL_LEVEL, GuestViewUnavailable, type ModelState, PART_VISUAL_PARAM, partDrawnSkins, type PartMaterial, partOwnMaterial, partPoser, type PartTypeDefinition, playCopy, simulateWalkGame, storedPartTypeDefinitionSchema, updatePlayCopy, usablesOf, view3dShows, viewElementDisplay, type WalkGame, walkGameSchema } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { liveDisplayOf, liveView, modelSolids, type Solid } from "@permitzip/bim-viewer-3d";

installFirstPartyAddOns();

const hasSkin = ({ model: drawn }: PartTypeDefinition) => drawn?.features.some((f) => f.kind === "skin") ?? false;

let model: ModelState;
let copy: ReturnType<typeof playCopy>;
const picture = { kind: "picture", picture: { fileId: "file-of-the-project", contentHash: `sha384:${"a".repeat(96)}` }, x: 0, y: 0, width: 64, height: 64 };
const words = { kind: "text", text: "Jump here", x: 32, y: 32, height: 12, fill: "#ffffff" };
const dot = { kind: "ellipse", x: 8, y: 8, rx: 2, ry: 2, fill: "#112233" };
const ring = { kind: "ring", x: 32, y: 32, count: 12 };
/** Drawn and written, with a picture file laid straight on it and one inside a ring. */
const PAINTED = { fit: "once", faces: ["top"], paint: { color: { width: 64, height: 64, marks: [picture, words, { ...ring, marks: [picture, dot] }] }, glow: { width: 64, height: 64, marks: [picture] } } };
const PAINT_FOR_GUESTS = { fit: "once", faces: ["top"], paint: { color: { width: 64, height: 64, marks: [words, { ...ring, marks: [dot] }] } } };
/** A walk like the ones people save, and one that shows every group and phase. */
const RECEPTION = "view-3d-walkthrough-reception" as BimElement["id"];
const EVERYTHING = "view-everything" as BimElement["id"];
/** The Showcase, and what a project can hold that it doesn't. */
function withMore(from: ModelState): ModelState {
  const [wall] = elementsOfKind(from.elements, "wall");
  const [group] = elementsOfKind(from.elements, "organization").filter((el) => el.entry.type === "group");
  const [site] = elementsOfKind(from.elements, "site");
  const [material] = elementsOfKind(from.elements, "service_catalog").filter((el) => (el.entry as { type?: string }).type === "material");
  const [seat] = elementsOfKind(from.elements, "part");
  const type = seat && from.elements[seat.typeId];
  if (!wall || !group || !site || !material || type?.kind !== "part_type") throw new Error("the Showcase lost a wall, a group, its site, its materials or its parts");
  const animal = elementsOfKind(from.elements, "part_type").find((el) => hasSkin(el.definition) && avatarOf(el.definition));
  const worn = animal && avatarOf(animal.definition);
  if (!animal || !worn?.motions || !worn.look) throw new Error("the Showcase lost the avatar whose skin bends");
  const square = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }];
  const view = from.elements[RECEPTION];
  if (view?.kind !== "view") throw new Error("the Showcase lost its walk");
  const more = [
    { ...view, id: EVERYTHING, name: "Everything", props: { cropView: false, phaseId: "phase-2-data-center", phaseFilterId: "pf-all", groupDisplay: Object.fromEntries(elementsOfKind(from.elements, "organization").filter((el) => el.entry.type === "group").map((el) => [el.id, "show"])) } },
    // It says which level it is on by a name no level has.
    { ...wall, id: "lost-wall", levelId: undefined, placement: undefined, partition: { ...wall.partition, level: "Behind the bar", discipline: "firm:behind_the_bar" } },
    { ...group, id: "typical-group", entry: { ...group.entry, typical: { label: "Unit", mark: "001", basePoint: { x: 0, y: 0 }, copies: [{ id: "c2", mark: "002", offset: { x: 9000, y: 0 }, rotationDeg: 0 }] } } },
    { ...site, visualContext: {
      surroundingMassing: [{ id: "m1", label: "The neighbour", outline: square, heightMm: 9000 }],
      scatterGroups: [{ id: "s1", assetId: "tree", label: "Oaks we may cut", instances: [{ x: 1, y: 2 }] }],
      imageryDrape: { uri: "https://tiles.example/photo" }, decals: [{ id: "d1", label: "Sign", imageUri: "/api/files/9" }],
    } },
    // Give the test finishes their own names. The first material in Showcase can itself be glass.
    { ...material, id: "private-glazing", entry: { ...material.entry, id: "project.glazing", name: "Behind the bar glass", category: "glazing", textures: undefined } },
    { ...material, id: "pictured", entry: { ...material.entry, id: "project.pictured", name: "Behind the bar", category: "Vinyl", textures: { albedo: "https://pictures.example/a.png", normal: "/api/files/7", roughness: "preset:brushed" } } },
    { ...material, id: "painted", entry: { ...material.entry, id: "project.painted", emissive: "#ffa144", emissiveIntensity: 2, name: "Behind the bar", category: "Vinyl", textures: PAINTED } },
    { ...type, id: "painted-type", definition: { ...type.definition, materials: [{ id: "part.seat", name: "Behind the bar", category: "Vinyl", color: "#223344", emissive: "#ffaa00", emissiveIntensity: 0, textures: PAINTED }] } },
    { ...seat, id: "painted-part", typeId: "painted-type" },
    // One whose poses and small movements say what they are called.
    { ...animal, id: "named-animal", definition: { ...animal.definition, behaviors: [{
      ...worn, kind: "avatar",
      motions: worn.motions.map((motion) => ({ ...motion, poses: motion.poses.map((pose) => ({ ...pose, name: "Limp from the accident" })) })),
      layers: [{ name: "Shiver", seconds: 1, poses: [{ name: "Cold", values: { [worn.look]: 0 } }, { values: { [worn.look]: 4 } }] }],
    }] } },
    // Nobody placed one, so a guest gets none of it and the host isn't told of its picture.
    { ...type, id: "unplaced-type", definition: { ...type.definition, materials: [{ id: "part.seat", name: "Spare", color: "#223344", textures: PAINTED }] } },
  ];
  return { ...from, elements: { ...Object.fromEntries(elementValues(from.elements).map((el) => [el.id, el])), ...Object.fromEntries(more.map((el) => [el.id, el])) } as unknown as ModelState["elements"] };
}

beforeAll(() => {
  model = withMore(createShowcaseDemoModel());
  copy = playCopy(model, EVERYTHING);
}, 180_000);

/** The solids by what they belong to, without the names nobody sees. */
function drawn(solids: readonly Solid[]): Map<string, string> {
  const byId = new Map<string, string[]>();
  // A part's own finish is numbered by all it says, its name too, so a guest's has another number. All it looks like is compared.
  const unnumbered = (id: string | undefined) => id?.replace(/^(part\.\w+)@\w+$/, "$1");
  for (const { elementId, version: _, mesh, visualAsset, materialId, finish, ...rest } of solids) {
    const list = byId.get(elementId) ?? [];
    list.push(canonicalJson([rest, unnumbered(materialId) ?? null, finish ? { ...finish, id: unnumbered(finish.id), name: "" } : null, visualAsset?.uri ?? null, mesh ? [[...mesh.positions], [...mesh.indices]] : null]));
    byId.set(elementId, list);
  }
  return new Map([...byId].map(([id, list]) => [id, list.join("\n")]));
}

function differences(full: ReadonlyMap<string, string>, own: ReadonlyMap<string, string>, of: ModelState): string[] {
  return [...new Set([...full.keys(), ...own.keys()])].filter((id) => full.get(id) !== own.get(id)).map((id) => `${of.elements[id]?.kind} ${id}: ${full.get(id)?.slice(0, 160)} | ${own.get(id)?.slice(0, 160)}`);
}

/** What even that view doesn't draw. */
const unseen = (of: ModelState) => {
  const view = of.elements[EVERYTHING];
  if (view?.kind !== "view") throw new Error("no view of everything");
  const look = viewElementDisplay(of, displayContextOf(view), view);
  return elementValues(of.elements).filter((el) => !look(el).visible).map((el) => el.id);
};

test("a guest gets the same bodies without generated meshes or files they can't fetch", () => {
  // Compare the owner's plain body for generated looks. The guest must have
  // that exact body with neither the extra mesh nor its placement anchor.
  const full = drawn(modelSolids(model).map((solid) => {
    const part = model.elements[solid.elementId];
    const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    if (type?.kind !== "part_type" || type.definition.visualAsset || !type.definition.typeValues[PART_VISUAL_PARAM.name]) return solid;
    const { visualAsset: _asset, visualAnchor: _anchor, ...plain } = solid;
    return plain;
  }));
  const own = drawn(modelSolids(copy.model));
  const fromFile = new Set(elementValues(model.elements).filter((el) => {
    const type = el.kind === "part" ? model.elements[el.typeId] : undefined;
    return type?.kind === "part_type" && ((type.definition.visualAsset && !type.definition.visualAsset.uri.startsWith("data:")) || type.definition.model?.features.some((f) => f.kind === "imported"));
  }).map((el) => el.id));
  for (const id of [...fromFile, ...unseen(model)]) for (const map of [full, own]) map.delete(id);
  // It ends at a demolished wall this view doesn't draw, so a guest hasn't got that wall and their stub ends 75 mm on.
  for (const map of [full, own]) expect(map.delete("a1103-stub")).toBe(true);
  expect(differences(full, own, model)).toEqual([]);
  expect(full.size).toBeGreaterThan(500);
});

test("a guest sees the folded duct without arbitrary display metadata", () => {
  const duct = model.elements["m216-duct-2-s1"];
  if (duct?.kind !== "run_segment") throw new Error("Missing M-216 oval segment");
  const copied = (pitch: string | number) => {
    const changed = { ...duct, values: { ...duct.values, "kernel.spiral_pitch_mm": pitch, "kernel.spiral_note": "private remark" } };
    const guest = playCopy({ ...model, elements: { [duct.id]: changed } }).model.elements[duct.id];
    if (guest?.kind !== "run_segment") throw new Error("Missing guest segment");
    return guest.values;
  };
  expect(copied(112)?.["kernel.spiral_pitch_mm"]).toBe(112);
  expect(copied(112)?.["kernel.spiral_note"]).toBeUndefined();
  expect(copied("private remark")?.["kernel.spiral_pitch_mm"]).toBeUndefined();
  expect(copied(-1)?.["kernel.spiral_rise_mm"]).toBeUndefined();
});

test("a guest sees a recessed door at its measured offset without exposing arbitrary values", () => {
  const door = model.elements["a208-door-3"];
  if (door?.kind !== "opening") throw new Error("Missing recessed door on A-208");
  const key = "opening.fill_offset_mm";
  const copied = (value: string | number) => {
    const changed = { ...door, values: { ...door.values, [key]: value } };
    // A-208 is outside the saved guest views. Show the actual door and its host
    // in a standalone model so the test exercises the guest value filter.
    const wall = model.elements["a208-wall-3"];
    if (wall?.kind !== "wall") throw new Error("Missing A-208 host wall");
    const guest = playCopy({ ...model, elements: { [wall.id]: wall, [door.id]: changed } }).model.elements[door.id];
    if (guest?.kind !== "opening") throw new Error("Missing guest door");
    return guest.values?.[key];
  };
  expect(copied(-25.4)).toBe(-25.4);
  expect(copied(0)).toBe(0);
  expect(copied("private remark")).toBeUndefined();
});

test("a guest gets framing geometry only for the set, wall and openings it belongs to", () => {
  const frame = model.elements["s607-f-north"];
  const wall = model.elements["s607-w-north"];
  const window = model.elements["s607-w1"];
  const door = model.elements["s607-d1"];
  if (frame?.kind !== "component" || wall?.kind !== "wall" || window?.kind !== "opening" || door?.kind !== "opening") throw new Error("missing S-607 framing");
  const secret = "Private project note";
  const overrides = JSON.stringify({
    [window.id]: { header_size: "2-2x12", jacks_per_side: 2 },
    [door.id]: { header_size: "2-2x8" }, [secret]: { skip: true },
  });
  const values = { ...frame.values, "struct.framing_openings": overrides, "struct.framing_header_size": secret, "struct.framing_future": secret };
  const example = (extra: object, classId = frame.classId) => {
    const set = { ...frame, classId, values: { ...values, ...extra } };
    return { ...model, elements: { [frame.id]: set, [wall.id]: wall, [window.id]: window, [door.id]: door } } as ModelState;
  };
  const sent = (own: ModelState) => {
    const el = own.elements[frame.id];
    if (el?.kind !== "component") throw new Error("missing framing set");
    expect(JSON.stringify(el)).not.toContain(secret);
    return el.values;
  };
  const from = example({});
  const guest = playCopy(from);
  expect(sent(guest.model)?.["struct.framing_openings"]).toBe(JSON.stringify({ [window.id]: { header_size: "2-2x12", jacks_per_side: 2 } }));
  expect(sent(playCopy(example({}, "arch.component")).model)).toEqual({});
  expect(sent(playCopy(example({ "struct.framing_wall_id": secret })).model)).toEqual({});
  expect(sent(playCopy(example({ "struct.framing_wall_id": door.id })).model)).toEqual({});
  expect(sent(playCopy(example({ "struct.framing_openings": JSON.stringify({ [window.id]: { header_size: secret } }) })).model)?.["struct.framing_openings"]).toBeDefined();
  const saved = sent(playCopy(example({ "struct.framing_saved": secret })).model);
  expect(saved?.["struct.framing_saved"]).toBe("saved");
  expect(saved?.["struct.framing_openings"]).toBeUndefined();
  // An opening moved to another wall no longer belongs in the projection.
  const moved = { ...from, elements: { ...from.elements, [window.id]: { ...window, hostId: door.hostId } } };
  const update = updatePlayCopy(guest, moved, [window.id]);
  expect(update).not.toBeNull();
  expect(sent(guest.model)?.["struct.framing_openings"]).toBeUndefined();
});

test("a finish that looks different is seen to be different, and never shares its number", () => {
  const trampoline = model.elements["showcase-painted-1"];
  const type = trampoline?.kind === "part" ? model.elements[trampoline.typeId] : undefined;
  if (!trampoline || type?.kind !== "part_type" || !type.definition.materials) throw new Error("the Showcase lost its painted trampoline");
  const { definition } = type;
  const guests = (change: (finish: PartMaterial) => PartMaterial) => {
    const other = { ...type, definition: { ...definition, materials: definition.materials?.map((m) => (m.id === "part.plate" ? change(m) : m)) } };
    const own = playCopy({ ...model, elements: { [type.id]: other, [trampoline.id]: trampoline } } as ModelState).model;
    const kept = own.elements[type.id];
    return { drawn: drawn(modelSolids(own)), number: kept?.kind === "part_type" ? partOwnMaterial(kept.definition, "part.plate")?.id : undefined };
  };
  const asMade = guests((m) => m);
  expect(asMade.number).toMatch(/^part\.plate@\w{32}$/);
  // Two that differ in name alone are one to a guest.
  expect(guests((m) => ({ ...m, name: "Behind the bar" }))).toEqual(asMade);
  const looks: readonly Partial<PartMaterial>[] = [
    { emissive: "#ffb46b" }, { emissive: "#ffb46b", emissiveIntensity: 2.4 },
    { color: "#123456" }, { roughness: 0.123 }, { metalness: 0.123 }, { opacity: 0.123 }, { clearcoat: 0.123 }, { clearcoatRoughness: 0.123 }, { ior: 1.123 }, { transmission: 0.123 }, { reflectance: 0.123 },
    { pattern: "metal" }, { textures: { tileWidthMm: 123 } }, { textures: PAINT_FOR_GUESTS as PartMaterial["textures"] },
    { textures: { ...(PAINT_FOR_GUESTS as PartMaterial["textures"]), faces: ["left"] } }, { textures: { paint: PAINT_FOR_GUESTS.paint } as PartMaterial["textures"] },
  ];
  const others = looks.map((look) => guests((m) => ({ ...m, ...look })));
  for (const other of others) expect(differences(asMade.drawn, other.drawn, model)).toHaveLength(1);
  expect(new Set([asMade, ...others].map((one) => one.number)).size).toBe(looks.length + 1);
});

test("graded ground reaches a guest with every face on its own points, or not at all", () => {
  const ground = elementValues(model.elements).find((el) => (el.kind as string) === "civil.grading_surface");
  if (!ground) throw new Error("the Showcase lost its graded ground");
  const { points, faces } = ground as unknown as { points: { easting: number; northing: number; elevation: number }[]; faces: { a: number; b: number; c: number }[] };
  const guests = (own: object) => playCopy({ ...model, elements: { [ground.id]: { ...ground, ...own } } } as unknown as ModelState).model.elements[ground.id];
  const got = guests({}) as unknown as { points: object[]; faces: unknown };
  expect(got.faces).toEqual(Reflect.get(ground, "faces"));
  expect(got.points).toEqual(points.map(({ easting, northing, elevation }, i) => ({ id: String(i + 1), easting, northing, elevation })));
  // A readable triangle may carry other fields a surveyor added. Only its indices belong in the walk.
  const annotated = guests({ faces: faces.map((face) => ({ ...face, note: "Surveyor only" })) });
  expect(annotated).toEqual(got);
  expect(guests({ faces: faces.map((face, i) => i === 0 ? { ...face, a: points.length } : face) })).toBeUndefined();
  expect(guests({ role: "Surveyor only" })).toBeUndefined();
  expect(guests({ linearUnit: "Surveyor only" })).toBeUndefined();
  // Left out, one bad point would move every point after it to another face's corner.
  expect(guests({ points: points.map((point, i) => (i === 1 ? { ...point, elevation: null } : point)) })).toBeUndefined();
});

test("a part whose drawing can't be read is counted, never lost in silence", () => {
  const truck = elementsOfKind(model.elements, "part").find((el) => el.id === "showcase-drive-truck");
  const type = truck && model.elements[truck.typeId];
  if (!truck || type?.kind !== "part_type" || !type.definition.model) throw new Error("the Showcase lost its forklift");
  const odd = { ...type, definition: { ...type.definition, model: { ...type.definition.model, schema: 99 } } } as unknown as BimElement;
  const left = playCopy({ ...model, elements: { [type.id]: odd, [truck.id]: truck } } as ModelState).leftOut;
  expect(left.kinds).toEqual({ part: 1 });
  expect(playCopy({ ...model, elements: { [type.id]: type, [truck.id]: truck } } as ModelState).leftOut.kinds).toEqual({});
});

test("the view a guest starts in shows the same levels", () => {
  const walk = playCopy(model, RECEPTION);
  const view = model.elements[RECEPTION];
  const own = walk.model.elements[RECEPTION];
  if (view?.kind !== "view" || own?.kind !== "view") throw new Error("no starting view");
  const shown = (of: ModelState, v: typeof view) => new Set(modelSolids(of, undefined, liveView(of, v).levels ?? undefined).map((s) => s.elementId));
  const everyone = shown(model, view);
  const guests = shown(walk.model, own);
  expect([...guests].filter((id) => !everyone.has(id))).toEqual([]);
  // What they don't get, a print of the same view doesn't show either.
  const printed = view3dShows(model, view);
  expect([...everyone].filter((id) => { const el = model.elements[id]; return !guests.has(id) && el && printed(el); })).toEqual([]);
  expect(guests.size).toBeGreaterThan(100);
  expect(Object.keys(walk.model.elements).length).toBeLessThan(Object.keys(copy.model.elements).length);
  expect(own.name).toBe("Walk");
  // Nothing asked for and nothing saved for them: what everyone sees who opens the 3D model.
  expect(playCopy({ ...model, elements: { [view.id]: view } } as ModelState).startViewId).toBeNull();
  expect(playCopy({ ...model, elements: { [view.id]: view, "guest-start": { ...view, id: "guest-start" } } } as ModelState).startViewId).toBe("guest-start");
});

test("everything people can use works the same", () => {
  const uses = (of: ModelState) => new Map(elementValues(of.elements).flatMap((el) => {
    const found = usablesOf(of.elements, el.id);
    return found.length > 0 ? [[el.id, canonicalJson(found)] as const] : [];
  }));
  const full = uses(model);
  // A part that isn't placed yet isn't there to be used.
  for (const id of full.keys()) if ((model.elements[id] as { planned?: boolean }).planned) full.delete(id);
  const own = uses(copy.model);
  // Not drawn for the host either. A guest may have one all the same, when the wall it is in is drawn and needs the hole.
  for (const id of unseen(model)) for (const map of [full, own]) map.delete(id);
  expect(differences(full, own, model)).toEqual([]);
  expect(full.size).toBeGreaterThan(20);
});

test("every character someone can be is in it", () => {
  const people = (of: ModelState) => elementValues(of.elements).filter((el) => el.kind === "part_type" && avatarOf(el.definition)).map((el) => el.id);
  expect(people(copy.model)).toEqual(people(model));
});

test("skins are drawn, follow and move for a guest as they do for members", () => {
  const skinned = elementsOfKind(model.elements, "part_type").filter((el) => hasSkin(el.definition));
  expect(skinned.length).toBeGreaterThan(2);
  for (const { id, definition } of skinned) {
    const own = copy.model.elements[id];
    if (own?.kind !== "part_type") throw new Error(`a guest has no ${id}`);
    const surfaces = (of: typeof definition) => partDrawnSkins(of, {}, "coarse").map(({ id: skin, bodies, boxes, surface }) => ({ skin, bodies, boxes, ...surface, parts: surface.parts.map(({ indices }) => indices) }));
    expect(surfaces(definition).length).toBeGreaterThan(0);
    expect(surfaces(own.definition)).toEqual(surfaces(definition));
    const strides = (of: typeof definition) => {
      const worn = avatarOf(of);
      const gait = worn && new AvatarGait(of, worn);
      const pose = partPoser(of);
      return gait && pose && Array.from({ length: 12 }, () => pose(gait.step({ seconds: 0.1, movedMm: 90, crouched: false, airborne: false, reach: 0, lookDeg: 5 }))?.map((body) => ({ ...body, name: body.id })));
    };
    expect(strides(own.definition)).toEqual(strides(definition));
  }
});

/**
 * Every place in a record whose text a guest gets, reviewed one by one. Anything else is planted with a marker
 * below, so a field added to any kind, or to the copy, fails here until somebody decides about it.
 */
const SHARED: readonly RegExp[] = [
  // What joins records to each other. Ids are as they are in the project.
  /^\w[\w.]*\.(?:id|kind|classId|typeId|levelId|groupId|phaseCreated|phaseDemolished|systemId|hostId|parentId|riserId|baseLevelId|topLevelId)$/,
  /\.(?:placement|partition)\./,
  /\.(?:links|ports|branches|endAttachments|bounds|intakes)\b/,
  /^part\.host\.elementId$/, /^run_fitting\.host\./,
  // How a thing looks, moves and is cut.
  /\.values\.material\.\w+$/, /\.values\.(?:material|material_id|pipeMaterial|conduitType|racewayType)$/,
  /\.values\.opening\.\w+$/, /\.values\.host\.side$/, /\.values\.link$/, /^part_type\.definition\.typeValues\.material_id$/,
  /\.values\.architecture\.(?:mullion_\w+|transom_heights|wall_function|sectional_lift_type|door_\w+|glaz\w+|window_partitioning|railing_\w+|sweep_\w+|roof_id|rafter_[ab]|frame_\w+)$/,
  /\.values\.struct\.(?:section|blockouts|pedestal_shape|footing_\w+|rod_\w+)$/,
  // The verified centreline ID and two closed choices that draw the strip.
  // The Civil guest tests also inject arbitrary text in each of these fields.
  /^civil\.road_strip\.(?:alignmentId|use|side)$/,
  // Closed choices: which part of the pool this is, and whether it is steps, a bench or a ledge.
  /^civil\.pool_part\.part$/, /^civil\.pool\.features\[\]\.(?:kind|name)$/,
  // Which strips make one road, and which roads a junction joins, by centreline and stations.
  /^civil\.road_strip\.roadId$/, /^civil\.road_junction\.(?:throughRoadId|sideRoadId|sideEnd)$/, /^civil\.road_corner_strip\.(?:junctionId|corner|use)$/,
  /^architecture\.\w+\.(?:form|turn|style|path|section|roofId)\b/, /^civil\.\w+\.(?:linearUnit|role|surfaceId)$/,
  /^ceiling\.(?:form|reference)\b/, /^column\.material$/, /^component\.category$/, /^opening\.openingType$/, /^slab\.edgeThickenings\b/,
  /^mep_system\.(?:systemKind|domain|graphics\.colour)$/, /^run_\w+\.(?:domain|size\.\w+|family|fittingType|params\.\w+|widthAxis)\b/, /^riser_segment\.(?:service|profile)\b/,
  /^element_type\.forKinds/, /^part\.(?:mount|positionId)$/,
  /^organization\.entry\.(?:type|color|defaultVisibility|activeGroupId|activePhaseId|statuses\.\w+|packId|version)$/,
  // Plant text in emission colours, too. Guest copies must reject malformed values.
  /^service_catalog\.entry\.(?:type|id|color|pattern|ripples|layers.*)$/,
  // What is painted on a finish, words and all. Its picture files never go: the test on pictures says so.
  /^(?:service_catalog\.entry|part_type\.definition\.materials\[\])\.textures\.(?:fit|faces|paint)\b/, /^part_type\.definition\.materials\[\]\.(?:id|color|pattern|ripples)$/,
  /^site\.visualContext\.(?:scatterGroups|surroundingMassing)\[\]\.(?:assetId|materialId|id)$/,
  /^view\.(?:viewType|props\..*)$/,
  // Words people see while walking. The next test says whose.
  /^(?:part|opening)\.mark$/, /^part_type\.definition\.(?:familyName|typeName)$/,
  /\.values\.use\.\w+$/,
  /^part_type\.definition\.(?:interactions|positions)\b/, /^part_type\.definition\.behaviors\b(?!.*\.(?:poses|layers)\[\]\.name$)/,
  // A part's drawing: its ids, formulas and materials. Its own names are not among them.
  /^part_type\.definition\.(?:category|hosting|geometry\b.*|datumFrames\b.*|visualAsset\.(?:uri|format))$/,
  /^part_type\.definition\.model\.(?!types|symbols)(?!.*\.(?:name|fileId|fileName)$)/,
  /^part_type\.definition\.connectors\[\]\.(?:id|domain|systemKind|shape|widthAxis|(?:position|direction|width|height|diameter)\b.*)$/,
  /^part_type\.definition\.(?:typeParams|instanceParams)\[\]\.(?:name|formula|unit|kind|type|options\b.*|default)$/,
];
const MARK = "ZQMARK";
/** Read through a strict schema, or by one, so a field it doesn't name spoils the record before it could get out. */
const STRICT = /^(?:service_catalog\.entry|part\.host|view\.props|part_type\.definition\.(?:model|positions|datumFrames|geometry|visualAsset|materials))\b/;
/** Small shapes sent as they are, all they hold: numbers, ids and sizes that draw. */
const WHOLE = new RegExp(`\\.(?:${[
  "(?:outline|points|path|boundary|faces|sectionOutline|sectionHole|bodyProfile|zones|edgeThickenings|ports)\\[\\]", "holes\\[\\]\\[\\]",
  "start|end|from|to|run|position|basePoint|surveyPoint|origin|seed|dir|direction|size|cropMin|cropMax|min|max|rise|slope|reference|grid|insulation|flex|params|host|bounds",
  "placement|topSurface|baseSurface|endAttachments|link|links(?:\\.\\w+)?",
].join("|")})$`);

/** The same model with a marker in every other text, and in a field nobody has thought of yet. */
function planted(from: ModelState): ModelState {
  const mark = (value: unknown, at: string): unknown => {
    if (typeof value === "string") return SHARED.some((place) => place.test(at)) ? value : `${MARK} ${at}`;
    if (Array.isArray(value)) return value.map((v) => mark(v, `${at}[]`));
    if (typeof value !== "object" || value === null) return value;
    const own = Object.fromEntries(Object.entries(value).map(([key, v]) => [key, mark(v, `${at}.${key}`)]));
    return STRICT.test(at) || WHOLE.test(at) || at.endsWith(".values") || at === "part_type.definition.typeValues" ? own : { ...own, future: MARK };
  };
  const elements = Object.fromEntries(elementValues(from.elements).map((el) => {
    const { values, ...own } = mark(el, el.kind) as Record<string, unknown> & { values?: Record<string, unknown> };
    const stated = values?.["struct.section_definition"] === undefined ? {} : { "struct.section_definition": JSON.stringify({ name: "DW15X39", depth: 381, source: MARK }) };
    return [el.id, { ...own, note: MARK, future: { note: MARK }, ...("values" in el || el.kind === "wall" ? { values: { ...values, ...stated, "acme.note": MARK, client: MARK } } : {}) }];
  }));
  return { ...from, elements: elements as unknown as ModelState["elements"], settings: { ...from.settings, approvals: { note: MARK } } as ModelState["settings"] };
}

test("no other text in the model reaches a guest, in any field of any kind", () => {
  const { model: own } = playCopy(planted(model), copy.startViewId);
  const found = new Set<string>();
  const look = (value: unknown, at: string): void => {
    if (typeof value === "string") { if (value.includes(MARK)) found.add(`${at}: ${value.slice(0, 80)}`); }
    else if (typeof value === "object" && value !== null) for (const [key, v] of Object.entries(value)) look(v, Array.isArray(value) ? `${at}[]` : `${at}.${key.includes(MARK) ? "a key" : key}`);
  };
  look({ ...own, elements: undefined }, "model");
  for (const el of elementValues(own.elements)) look(el, el.kind);
  expect([...found]).toEqual([]);
  // The marker must not have broken the copy: it holds as much as the real one does. What the add-ons answer is made from
  // the very words it spoils, so guest-lamps.test.ts looks for those in the answers.
  const records = (of: ModelState) => elementValues(of.elements).filter((el) => (el.kind as string) !== "walk_answer").length;
  expect(records(own)).toBe(records(copy.model));
});

const GAME_VIEW = "view-g443-walk-game";
const gameOf = (of: ModelState, id: string = GAME_VIEW): WalkGame => {
  const view = of.elements[id as BimElement["id"]];
  if (view?.kind !== "view" || !view.props?.walkGame) throw new Error("the Showcase lost its walk game");
  return view.props.walkGame;
};

test("a guest who starts in a game gets all of it, and playing it goes the same as for the host", () => {
  const own = playCopy(model, GAME_VIEW);
  expect(own.startViewId).toBe(GAME_VIEW);
  expect(gameOf(own.model)).toEqual(gameOf(model));
  expect(own.leftOut.sounds).toBe(0);
  const round = simulateWalkGame(gameOf(own.model), own.model.elements);
  expect(round).toEqual(simulateWalkGame(gameOf(model), model.elements));
  expect(round.score).toBeGreaterThan(0);
});

test("a guest gets every game, whichever view they start in, and of those views only what a player sees", () => {
  const played = elementsOfKind(model.elements, "view").filter((view) => view.props?.walkGame);
  expect(played.length).toBeGreaterThan(1);
  const [first] = played;
  if (!first?.props) throw new Error("no game");
  const views = {
    "own-view": { ...first, id: "own-view", props: { ...first.props, workingFor: "ana" } },
    "old-game": { ...first, id: "old-game", deleted: true },
    "marked-up": { ...first, id: "marked-up", name: MARK, props: { ...first.props, scale: 48, browserGroup: MARK, detailSource: { note: MARK }, hiddenElementIds: ["lost-wall"], atmosphere: { darkness: 0.5 } } },
  };
  const given = { ...model, elements: { ...model.elements, ...views } } as unknown as ModelState;
  const own = playCopy(given, copy.startViewId).model;
  expect(new Set(elementsOfKind(own.elements, "view").map((view) => view.id as string))).toEqual(new Set([copy.startViewId, "marked-up", ...played.map((view) => view.id)]));
  for (const { id } of played) expect(gameOf(own, id)).toEqual(gameOf(model, id));
  const view = own.elements["marked-up" as BimElement["id"]];
  if (view?.kind !== "view") throw new Error("not sent");
  expect(view.name).toBe("Walk");
  expect(view.props).toMatchObject({ hiddenElementIds: ["lost-wall"], atmosphere: { darkness: 0.5 } });
  // Nobody arrives there, so where it looks from stays behind with the rest.
  expect(Object.keys(view.props ?? {}).filter((key) => ["camera3d", "scale", "browserGroup", "detailSource", "viewTemplateId"].includes(key))).toEqual([]);
  expect(JSON.stringify(view)).not.toContain(MARK);
});

test("a game's view hides, fades and crops the same for a guest as for the host", () => {
  const [game] = elementsOfKind(model.elements, "view").filter((view) => view.props?.walkGame);
  if (!game) throw new Error("no game");
  const like = (id: string, props: object) => [id, { ...game, id, props: { ...game.props, ...props } }] as const;
  const views = Object.fromEntries([like("whole", { cropView: false }), like("pipes", { discipline: "plumbing" }), like("all-trades", { discipline: undefined }), like("made-up", { discipline: "firm:behind_the_bar" })]);
  const given = { ...model, elements: { ...model.elements, ...views } } as unknown as ModelState;
  const own = playCopy(given, copy.startViewId).model;
  const played = elementsOfKind(given.elements, "view").filter((view) => view.props?.walkGame);
  // What is of a discipline somebody made up counts as general for a guest, so a view for the general trade doesn't fade it for them.
  const bodies = [...new Set(modelSolids(copy.model).map((s) => s.elementId))].filter((id) => !given.elements[id]?.partition?.discipline?.startsWith("firm:"));
  const looks = (of: ModelState, id: string) => {
    const view = of.elements[asElementId(id)];
    if (view?.kind !== "view") throw new Error(`${id} wasn't sent`);
    const resolve = liveDisplayOf(of, displayContextOf(view), view);
    return { crops: view.props?.cropView !== false, looks: bodies.map((body) => {
      const el = of.elements[body];
      const { visible, halftone } = (el && resolve?.(el)) ?? { visible: true, halftone: false };
      return `${body} ${!visible ? "hidden" : halftone ? "faded" : "plain"}`;
    }) };
  };
  const wrong = played.map(({ id }) => {
    const host = looks(given, id), guest = looks(own, id);
    return [id, host.crops === guest.crops, host.looks.filter((look, i) => look !== guest.looks[i]).length];
  });
  // What somebody called their own discipline stays behind, so whatever is general is plain with it. Nothing else is.
  expect(wrong.filter(([id]) => id !== "made-up")).toEqual(played.filter(({ id }) => id !== "made-up").map(({ id }) => [id, true, 0]));
  expect(new Set(looks(own, "pipes").looks.map((look) => look.split(" ").at(-1)))).toEqual(new Set(["hidden", "faded", "plain"]));
  expect(JSON.stringify(own.elements[asElementId("made-up")])).not.toContain("behind_the_bar");
});

test("a game saved, changed or taken away while guests are in the building gives them a fresh copy", () => {
  const plain = elementsOfKind(model.elements, "view").find((view) => view.viewType === "three_d" && !view.props?.walkGame && view.id !== copy.startViewId);
  if (!plain) throw new Error("no view without a game");
  const own = playCopy(model, copy.startViewId);
  const withGame = { ...plain, props: { ...plain.props, walkGame: gameOf(model) } } as BimElement;
  const after = (view: BimElement) => updatePlayCopy(own, { ...model, elements: { ...model.elements, [view.id]: view } } as ModelState, [view.id]);
  expect(after(withGame)).toBeNull();
  const game = model.elements[GAME_VIEW as BimElement["id"]];
  expect(after({ ...game, props: {} } as BimElement)).toBeNull();
  // A view without one is still no business of theirs.
  expect(after({ ...plain, name: "Renamed" })?.change).toEqual({ put: [], removed: [] });
});

test("a game brings the parameters it asks for by name, and none that are only called what one of its own fields is", () => {
  const sent = elementsOfKind(playCopy(model, GAME_VIEW).model.elements, "part");
  const [type] = elementsOfKind(model.elements, "part_type").filter((el) => sent.some((part) => part.typeId === el.id));
  const view = model.elements[GAME_VIEW as BimElement["id"]];
  if (!type || view?.kind !== "view") throw new Error("the Showcase lost its parts or its game");
  const param = (name: string) => ({ name, label: name, kind: "text", default: "" });
  const definition = { ...type.definition, typeParams: ["text", "role", "dial"].map(param), typeValues: { text: MARK, role: MARK, dial: "9" } };
  const game = { ...gameOf(model), rules: [{ id: "r", when: [{ kind: "reading", part: "p", interaction: "dial", atLeast: 1, role: "x" }], do: [{ kind: "say", text: "Done" }] }] };
  const given = { ...model, elements: { ...model.elements, [type.id]: { ...type, definition }, [view.id]: { ...view, props: { ...view.props, walkGame: game } } } } as unknown as ModelState;
  const own = playCopy(given, GAME_VIEW).model.elements[type.id];
  expect(own?.kind === "part_type" && own.definition.typeValues).toEqual({ dial: "9" });
});

/** Every kind of word, objective and move, and beside each something a guest isn't sent. */
test("a game keeps its words and names, and leaves behind sounds at an address and whatever nobody has decided about", () => {
  const secret = { note: MARK, future: { note: MARK } };
  const address = `https://sounds.example/${MARK}.mp3`;
  const range = { atLeast: 1, atMost: 2 };
  const use = { part: "door", interaction: "door", state: "Open" };
  const when = [
    { kind: "begin" }, { kind: "used", ...use, role: "me" }, { kind: "state", ...use }, { kind: "reading", part: "door", interaction: "door", ...range }, { kind: "enter", place: "hall", role: "me" }, { kind: "leave", place: "hall" },
    { kind: "timer", seconds: 5, every: true }, { kind: "counter", counter: "found", ...range }, { kind: "pick", part: "key", role: "me" }, { kind: "drop", part: "key", place: "hall" }, { kind: "done", objective: "go" },
    { kind: "near", other: "it", role: "me", withinMm: 900, sees: true },
  ];
  const holds = [
    { kind: "counter", counter: "found", ...range, not: true }, { kind: "state", ...use }, { kind: "reading", part: "door", interaction: "door", ...range }, { kind: "holds", part: "key", role: "me" },
    { kind: "role", role: "me" }, { kind: "inside", place: "hall" }, { kind: "done", objective: "go" },
    { kind: "near", other: "it", withinMm: 900, sees: true, not: true },
  ];
  const does = [
    { kind: "set", ...use }, { kind: "count", counter: "found", by: 1 }, { kind: "say", text: "Who's there?", seconds: 3, place: "hall" }, { kind: "sound", sound: "chime", place: "hall" },
    { kind: "move", place: "hall", role: "me" }, { kind: "end", won: true },
  ];
  const moves = [
    { kind: "patrol", places: ["hall"] }, { kind: "follow", role: "me", nearMm: 900, seconds: 4 }, { kind: "lead", role: "me" }, { kind: "wait", seconds: 2 }, { kind: "use", ...use }, { kind: "pick", part: "key" }, { kind: "drop", place: "hall" },
  ];
  const step = { label: "Go to the hall", role: "me", points: 5, withinSeconds: 60, latePoints: 1 };
  const added = { kind: "acme.whisper", part: "door", counter: "found", loud: true, metres: 3 };
  /** `spoil` puts something beside every field. Without it, this is exactly what a guest should get. */
  const make = (spoil: boolean): WalkGame => {
    const more = <T extends object>(list: readonly T[]) => (spoil ? list.map((one) => ({ ...one, ...secret })) : list);
    const extra = spoil ? secret : {};
    const loud = { kind: "sound", sound: spoil ? address : "none" };
    const strange = more([added]);
    const fog = { visibilityMm: 4000, color: "#223344" };
    // A sky at an address stays behind; the light it goes with doesn't.
    const look = { kind: "look", atmosphere: { darkness: 0.8, flicker: 0.5, hdriMode: spoil ? "custom" : "auto", hdriUri: spoil ? `https://skies.example/${MARK}.hdr` : null, fog: { ...fog, ...extra }, flashlight: { on: true, ...extra }, ...extra } };
    return walkGameSchema.parse({
      version: 1, title: "Lights out", intro: "Find the key.", timeLimitSeconds: 90, ordered: true, pointsPerSecondLeft: 1, hearing: { fullWithinMm: 2000, faintFromMm: 20_000, ...extra }, ...extra,
      bindings: { ...extra, levels: { floor: "L1" }, parts: { door: "d1", key: null }, places: { hall: { level: "floor", x: 1, y: 2, radiusMm: 900, hearing: { faintFromMm: 6000, ...extra }, ...extra } }, aisles: more([{ level: "floor", points: more([{ x: 0, y: 0 }, { x: 1, y: 1 }]) }]) },
      counters: more([{ id: "found", label: "Found", start: 0 }]),
      roles: more([{ id: "me", name: "Guard", start: "hall", avatar: "person", speedMmPerSec: 900, npc: false, does: [...more([...moves, ...does]), { ...loud, ...extra }, ...strange] },
        { id: "it", name: "Shadow", start: "hall", npc: true, away: true, chases: { roles: ["me"], seesMm: 9000, nearMm: 500, speedMmPerSec: 3000, lookSeconds: 3, avoids: ["hall"], if: [...more(holds), ...strange], ...extra } }]),
      items: more([{ part: "key", name: "Rusty key", at: "hall" }]),
      objectives: more([
        { id: "go", kind: "reach", at: "hall", ...step }, { id: "use", kind: "use", at: "hall", ...use, ...step, after: ["go"] }, { id: "bring", kind: "bring", part: "key", at: "hall", heightMm: 10, ...step }, { id: "stay", kind: "stay", at: "hall", seconds: 3, ...step },
        { id: "event", kind: "event", at: "hall", ...step, when: more(when), if: more(holds) }, { id: "later", ...step, ...added },
      ]),
      penalties: more([{ id: "slip", label: "Too loud", points: 2, role: "me", when: [...more(when), ...strange], if: more(holds) }]),
      locks: more([{ part: "door", interaction: "door", if: [...more(holds), ...strange], say: "It is stuck" }]),
      hides: more([{ place: "hall", if: [...more(holds), ...strange] }]),
      rules: more([{ id: "soft", when: more([{ kind: "begin" }]), if: more([{ kind: "gentle", not: true }]), do: [{ ...look, ...extra }] },
        { id: "boo", when: more([{ kind: "begin" }]), do: more([{ kind: "move", before: "me", aheadMm: 900, role: "it" }, { kind: "away", role: "it" }]) }, { id: "all", when: more(when), if: more(holds), do: [...more(does), { ...loud, ...extra }, ...strange], afterSeconds: 1, times: 2 }]),
    });
  };
  const view = model.elements[GAME_VIEW as BimElement["id"]];
  if (view?.kind !== "view") throw new Error("no game view");
  const given = { ...model, elements: { ...model.elements, [GAME_VIEW]: { ...view, props: { ...view.props, walkGame: make(true) } } } };
  const own = playCopy(given, GAME_VIEW);
  expect(gameOf(own.model)).toEqual(make(false));
  expect(JSON.stringify(own.model)).not.toContain(MARK);
  // One in a rule and one in what a role does.
  expect(own.leftOut.sounds).toBe(2);
  // Guests can play it from any other view too, so the host is told the same.
  expect(playCopy(given, copy.startViewId).leftOut.sounds).toBe(2);
});

/** Where a schema takes text a person could have written, and where it takes anything at all. */
function textsOf(schema: unknown, at: string, out: Map<string, string>, seen: readonly unknown[] = []): Map<string, string> {
  if (seen.includes(schema)) return out;
  const inner = [...seen, schema];
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodReadonly || schema instanceof z.ZodDefault) textsOf(schema.unwrap(), at, out, inner);
  else if (schema instanceof z.ZodUnion) for (const option of schema.options) textsOf(option, at, out, inner);
  else if (schema instanceof z.ZodArray) textsOf(schema.element, `${at}[]`, out, inner);
  else if (schema instanceof z.ZodTuple) for (const item of schema.def.items) textsOf(item, `${at}[]`, out, inner);
  else if (schema instanceof z.ZodRecord) textsOf(schema.valueType, `${at}{}`, out, inner);
  else if (schema instanceof z.ZodObject) for (const [key, field] of Object.entries(schema.shape)) textsOf(field, at ? `${at}.${key}` : key, out, inner);
  else if (schema instanceof z.ZodString) out.set(at, "text");
  else if (!(schema instanceof z.ZodNumber || schema instanceof z.ZodBoolean || schema instanceof z.ZodEnum || schema instanceof z.ZodLiteral)) out.set(at, "anything");
  return out;
}

/**
 * Every text in what a guest gets of a part whole: its shape, and what people do with it. Formulas and parameter names
 * aside, all of it is ids that join the drawing, materials and what is painted on them, what a file is, and the words people see as they use it.
 * `name`s with an id beside them, `types`, `symbols`, `fileId`, painted `picture`s and what a material is on sheets are taken out on the way (the test above).
 */
const PART_TEXTS = {
  "datumFrames[]": "name",
  "geometry[]": "material",
  // moves contains local interaction IDs. Guests need them to work linked controls.
  "interactions[]": "body how{} (anything) id mover moves[] name signal trigger",
  "interactions[].grip": "kind",
  "interactions[].level": "unit",
  "interactions[].states[]": "action name values{}",
  "interactions[].turns": "off",
  "materials[]": "category color emissive id name planCutFill",
  ...Object.fromEntries(["color", "relief", "roughness", "glow", "normal", "shine"].flatMap((layer) => ["marks[]", "marks[].marks[]"].flatMap((marks) => {
    const at = `materials[].textures.paint.${layer}.${marks}`;
    return [[at, "colors[] fill stroke text"], [`${at}.fill`, "from to"], [`${at}.picture`, "contentHash fileId"]];
  }))),
  "model": "id schema (anything)",
  "model.bodies[]": "features[] id name",
  "model.closures[]": "id name",
  "model.closures[].a": "body",
  "model.closures[].b": "body",
  "model.closures[].line": "body",
  "model.closures[].point": "body",
  "model.closures[].solve": "joints[]",
  // A skin follows body IDs. Its patches and spans refer to materials, like a solid does.
  "model.features[]": "axis features[] follow[] id material name plane profile profiles[] sketch",
  "model.features[].body": "contentHash fileId format",
  "model.features[].patches[]": "material",
  "model.features[].patches[].materials[]": "material",
  "model.features[].path": "edges[] sketch",
  "model.features[].regions[]": "body",
  "model.features[].surface": "bones[] contentHash fileId materials[]",
  "model.joints[]": "child id name parent",
  "model.profiles[]": "id name sketch",
  "model.profiles[].holes[]": "edges[]",
  "model.profiles[].outer": "edges[]",
  "model.referencePlanes[]": "id name",
  "model.sketches[]": "id name plane",
  "model.sketches[].constraints[]": "a arc arc1 arc2 b line line1 line2 plane point",
  "model.sketches[].entities[]": "a b center corners[] end id points[] start",
  "model.sketches[].points[]": "id",
  "model.symbols[]": "id name sketch symbolId",
  "model.symbols[].texts[]": "text",
  "model.types[]": "name values{}",
  "visualAsset": "digest uri",
};

test("a guest's lever moves the closer and swing of that same door", () => {
  const door = copy.model.elements["showcase-hardware-door-type"];
  if (door?.kind !== "part_type") throw new Error("The guest is missing the working door type");
  const controls = door.definition.interactions ?? [];
  const targets = controls.find((i) => i.id === "inside_lever")?.moves;
  expect(targets).toEqual(["closer", "swing"]);
  expect(controls.map((i) => i.id)).toEqual(expect.arrayContaining(["closer", "swing"]));
});

test("a guest keeps a skin's body and material references without its private feature name", () => {
  const truck = model.elements["showcase-drive-truck"];
  const type = truck?.kind === "part" ? model.elements[truck.typeId] : undefined;
  if (!truck || type?.kind !== "part_type" || !type.definition.model) throw new Error("Missing the truck drawing");
  const drawing = type.definition.model;
  const at = { x: 0, y: 0, z: 0 };
  const skin = {
    kind: "skin", id: "cover", name: "Private workshop name", operation: "join",
    follow: ["ground"], regions: [{ body: "ground", at, radius: 25 }],
    patches: [{
      rings: [{ at, radius: 20 }, { at: { ...at, z: 100 }, radius: 20 }],
      material: "#112233", materials: [{ material: "#445566", points: [0, 1] }],
    }],
  };
  const definition = { ...type.definition, model: { ...drawing, features: [...drawing.features, skin] } };
  expect(storedPartTypeDefinitionSchema.safeParse(definition).success).toBe(true);
  const altered = { ...type, definition } as BimElement;
  const guest = playCopy({ ...model, elements: { [type.id]: altered, [truck.id]: truck } } as ModelState).model;
  const kept = guest.elements[type.id];
  expect(kept?.kind === "part_type" && kept.definition.model?.features).toContainEqual(expect.objectContaining({
    id: skin.id, name: skin.id, follow: skin.follow, regions: skin.regions, patches: skin.patches,
  }));
  expect(JSON.stringify(guest)).not.toContain(skin.name);
});

test("every text a part's drawing can hold is known here, so a new one is decided about before a guest gets it", () => {
  const found: Record<string, string[]> = {};
  for (const [at, what] of textsOf(storedPartTypeDefinitionSchema, "", new Map())) {
    if (!/^(?:model|materials|geometry|datumFrames|visualAsset|interactions)\b/.test(at) || /\.(?:formula|param)$/.test(at)) continue;
    const cut = at.lastIndexOf(".");
    (found[at.slice(0, cut)] ??= []).push(`${at.slice(cut + 1)}${what === "text" ? "" : ` (${what})`}`);
  }
  expect(Object.fromEntries(Object.entries(found).map(([at, keys]) => [at, keys.sort().join(" ")]))).toEqual(PART_TEXTS);
});

test("the project's words about its own site, groups, levels and pictures stay behind, and the host is told of the pictures", () => {
  const own = (id: string) => copy.model.elements[id as BimElement["id"]];
  expect(own("lost-wall")?.partition).toEqual({ level: GLOBAL_LEVEL, zone: "Z1", discipline: "general" });
  // The 3D view draws site work its own way, and leaves other trades' runs out of a view for one.
  const kept = (of: ModelState) => new Set(elementValues(of.elements).map((el) => el.partition?.discipline).filter((d) => d !== "firm:behind_the_bar"));
  expect(kept(copy.model).size).toBeGreaterThan(3);
  for (const one of kept(copy.model)) expect([...kept(model), "general"]).toContain(one);
  expect(own("typical-group")).toMatchObject({ entry: { type: "group", name: "Group" } });
  expect(JSON.stringify(own("typical-group"))).not.toMatch(/Unit|001|002/);
  const [site] = elementsOfKind(copy.model.elements, "site");
  expect(site?.visualContext).toEqual({
    surroundingMassing: [{ id: "m1", outline: [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }], heightMm: 9000 }],
    scatterGroups: [{ id: "s1", assetId: "tree", instances: [{ x: 1, y: 2 }] }],
  });
  expect(own("private-glazing")).toMatchObject({ entry: { id: "project.glazing", name: "glass", category: "glazing" } });
  expect(own("pictured")).toMatchObject({ entry: { id: "project.pictured", name: "Material" } });
  // A painting goes without its picture files, wherever in it they are.
  expect(own("painted")).toMatchObject({ entry: { id: "project.painted", emissive: "#ffa144", emissiveIntensity: 2, name: "Material", textures: PAINT_FOR_GUESTS } });
  expect(own("painted-type")).toMatchObject({ definition: { materials: [{ id: "part.seat", name: "Material", color: "#223344", emissive: "#ffaa00", emissiveIntensity: 0, textures: PAINT_FOR_GUESTS }] } });
  expect(own("unplaced-type")).toBeUndefined();
  // Two on the first finish, three on each of the others. What the newt's own file brings comes along with that file.
  expect(copy.leftOut.pictures).toBe(8);
  expect(JSON.stringify(copy.model)).not.toMatch(/pictures\.example|tiles\.example|\/api\/files|file-of-the-project|sha384:a{96}|Behind the bar|Vinyl/);
});

const sameAs = (own: ReturnType<typeof playCopy>) => ({ leftOut: own.leftOut, settings: own.model.settings, elements: Object.fromEntries(elementValues(own.model.elements).map((el) => [el.id, { ...el, version: 0 }])) });

test("after any edit a guest's copy is the one they would get afresh, or they are given a fresh one", () => {
  let now = model;
  let own = playCopy(model, copy.startViewId);
  const fresh: string[] = [];
  let followed = 0;
  const edit = (what: string, id: string, next: BimElement | undefined) => {
    const { [id as BimElement["id"]]: _, ...rest } = now.elements;
    now = { ...now, elements: (next ? { ...now.elements, [id]: next } : rest) as ModelState["elements"] };
    const after = updatePlayCopy(own, now, [id]);
    const want = sameAs(own = playCopy(now, copy.startViewId));
    if (!after) return void fresh.push(what);
    own = after.copy;
    followed += 1;
    // Named, and only what differs: the whole building would fill the screen.
    const got = sameAs(own);
    const off = [...new Set([...Object.keys(want.elements), ...Object.keys(got.elements)])].filter((key) => canonicalJson(want.elements[key] ?? null) !== canonicalJson(got.elements[key] ?? null));
    expect([what, off, got.leftOut, got.settings]).toEqual([what, [], want.leftOut, want.settings]);
  };
  const again = (el: BimElement, change: object) => ({ ...el, version: el.version + 1, ...change }) as BimElement;
  const kinds = new Map<string, BimElement[]>();
  for (const el of elementValues(model.elements)) kinds.set(el.kind, [...(kinds.get(el.kind) ?? []), el]);
  // What a record is or how it is drawn can follow its type, its system, its host or its level.
  for (const kind of ["part_type", "element_type", "mep_system"]) {
    const [, el] = kinds.get(kind) ?? [];
    if (el) edit(`${kind} emptied`, el.id, again(el, kind === "part_type" ? { definition: { ...(el as Extract<BimElement, { kind: "part_type" }>).definition, category: "generic", interactions: [], typeParams: [], instanceParams: [] } } : kind === "mep_system" ? { systemKind: "sanitary" } : { forKinds: ["slab"] }));
  }
  const opening = elementsOfKind(model.elements, "opening").find((o) => model.elements[o.hostId]?.kind === "wall");
  const levels = elementsOfKind(model.elements, "level");
  const host = opening && model.elements[opening.hostId];
  const other = levels.find((l) => l.id !== (host as { levelId?: string } | undefined)?.levelId);
  if (!host || !other) throw new Error("no door in a wall");
  edit("a wall with a door goes to another level", host.id, again(host, { levelId: other.id, placement: undefined, partition: { ...host.partition, level: other.name } }));
  expect(own.model.elements["lost-wall" as BimElement["id"]]?.partition?.level).toBe(GLOBAL_LEVEL);
  edit("a level renamed to what a wall says it is on", other.id, again(other, { name: "Behind the bar" }));
  expect(own.model.elements["lost-wall" as BimElement["id"]]?.partition?.level).toBe(other.id);
  edit("another level", "loft", { ...other, id: "loft", name: "Loft" } as BimElement);
  for (const [kind, all] of kinds) {
    // Delete another view here, so the incremental comparison can continue through all kinds.
    const el = all.findLast((candidate) => candidate.id !== copy.startViewId);
    if (!el) continue;
    if (["part", "wall", "opening"].includes(kind)) edit(`${kind} given a value`, el.id, again(el, { values: { ...(el as { values?: object }).values, "use.locked": true, note: "x" } }));
    edit(`${kind} deleted`, el.id, undefined);
  }
  // The last of a type takes the type with it.
  const alone = elementsOfKind(now.elements, "part").find((part, _, all) => !part.planned && all.filter((p) => p.typeId === part.typeId).length === 1);
  if (alone) edit("the only part of a type deleted", alone.id, undefined);
  const addOn = elementsOfKind(now.elements, "organization")[0];
  if (!addOn) throw new Error("no organization record");
  edit("an add-on switched off", "org:addon:x", { ...addOn, id: "org:addon:x", entry: { type: "addon", packId: "acme", version: "1.0.0", on: false } } as unknown as BimElement);
  expect(fresh).toEqual(expect.arrayContaining(["level deleted", "an add-on switched off"]));
  expect(followed).toBeGreaterThan(20);
  const { [EVERYTHING]: _removed, ...remaining } = now.elements;
  const lost = { ...now, elements: remaining };
  expect(updatePlayCopy(own, lost, [EVERYTHING])).toBeNull();
  expect(() => playCopy(lost, EVERYTHING)).toThrow(GuestViewUnavailable);
}, 600_000);

test("a guest gets the same forklift and loads as everyone else", () => {
  const typeOf = ({ elements }: Pick<ModelState, "elements">, id: string) => {
    const part = elements[asElementId(id)];
    const type = part?.kind === "part" ? elements[part.typeId] : undefined;
    if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`the Showcase lost ${id}`);
    return { mark: part.mark, drive: driveOf(type.definition), load: forkLoadOf(type.definition) };
  };
  for (const id of ["showcase-carry-truck", "showcase-carry-crate-1", "showcase-carry-crate-4"]) expect(typeOf(copy.model, id)).toEqual(typeOf(model, id));
  expect(typeOf(copy.model, "showcase-carry-truck").drive?.forks).toEqual({ body: "forks", capacityKg: 2000 });
  expect(typeOf(copy.model, "showcase-carry-crate-4")).toMatchObject({ mark: "CRATE-4", load: { massKg: 3400 } });
  // What only stands in the way still keeps what it is called to itself.
  expect(typeOf(copy.model, "showcase-carry-gate").mark).toBe("");
});

test("only what someone can use or lift keeps its mark, and only who someone can walk as keeps its name", () => {
  let marks = 0;
  let names = 0;
  for (const el of elementValues(copy.model.elements)) {
    if ((el.kind === "part" || el.kind === "opening") && el.mark) {
      const type = el.kind === "part" ? model.elements[el.typeId] : undefined;
      const lifts = type?.kind === "part_type" && forkLoadOf(type.definition) !== null;
      expect([el.id, lifts || usablesOf(model.elements, el.id).length > 0]).toEqual([el.id, true]);
      marks += 1;
    }
    if (el.kind === "part_type" && el.definition.typeName !== "Part") {
      expect([el.id, avatarOf(el.definition) !== null]).toEqual([el.id, true]);
      names += 1;
    }
  }
  expect(marks).toBeGreaterThan(0);
  expect(names).toBeGreaterThan(0);
});

test("the copy says what it leaves out, and has none of the project's paperwork", () => {
  expect(copy.leftOut.kinds).toEqual({});
  // Its imported objects and the rigged newt are drawn from stored files, which guests can fetch.
  expect(copy.meshFiles.size).toBeGreaterThan(0);
  const fromSurfaces = elementValues(model.elements).filter((el) => {
    const type = el.kind === "part" ? model.elements[el.typeId] : undefined;
    return type?.kind === "part_type" && type.definition.model?.features.some((f) => f.kind === "skin" && f.surface !== undefined);
  });
  expect(fromSurfaces).toHaveLength(1);
  const newt = model.elements[asElementId((fromSurfaces[0] as { typeId: string }).typeId)];
  const file = newt?.kind === "part_type" ? newt.definition.model?.features.find((f) => f.kind === "skin")?.surface : undefined;
  expect([...copy.meshFiles]).toContain(file?.contentHash);
  expect(copy.leftOut.fileParts).toBe(0);
  const strange = { id: "thing", kind: "acme.thing", version: 1, authoredRev: {}, note: "x" } as unknown as ModelState["elements"][string];
  expect(playCopy({ ...model, elements: { ...model.elements, thing: strange } }, EVERYTHING).leftOut.kinds).toEqual({ "acme.thing": 1 });
  expect(elementsOfKind(copy.model.elements, "view").filter((view) => view.id !== copy.startViewId && !view.props?.walkGame)).toEqual([]);
  for (const kind of ["sheet", "annotation", "issue", "record", "zone", "drawing"]) expect(elementValues(copy.model.elements).some((el) => (el.kind as string) === kind)).toBe(false);
  expect(copy.model.modelId).toBe("play");
});
