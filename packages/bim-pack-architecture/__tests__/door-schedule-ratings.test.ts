// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ARCHITECTURE_FIELD_PROVIDER, ratingHours } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const RATING = ARCHITECTURE_FIELD_PROVIDER.fields?.find((f) => f.path === "fire_rating");

/** A wall with one door per typed rating, marked D1, D2, ... in order. */
function doors(ratings: readonly (string | undefined)[]): ModelState {
  let head: ModelState = { modelId: "doors", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const ok = (command: object) => {
    const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `k-${head.revision}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-28T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    head = d.model;
  };
  ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } }, size: { heightMm: 9 * FT, thicknessMm: 150 } });
  ratings.forEach((rating, i) => ok({ type: "create_hosted", elementId: `d${i + 1}`, kind: "opening", openingType: "door", mark: `D${i + 1}`, hostId: "w", s: (3 + i * 5) * FT, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT }, ...(rating === undefined ? {} : { values: { "arch.fire_rating": rating } }) }));
  return head;
}

/** The RATING cell the door schedule prints for each door. */
function printed(ratings: readonly (string | undefined)[]): unknown[] {
  const { elements } = doors(ratings);
  return ratings.map((_, i) => RATING?.read?.(elements[`d${i + 1}`]!, { elements } as never) ?? null);
}

describe("door schedule RATING column (#1775)", () => {
  it("reads a rating typed the way the schedule prints it", () => {
    expect(RATING?.read).toBeDefined();
    expect(printed(["44 3/4 min", "44.99 min", "29 min"])).toEqual(["44.75-minute", "44.99-minute", "29-minute"]);
    expect(printed(["60 min", "1 h", "1-hour", "2-hour", "90-minute", "1 1/2 hr", "3/4 hr", "1-1/2 hr", "45 min"]))
      .toEqual(["1-hour", "1-hour", "1-hour", "2-hour", "1.5-hour", "1.5-hour", "45-minute", "1.5-hour", "45-minute"]);
  });

  it("prints the typed text, marked, when it can't be read or is above the highest rating", () => {
    expect(printed(["90", "rated", "1-1/0 hr"])).toEqual(["90 (not read)", "rated (not read)", "1-1/0 hr (not read)"]);
  });

  it("keeps a door with no rating, or one marked not rated, blank", () => {
    expect(printed([undefined, "", "NR", "non-rated", "0 min"])).toEqual([null, null, null, null, null]);
  });

  it("requires a unit on a large number and preserves longer explicit durations", () => {
    expect(printed(["90", "90 min", "5 hours", "300 min"])).toEqual(["90 (not read)", "1.5-hour", "5-hour", "5-hour"]);
    expect(["90", "90 min", "5 hours", "300 min"].map(ratingHours)).toEqual([null, 1.5, 5, 5]);
  });

  it("still reads a bare small number as hours", () => {
    expect(printed(["2"])).toEqual(["2-hour"]);
    expect(["1-hour", "90-minute", "1 1/2 hr", "3/4 hr", "2", "rated", "1-1/0 hr"].map(ratingHours)).toEqual([1, 1.5, 1.5, 0.75, 2, null, null]);
  });
});
