/** @jest-environment node */
import { hostedHrefFor } from "../client/saved-version-links";

const share = { kind: "saved_version_share", modelRef: "sample-workshop", versionId: "tuesday", revision: 3 } as const;

test("only the owner of the open model gets the saved version share page", () => {
  const fallback = jest.fn(() => "/elsewhere");
  expect(hostedHrefFor(fallback, "sample-workshop", "owner")(share)).toBe("/models/sample-workshop/saved-versions/tuesday/3/share");
  expect(hostedHrefFor(fallback, "sample-workshop", "edit")(share)).toBeNull();
  expect(hostedHrefFor(fallback, "sample-workshop", "view")(share)).toBeNull();
  expect(hostedHrefFor(fallback, "another-model", "owner")(share)).toBeNull();
  expect(hostedHrefFor(fallback, "sample-workshop", "owner")({ ...share, versionId: "../x" })).toBeNull();
  expect(hostedHrefFor(fallback, "sample-workshop", "owner")({ ...share, revision: -1 })).toBeNull();
  expect(fallback).not.toHaveBeenCalled();
  expect(hostedHrefFor(fallback, "sample-workshop", "owner")({ kind: "price_books" })).toBe("/elsewhere");
});
