// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { z } from "zod";
import { avatarOf, behaviorReader, driveOf, exampleFoldingLeaves, PART_BEHAVIOR_POINT, partBehaviorRowProblems, partTypeDefinitionSchema, partTypeIssues, type PartBehavior, type PartBehaviorRow, type PartTypeDefinition } from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

const RADIO: PartBehaviorRow<{ station: string; param?: string | undefined }> = {
  kind: "zzfun.radio", label: "What it plays", schema: z.looseObject({ station: z.string().min(1), param: z.string().optional() }),
  issues: ({ param }, part) => (param !== undefined && part.redraws(param) ? [{ field: "param", message: `${param} changes its shape` }] : []),
};
const SET = PackSet.create([definePack({ id: "zzfun", name: "Fun (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(PART_BEHAVIOR_POINT, [RADIO])])]);
const radioOf = behaviorReader(RADIO);
const DRIVE = { kind: "drive", name: "Cart", seat: { x: 0, y: 0, z: 900 }, topSpeedMmPerSec: 2000, accelerationMmPerSec2: 1500, turnDegPerSec: 60 };
const doing = (...behaviors: PartBehavior[]): PartTypeDefinition => ({ ...exampleFoldingLeaves(), behaviors });
const said = (def: PartTypeDefinition) => partTypeIssues(def).map(({ field, message }) => `${field}: ${message}`);

it("lets an add-on say what a part does with one row, beside the built-in ones", () => {
  const def = doing(DRIVE, { kind: "zzfun.radio", station: "A", volume: 3 });
  expect(partTypeDefinitionSchema.parse(def).behaviors).toEqual(def.behaviors);
  withPackSet(SET, () => {
    expect(said(def)).toEqual([]);
    expect(said(doing({ kind: "zzfun.radio", station: "" }))).toEqual([expect.stringMatching(/^behaviors\.zzfun\.radio\.station: What it plays: /)]);
  });
  expect(radioOf(def)).toMatchObject({ station: "A" });
  // Asked every frame, so it is read once.
  expect(radioOf(def)).toBe(radioOf(def));
  expect(driveOf(def)).toMatchObject({ name: "Cart" });
  expect(avatarOf(def)).toBeNull();
});

it("keeps a behaviour whose add-on isn't on, and refuses a built-in one that can't be read or is said twice", () => {
  expect(said(doing({ kind: "zzfun.radio", station: "" }))).toEqual([]);
  const { success, error } = partTypeDefinitionSchema.safeParse(doing({ ...DRIVE, topSpeedMmPerSec: "fast" }));
  expect(success).toBe(false);
  expect(error?.issues[0]?.path).toEqual(["behaviors", 0, "topSpeedMmPerSec"]);
  expect(partTypeDefinitionSchema.safeParse(doing({ kind: "Not A Kind" })).success).toBe(false);
  expect(said(doing(DRIVE, DRIVE))).toEqual([expect.stringMatching(/twice/)]);
});

it("says what is wrong with a row", () => {
  expect(partBehaviorRowProblems([RADIO])).toEqual([]);
  expect(partBehaviorRowProblems([{ ...RADIO, label: " " }])).toEqual([expect.stringMatching(/no label/)]);
});
