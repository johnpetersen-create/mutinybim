/**
 * @jest-environment node
 *
 * "Draft line" reads as the verb, but "draft" also matches electrical one-line
 * and line-of-sight entries, which buried `drafting.line` in fifth place.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src";

describe("reference-finds-drafting-line", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each(["draft line", "Draft line", "draft a line"])('"%s" leads with drafting.line', (query) => {
    expect(searchReference(query)[0]?.name).toBe("drafting.line");
  });
});
