/** @jest-environment node */
import { searchReference } from "../src";

it.each([
  ["plan notes", "documents.keynoteList"],
  ["plan note schedule", "documents.keynoteList"],
  ["edit plan note schedule", "documents.updateKeynoteList"],
  ["update the plan notes and schedule", "documents.updateKeynoteList"],
  ["plan note tag", "documents.keynoteTag"],
  ["edit schedule", "documents.editScheduleCells"],
])("finds the right sheet operation for %s", (query, expected) => {
  expect(searchReference(query, 1)[0]?.name).toBe(expected);
});
