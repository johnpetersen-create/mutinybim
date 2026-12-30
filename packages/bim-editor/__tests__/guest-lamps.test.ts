/** @jest-environment node */
/**
 * What lights a room for someone with a guest link, and what turns it off
 * (kernel `play/answers.ts`): the same lamps and breakers as for a member,
 * without the names, notes and light files they are read from.
 */
import { EffectRun, effectLinksOf, elementsOfKind, elementValues, isUnseen, LampIndex, PartPlay, PLAY_MODEL_ID, playCopy, resolveViewProps, simulateWalkGame, updatePlayCopy, type BimElement, type Lamp, type ModelState, type PartInstance, type ViewAtmosphere, type WalkGame } from "@permitzip/bim-kernel";
import { withModelPacks } from "@permitzip/bim-kernel/packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { BUILTIN_IES_PROFILES } from "@permitzip/bim-pack-electrical";
import { atmosphereStateFromView } from "@permitzip/bim-viewer-3d";

installFirstPartyAddOns();

const ROOM = "view-g447-powered-room-walk";
const PANEL = "showcase-power-panel";
const LIGHTS = ["showcase-power-light-1", "showcase-power-light-2", "showcase-power-light-3", "showcase-power-light-4"];

let model: ModelState;
let copy: ReturnType<typeof playCopy>;
beforeAll(() => {
  model = createShowcaseDemoModel();
  copy = playCopy(model, ROOM);
}, 180_000);

const lampsOf = (of: ModelState) => withModelPacks(of.modelId, () => new LampIndex().read(of.elements));
const withElements = (of: ModelState, ...changed: BimElement[]): ModelState => ({ ...of, elements: { ...of.elements, ...Object.fromEntries(changed.map((el) => [el.id, { ...el, version: el.version + 1 }])) } });
const part = (id: string): PartInstance => {
  const el = model.elements[id];
  if (el?.kind !== "part") throw new Error(`no part ${id}`);
  return el;
};
const answers = (of: ModelState) => elementValues(of.elements).filter((el) => (el.kind as string) === "walk_answer");

/** Somebody walking in a model: what they use, and which lamps are dark for them. */
function walker(of: ModelState) {
  const { uses, graph } = withModelPacks(of.modelId, () => effectLinksOf(of.elements));
  const run = new EffectRun(graph);
  const play = new PartPlay((id) => {
    const el = of.elements[id];
    const type = el?.kind === "part" ? of.elements[el.typeId] : undefined;
    return el?.kind === "part" && type?.kind === "part_type" ? { definition: type.definition, values: el.values, uses: uses.usesOf(id) } : null;
  }, () => uses.ids());
  play.connect(run);
  const lamps = lampsOf(of);
  return { play, run, uses, lamps, dark: () => lamps.flatMap(({ elementId }) => (elementId && run.isRunning(elementId) === false ? [elementId] : [])) };
}

/** Where each of these lamps is and how it shines, whatever it goes by. */
const light = (lamps: readonly Lamp[]) => lamps.map(({ id: _, elementId: __, ...rest }) => JSON.stringify(rest)).sort();

/** What the room's view shows, which is all of the building a guest in it gets. */
const inRoom = (id: string | undefined) => id !== undefined && id in copy.model.elements;

test("a guest gets the same light as a member, from what their view hides too", () => {
  const theirs = lampsOf(copy.model);
  expect(copy.model.modelId).toBe(PLAY_MODEL_ID);
  expect(theirs.map((lamp) => lamp.id)).toEqual(expect.arrayContaining(LIGHTS));
  const everyone = lampsOf(model);
  expect(light(theirs)).toEqual(light(everyone));
  // Whatever the view shows goes by its own name, and the rest only by one that nothing else goes by.
  expect(theirs.filter((lamp) => inRoom(lamp.elementId))).toEqual(everyone.filter((lamp) => inRoom(lamp.elementId)));
  const others = theirs.filter((lamp) => !inRoom(lamp.elementId));
  expect(others.length).toBeGreaterThan(100);
  const said = JSON.stringify(copy.model);
  for (const { id, elementId } of everyone) if (!inRoom(elementId)) expect([id, said.includes(`"${id}"`)]).toEqual([id, false]);
  expect(theirs.filter((lamp) => isUnseen(lamp.elementId ?? ""))).toEqual(others);
  for (const { id, elementId } of others) expect([id, elementId]).toEqual([expect.stringMatching(/^unseen-/), expect.stringMatching(/^unseen-/)]);
  expect(copy.leftOut.lamps).toBe(0);
});

test("whichever game a guest comes in on, they get the lamps, breakers and mesh files that the games' views show", () => {
  const views = elementsOfKind(model.elements, "view").filter((el) => el.props?.walkGame && !el.props.workingFor);
  const files = (of: ModelState) => elementsOfKind(of.elements, "part_type").flatMap((type) => type.definition.model?.features.flatMap((f) => (f.kind === "imported" ? [f.body.contentHash] : [])) ?? []).sort();
  // The 3D model as everyone else opens it, and then each of the games.
  const [first, ...rest] = [null, ...views.map((el) => el.id)].map((start) => playCopy(model, start).model);
  if (!first) throw new Error("no copy");
  expect(views.length).toBeGreaterThan(1);
  expect(elementsOfKind(first.elements, "view").map((el) => el.id)).toEqual(expect.arrayContaining(views.map((el) => el.id)));
  const everyone = lampsOf(model);
  expect(light(lampsOf(first))).toEqual(light(everyone));
  expect(files(first).length).toBeGreaterThan(0);
  // Whichever game they start in, they get what all of the games show.
  const [one, ...others] = rest;
  if (!one) throw new Error("no game");
  expect(light(lampsOf(one))).toEqual(light(everyone));
  for (const own of others) {
    expect(answers(own)).toEqual(answers(one));
    expect(files(own)).toEqual(files(one));
  }
}, 180_000);

test("a troffer's face covers its lens, not a bar of the frame round it", () => {
  const light = part("showcase-power-light-1");
  const lamp = lampsOf(model).find(({ id }) => id === light.id);
  const type = model.elements[light.typeId];
  const lens = type?.kind === "part_type" ? type.definition.geometry.find((piece) => piece.material === "electrical.luminaire_diffuser") : undefined;
  if (!lamp || lens?.kind !== "box") throw new Error("no lamp with a flat lens");
  expect(lamp.positionMm).toEqual([light.position.x, light.position.y, 2743 - 4]);
  for (const side of [0, 1] as const) expect(Number(lens.size[side]) - lamp.apertureMm[side]).toBeCloseTo(2);
});

test("a thrown breaker darkens them on a guest's side, as on a member's", () => {
  const [member, guest] = [walker(model), walker(copy.model)];
  expect(guest.uses.usesOf(PANEL).map((use) => use.id)).toEqual(member.uses.usesOf(PANEL).map((use) => use.id));
  for (const { play } of [member, guest]) expect(play.use(PANEL, "ckt_1")).toBe(true);
  expect(guest.dark()).toEqual(LIGHTS);
  expect(guest.dark()).toEqual(member.dark());
  for (const { play } of [member, guest]) {
    play.use(PANEL, "ckt_1");
    play.use("showcase-power-switch", "toggle");
    play.use(PANEL, "ckt_3");
  }
  expect(guest.dark()).toEqual(LIGHTS);
  expect([guest.dark(), guest.run.without("showcase-power-door")]).toEqual([member.dark(), "No power"]);
});

test("with every fixture and switch of the room hidden, the same lamps are lit for both, and go dark together", () => {
  const view = model.elements[ROOM];
  if (view?.kind !== "view") throw new Error("no view");
  const SWITCH = "showcase-power-switch";
  const hides = [...LIGHTS, SWITCH];
  // One of the lamps follows another breaker besides, by what its own record says.
  const follower = part(LIGHTS[0] ?? "");
  const hidden = withElements(model, { ...view, props: { ...view.props, hiddenElementIds: [...(view.props?.hiddenElementIds ?? []), ...hides] } }, { ...follower, values: { ...follower.values, "use.follows": `${PANEL}#ckt_3` } });
  // The switch is drawn on, and then off.
  const use = walker(hidden).uses.usesOf(SWITCH).find(({ id }) => id === "toggle");
  const off = use?.states?.find(({ name }) => name === use.turns?.off);
  if (!off) throw new Error("the switch has no off");
  const drawnOff = withElements(hidden, { ...part(SWITCH), values: { ...part(SWITCH).values, ...off.values } });
  let own = playCopy(hidden, ROOM);
  for (const [of, startsDark] of [[hidden, false], [drawnOff, true], [hidden, false]] as const) {
    const after = updatePlayCopy(own, of, [SWITCH]);
    if (!after) throw new Error("a small edit made a whole new copy");
    own = after.copy;
    expect(after.change.put.length + after.change.removed.length).toBeLessThan(3);
    const said = JSON.stringify(own.model);
    for (const id of hides) expect([id, said.includes(id)]).toEqual([id, false]);
    // The copy is changed in place, and a guest's page has a record set of its own.
    const both = [walker(of), walker({ ...own.model, elements: { ...own.model.elements } })];
    const dark = () => both.map((one) => light(one.lamps.filter(({ elementId }) => elementId && one.run.isRunning(elementId) === false)));
    const [members, guests] = dark();
    expect(guests).toEqual(members);
    if (startsDark) expect(guests?.length).toBeGreaterThan(0);
    for (const { play } of both) expect(play.use(PANEL, "ckt_1")).toBe(true);
    expect(dark()[1]).toEqual(dark()[0]);
    expect(dark()[1]?.length).toBeGreaterThanOrEqual(LIGHTS.length);
    for (const { play } of both) expect([play.use(PANEL, "ckt_1"), play.use(PANEL, "ckt_3")]).toEqual([true, true]);
    expect(dark()[1]).toEqual(dark()[0]);
    expect(dark()[1]?.length).toBeGreaterThan(members?.length === 0 ? 0 : 3);
  }
});

test("an edit to a circuit reaches a guest who is already in", () => {
  const link = model.elements["showcase-power-circuit-1"];
  if (link?.kind !== "service_link") throw new Error("no circuit 1");
  const moved = { ...part("showcase-power-light-4"), served: {} };
  const next = withElements(model, { ...link, members: link.members.filter((m) => m.elementId !== moved.id) }, moved);
  const after = updatePlayCopy(playCopy(model, ROOM), next, [link.id, moved.id]);
  if (!after) throw new Error("a small edit made a whole new copy");
  const guest = walker(after.copy.model);
  guest.play.use(PANEL, "ckt_1");
  expect(guest.dark()).toEqual(LIGHTS.slice(0, 3));
  // Two circuits' worth of answers, never the building's.
  expect(after.change.put.length + after.change.removed.length).toBeLessThan(6);
});

describe("a view that is dark by its template", () => {
  const DARK: ViewAtmosphere = { lightingPreset: "night", darkness: 0.9, fog: { visibilityMm: 9000, color: "#223344" }, flicker: 0.4, flashlight: { on: true, reachMm: 9000 } };
  const from = () => {
    const view = model.elements[ROOM];
    if (view?.kind !== "view") throw new Error("no view");
    const { atmosphere: _, ...props } = view.props ?? {};
    const template = { id: "dark-template", kind: "view_template", version: 1, authoredRev: {}, name: "Dark", locks: ["visual_style"], props: { atmosphere: DARK } } as unknown as BimElement;
    return { template, of: withElements(model, template, { ...view, props: { ...props, viewTemplateId: "dark-template" } } as BimElement) };
  };
  const light = (of: ModelState) => {
    const view = of.elements[ROOM];
    return view?.kind === "view" ? atmosphereStateFromView(resolveViewProps(of.elements, view).props.atmosphere) : null;
  };

  test("is as dark for a guest, who never gets the template", () => {
    const { of } = from();
    const own = playCopy(of, ROOM).model;
    expect(light(own)).toMatchObject({ darkness: 0.9, flicker: 0.4, preset: "night", fog: DARK.fog, flashlight: DARK.flashlight });
    expect(light(own)).toEqual(light(of));
    expect(JSON.stringify(own)).not.toContain("dark-template");
  });

  test("goes along with an edit to the template", () => {
    const { of, template } = from();
    const next = withElements(of, { ...template, props: { atmosphere: { ...DARK, darkness: 0.2 } } } as unknown as BimElement);
    const after = updatePlayCopy(playCopy(of, ROOM), next, ["dark-template"]);
    // Nothing else of theirs is another one, so they hear of the view alone.
    expect(after?.change).toMatchObject({ put: [{ id: ROOM }], removed: [] });
    for (const { model: own } of [after?.copy, playCopy(next, ROOM)].flatMap((one) => one ?? [])) expect(light(own)).toMatchObject({ darkness: 0.2 });
  });
});

test("a lamp shaped by a file of the project's shines as a plain one, and the host is told", () => {
  const iesText = BUILTIN_IES_PROFILES.troffer_2x4_led.iesText;
  const [catalog] = elementsOfKind(model.elements, "service_catalog");
  const record = { ...catalog, id: "ies-lobby", entry: { type: "photometric_profile", name: "Lobby custom", iesText } } as unknown as BimElement;
  const of = withElements(model, record, { ...part(LIGHTS[0] ?? ""), values: { ...part(LIGHTS[0] ?? "").values, "electrical.photometric_profile": "Lobby custom" } });
  const own = playCopy(of, ROOM);
  const [full, plain] = [of, own.model].map((m) => lampsOf(m).find((lamp) => lamp.id === LIGHTS[0]));
  expect(full).toMatchObject({ shapeFromFile: true });
  expect(full?.photometricDistribution).toBeDefined();
  const { photometricDistribution: _, candelaCurve: __, shapeFromFile: ___, ...rest } = full ?? {};
  expect(plain).toEqual(rest);
  expect(own.leftOut.lamps).toBe(1);
  expect(JSON.stringify(own.model)).not.toMatch(/Lobby custom|TILT=|ies-lobby/);
  // It is told again when the file goes.
  const after = updatePlayCopy(own, withElements(of, part(LIGHTS[0] ?? "")), [LIGHTS[0] ?? ""]);
  expect(after?.copy.leftOut.lamps).toBe(0);
});

test("the answers hold no name, note, description or circuit id of the project's", () => {
  const MARK = "ZQMARK";
  // Only words nothing is decided by, so every answer is still there. `emergency` in a circuit's note is one that decides.
  const named = (el: BimElement): BimElement => {
    if (el.kind === "service_link") return { ...el, description: `${el.description ?? ""} ${MARK}` };
    if (el.kind === "part") return { ...el, mark: `${el.mark ?? ""} ${MARK}`, values: { ...el.values, ...("panel_name" in el.values ? { panel_name: MARK } : {}), note: MARK } };
    if (el.kind === "part_type") return { ...el, definition: { ...el.definition, familyName: `${el.definition.familyName} ${MARK}`, typeName: `${el.definition.typeName} ${MARK}` } };
    return "name" in el ? ({ ...el, name: MARK } as BimElement) : el;
  };
  let text = JSON.stringify(Object.fromEntries(elementValues(model.elements).map((el) => [el.id, named(el)])));
  // A script can call a circuit anything ("ckt-payroll-office"), and no guest gets the record itself.
  const links = elementsOfKind(model.elements, "service_link").map((el) => el.id);
  for (const id of links) text = text.replaceAll(JSON.stringify(id), JSON.stringify(`${id}-ZQLINK`));
  const of = { ...model, elements: JSON.parse(text) as ModelState["elements"] };
  const own = playCopy(of, ROOM).model;
  expect(links.length).toBeGreaterThan(10);
  expect(JSON.stringify(own)).not.toContain("ZQLINK");
  // Both still call a breaker the same thing, and it does the same.
  const [member, guest] = [walker(of), walker(own)];
  expect([...guest.uses.ids()].length).toBeGreaterThan(3);
  for (const id of new Set([...[...member.uses.ids()].filter(inRoom), ...guest.uses.ids()])) expect([id, guest.uses.usesOf(id).map((use) => use.id)]).toEqual([id, member.uses.usesOf(id).map((use) => use.id)]);
  for (const { play } of [member, guest]) play.use(PANEL, "ckt_1");
  expect(guest.dark()).toEqual(member.dark());
  expect(guest.dark().length).toBeGreaterThan(0);
  const theirs = answers(own);
  expect(theirs.length).toBe(answers(copy.model).length);
  expect(theirs.length).toBeGreaterThan(20);
  expect(theirs.filter((el) => JSON.stringify(el).includes(MARK)).map((el) => JSON.stringify(el).slice(0, 300))).toEqual([]);
});

test("an old name for a breaker in a saved game and a light goes no further, and changes nothing for a guest that it doesn't for a member", () => {
  const CIRCUIT = "ckt-ZQOLD";
  // A plain panel: its breakers are called by their place.
  const plain = walker(model);
  const lit = new Set(lampsOf(model).map((lamp) => lamp.elementId));
  const link = elementsOfKind(model.elements, "service_link").find((el) => el.source && plain.uses.usesOf(el.source.elementId).some((use) => use.id === `way:${el.source?.positions?.[0]}`) && el.members.some((m) => lit.has(m.elementId)));
  const panel = link?.source?.elementId;
  const place = `way:${link?.source?.positions?.[0]}`;
  if (!link || !panel) throw new Error("no plain panel with lights on it");
  const old = `electrical:way:${CIRCUIT}`;
  const renamed = JSON.parse(JSON.stringify(model.elements).replaceAll(JSON.stringify(link.id), JSON.stringify(CIRCUIT))) as ModelState["elements"];
  const view = renamed[ROOM];
  if (view?.kind !== "view") throw new Error("no view");
  const game: WalkGame = {
    version: 1, title: "Lights", bindings: { parts: { panel }, places: { here: { x: 61_000, y: 443_000 } } }, roles: [{ id: "one", name: "One", start: "here" }],
    rules: [{ id: "old", when: [{ kind: "timer", seconds: 1 }], do: [{ kind: "set", part: "panel", interaction: old, state: "Off" }] }, { id: "now", when: [{ kind: "timer", seconds: 3 }], do: [{ kind: "set", part: "panel", interaction: place, state: "Off" }] }],
  };
  const light = part("showcase-power-light-5");
  // That panel is in another room, so this view shows the whole building.
  const of = withElements({ ...model, elements: renamed }, { ...view, props: { ...view.props, cropBox3d: undefined, cropView: false, level: undefined, levelElevationMm: undefined, walkGame: game } }, { ...light, values: { ...light.values, "use.follows": `${panel}#${old}` } });
  const theirs = playCopy(of, ROOM).model;
  // The id is in what somebody typed, and nowhere else.
  expect(elementValues(theirs.elements).filter((el) => JSON.stringify(el).includes("ZQOLD")).map((el) => el.id).sort()).toEqual([light.id, ROOM].sort());
  const [member, guest] = [walker(of), walker(theirs)];
  for (const { play, run, dark, uses } of [member, guest]) {
    // It isn't there, in words, and the light is as it was without the setting.
    expect(play.send(panel, old, "Off")).toBe(`it has no "${old}" that can be used while walking`);
    expect([dark(), run.isRunning(light.id)]).toEqual([[], true]);
    expect(uses.usesOf(panel).map((use) => use.id)).toContain(place);
    expect(play.send(panel, place, "Off")).toBeNull();
    expect(dark().length).toBeGreaterThan(0);
  }
  expect(guest.dark()).toEqual(member.dark());
  for (const { modelId, elements } of [of, theirs]) {
    const said = withModelPacks(modelId, () => effectLinksOf(elements)).graph.unstated.filter((text) => text.includes(old));
    expect(said).toEqual([expect.stringMatching(/which has nothing by that name or number/)]);
    // The game plays on: the rule with the old name does nothing, and the one with the new name works.
    const { log } = withModelPacks(modelId, () => simulateWalkGame(game, elements, { maxSeconds: 6 }));
    expect(log.filter((entry) => entry.type === "state").map((entry) => [entry.atSeconds >= 3, entry.partId, entry.interaction, entry.state])).toEqual([[true, panel, place, "Off"]]);
  }
}, 120_000);
