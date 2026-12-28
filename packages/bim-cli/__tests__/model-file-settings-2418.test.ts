/**
 * @jest-environment node
 *
 * #2418: a model file saved and reopened three times holds the same settings
 * as written: add-on pins flat with the fields a newer writer added, and
 * settings keys from a newer release kept.
 */
import { DEFAULT_SETTINGS, readModelSettings, type ModelState } from "@permitzip/bim-kernel";
import { modelFileText, parseModelFile } from "../src/model-file";

const digest = `sha256:${"a".repeat(64)}`;
const stored = {
  ...DEFAULT_SETTINGS,
  futureSetting: { keep: true },
  packs: [
    { id: "acme", version: "1.2.0", digest, tier: "data", catalogue: "https://packages.example.com" },
    { id: "odd", version: "2.0.0", tier: "isolate", digest: "blake3:abcdef0123456789" },
  ],
};

describe("model file settings round trip (#2418)", () => {
  it("three saves and reopens keep the stored settings unchanged", () => {
    const text0 = `${JSON.stringify({ modelId: "m", revision: 0, elements: {}, connections: [], settings: stored }, null, 2)}\n`;
    const first = parseModelFile(text0, "m.model.json");
    expect(first.settings).toEqual(readModelSettings(stored));
    let text = text0;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const model: ModelState = parseModelFile(text, "m.model.json");
      expect(model.settings).toEqual(first.settings);
      text = modelFileText(model);
      expect((JSON.parse(text) as { settings: unknown }).settings).toEqual(stored);
    }
    expect(text).toBe(text0);
  });

  it("a file a plain save already nested is written flat again", () => {
    const nested = {
      ...stored,
      packs: [
        { id: "acme", version: "1.2.0", digest, tier: "data", extensions: { extensions: { catalogue: "https://packages.example.com" } } },
        { id: "odd", version: "2.0.0", tier: "isolate", extensions: { extensions: { extensions: { digest: "blake3:abcdef0123456789" } } } },
      ],
    };
    const text = modelFileText(parseModelFile(JSON.stringify({ modelId: "m", revision: 0, elements: {}, connections: [], settings: nested }), "m.model.json"));
    expect((JSON.parse(text) as { settings: unknown }).settings).toEqual(stored);
  });
});
