import { AvatarGait, avatarOf, exampleFoldingLeaves, materialOf, partBodyPoses, partPoser, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures, PARTS_BEHAVIORS_FEATURE, type AvatarStep, type PartAvatar, type PartTypeDefinition } from "../src";

const leaves = exampleFoldingLeaves();
const LOOK = { name: "gaze", label: "Gaze", kind: "angle" as const, min: -30, max: 40, default: 0 };
const worn = (avatar: PartAvatar, on: PartTypeDefinition = leaves): PartTypeDefinition => ({ ...on, behaviors: [{ kind: "avatar", ...avatar }] });
const flap: PartAvatar = {
  motions: [
    { when: "still", poses: [{ values: { fold_q: 0 } }] },
    { when: "walk", strideMm: 1000, poses: [{ values: { fold_q: 0.2 } }, { values: { fold_q: 0.6 } }] },
    { when: "air", seconds: 1, poses: [{ values: { fold_q: 1 } }] },
  ],
};
const STILL: AvatarStep = { seconds: 1 / 60, movedMm: 0, crouched: false, airborne: false, reach: 0, lookDeg: 0 };

function gaitOf(def: PartTypeDefinition) {
  const avatar = avatarOf(def);
  if (!avatar) throw new Error("not an avatar");
  const gait = new AvatarGait(def, avatar);
  return (step: Partial<AvatarStep>, frames = 1) => {
    let values = gait.step({ ...STILL, ...step });
    for (let i = 1; i < frames; i++) values = gait.step({ ...STILL, ...step });
    return values;
  };
}

describe("a part type people can wear", () => {
  it("stores an avatar, asks a peer to read it, and keeps fields a newer version added", () => {
    const def = worn({ ...flap, eyeHeightMm: 1500, voice: "deep" } as PartAvatar);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeDefinitionSchema.parse(def).behaviors).toEqual(def.behaviors);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_BEHAVIORS_FEATURE);
    expect(partTypeProtocolFeatures(leaves)).not.toContain(PARTS_BEHAVIORS_FEATURE);
  });

  it("needs no motions: the part glides", () => {
    expect(partTypeIssues(worn({}))).toEqual([]);
    expect(gaitOf(worn({}))({ movedMm: 50 }, 30)).toEqual({});
  });

  it.each([
    ["a value the part can't hold", { motions: [{ when: "walk", poses: [{ name: "Wide", values: { fold_q: 4 } }] }] }, /Wide/],
    ["a parameter that redraws a body", { motions: [{ when: "walk", poses: [{ values: { leaf_width: 5 } }] }] }, /leaf_width/],
    ["one motion twice", { motions: [{ when: "walk", poses: [{ values: { fold_q: 0 } }] }, { when: "walk", poses: [{ values: { fold_q: 1 } }] }] }, /two motions/],
    ["a look that isn't an angle", { look: "fold_q" }, /fold_q/],
    ["a look the part doesn't have", { look: "neck" }, /neck/],
  ])("refuses %s", (_why, avatar, message) => {
    expect(partTypeIssues(worn(avatar)).map((i) => i.message).join("\n")).toMatch(message);
  });

  it("refuses an avatar with no modeled shape, and one with more in it than a frame can draw", () => {
    const { model: _model, ...flat } = leaves;
    expect(partTypeIssues(worn({}, flat)).map((i) => i.message).join("\n")).toMatch(/modeled shape/);
    const many = { motions: [{ when: "walk", poses: Array.from({ length: 17 }, () => ({ values: { fold_q: 0 } })) }] };
    expect(partTypeDefinitionSchema.safeParse(worn(many)).success).toBe(false);
    expect(partTypeDefinitionSchema.safeParse(worn({ eyeHeightMm: 40 })).success).toBe(false);
  });
});

describe("AvatarGait", () => {
  it("stands, walks by distance covered, and flies, easing from one to the next", () => {
    const step = gaitOf(worn(flap));
    expect(step({}, 60).fold_q).toBeCloseTo(0, 3);
    const first = Number(step({ movedMm: 30 }).fold_q);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.2);
    // A full stride goes round both poses, and never past either.
    const seen = Array.from({ length: 120 }, () => Number(step({ movedMm: 30 }).fold_q)).slice(60);
    expect(Math.min(...seen)).toBeCloseTo(0.2, 1);
    expect(Math.max(...seen)).toBeCloseTo(0.6, 1);
    expect(Math.max(...seen)).toBeLessThanOrEqual(0.6);
    expect(step({ airborne: true, movedMm: 30 }, 90).fold_q).toBeCloseTo(1, 3);
    expect(step({}, 90).fold_q).toBeCloseTo(0, 3);
  });

  it("puts out what `use` names over any other motion, as far as the reach has gone, and takes it back", () => {
    const step = gaitOf(worn({ motions: [{ when: "walk", strideMm: 1000, poses: [{ values: { fold_q: 0.2 } }] }, { when: "use", poses: [{ values: { fold_q: 1 } }] }] }));
    expect(step({ movedMm: 30 }, 90).fold_q).toBeCloseTo(0.2, 3);
    expect(step({ movedMm: 30, reach: 0.5 }).fold_q).toBeCloseTo(0.6, 3);
    expect(step({ movedMm: 30, reach: 1 }).fold_q).toBe(1);
    expect(step({ movedMm: 30 }).fold_q).toBeCloseTo(0.2, 3);
  });

  it("looks where its wearer looks, as far as the joint goes", () => {
    const step = gaitOf(worn({ look: "gaze" }, { ...leaves, instanceParams: [...leaves.instanceParams, LOOK] }));
    expect(step({ lookDeg: 12 }).gaze).toBe(12);
    expect(step({ lookDeg: 80 }).gaze).toBe(40);
  });
});

it("poses a part again and again exactly as the model would draw it", () => {
  const pose = partPoser(leaves);
  for (const fold_q of [0, 0.35, 1, 0.35]) expect(pose?.({ fold_q })).toEqual(partBodyPoses(leaves, { fold_q }));
  // Out of reach: the caller keeps the pose it had.
  expect(pose?.({ fold_q: 0.5 })).not.toBeNull();
});

it("reads #rrggbb as a plain colour, and nothing else that looks like one", () => {
  expect(materialOf("#FFD21f")).toMatchObject({ id: "#ffd21f", color: "#ffd21f" });
  expect(materialOf("#ffd21f")).toBe(materialOf("#FFD21F"));
  for (const ref of ["#fff", "#gggggg", "ffd21f", "#ffd21f; url(x)"]) expect(materialOf(ref)).toBeNull();
});
