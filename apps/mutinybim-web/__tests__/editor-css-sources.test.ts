import { readdirSync } from "node:fs";
import path from "node:path";
import { hostedEditorInputs } from "../src/editor-inputs";

/**
 * The editor page's stylesheet only has the Tailwind classes of the files it is told about. A client
 * component left out still renders, but without its layout classes (the Ask AI panel lost its place and
 * width that way when it moved out of entry.tsx).
 */
test("every client component is a source of the hosted editor's stylesheet", () => {
  const client = path.resolve(__dirname, "../client");
  const components = readdirSync(client).filter((name) => name.endsWith(".tsx")).sort();
  const listed = hostedEditorInputs.cssSources.map((file) => path.basename(file)).sort();
  expect(listed).toEqual(components);
});
