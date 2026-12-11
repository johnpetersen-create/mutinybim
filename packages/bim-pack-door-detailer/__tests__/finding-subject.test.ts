/**
 * Accepting one door-model failure never covers a different one on the same door (#877 review): the finding's subject
 * names the set, the opening model and the broken properties, and it is part of the finding id.
 */
import { findingId } from "@permitzip/bim-lint";
import type { ModelVerdict } from "../src/check-door";
import type { State, Violation } from "../src/explore";
import { modelSubject } from "../src/rules/finding";

const v = (property: string): Violation<State> => ({ property, trace: [] }) as unknown as Violation<State>;
const verdict = { opening: "STR-1" } as unknown as ModelVerdict;
const id = (own: readonly Violation<State>[]) => findingId("door_detailer.egress_model", ["D-1"], [], modelSubject("HW-1", verdict, own));

describe("door-model finding subject", () => {
  it("a different broken property gives a different finding id", () => {
    expect(id([v("AuthorizedRelease")])).not.toBe(id([v("NoFalseForcedDoorAlarm")]));
  });

  it("the same properties in any order, or repeated, give the same id", () => {
    expect(id([v("B"), v("A"), v("A")])).toBe(id([v("A"), v("B")]));
  });

  it("names the set and the opening model", () => {
    expect(modelSubject("HW-1", verdict, [v("B"), v("A")])).toBe("HW-1/STR-1:A,B");
    expect(modelSubject("HW-2", verdict, [v("A")])).not.toBe(modelSubject("HW-1", verdict, [v("A")]));
  });
});
