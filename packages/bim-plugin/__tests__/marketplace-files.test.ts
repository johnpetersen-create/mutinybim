/**
 * @jest-environment node
 *
 * The three marketplace files at the repository root let people install this
 * package as a plugin: `.claude-plugin/marketplace.json` (Claude Code),
 * `.agents/plugins/marketplace.json` (Codex) and
 * `.cursor-plugin/marketplace.json` (Cursor). They are written by hand, so
 * these tests hold them to the package they point at.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_PACK_ID, bimPack, renderMcpJson } from "../src";

const REPO = join(__dirname, "../../..");
const json = (path: string) => JSON.parse(readFileSync(join(REPO, path), "utf8"));

const pluginName: string = json("packages/bim-plugin/plugin.json").name;
const coreSkill = bimPack(CORE_PACK_ID)?.skill;
const coreServerUrl = renderMcpJson().mcpServers.mutinybim?.url;

describe("marketplace files", () => {
  it("each lists this plugin once, under the package's own name", () => {
    for (const path of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json", ".cursor-plugin/marketplace.json"]) {
      const file = json(path) as { name: string; plugins: { name: string }[] };
      expect({ path, name: file.name, plugins: file.plugins.map((p) => p.name) }).toEqual({ path, name: "mutinybim", plugins: [pluginName] });
    }
  });

  it("Codex and Cursor find the same package through their respective manifests", () => {
    const codex: string = json(".agents/plugins/marketplace.json").plugins[0].source.path;
    const cursor: string = json(".cursor-plugin/marketplace.json").plugins[0].source;
    expect(json(join(codex, "plugin.json")).name).toBe(pluginName);
    expect(json(join(cursor, ".cursor-plugin/plugin.json")).name).toBe(pluginName);
    for (const source of [codex, cursor]) expect(json(join(source, "mcp.json"))).toEqual(renderMcpJson());
  });

  it("Claude Code installs the core skill alone and connects to the core server", () => {
    // Claude Code does not read the package's root mcp.json, so the entry names the server itself.
    const [entry] = json(".claude-plugin/marketplace.json").plugins;
    // The source has no plugin manifest or skills/ folder. Claude must use
    // the entry itself as its manifest and read SKILL.md at the plugin root.
    expect(entry).not.toHaveProperty("displayName");
    expect(entry).toMatchObject({ strict: false, skills: ["./"] });
    expect(entry.source).toBe(`./packages/bim-plugin/skills/${coreSkill}`);
    expect(existsSync(join(REPO, entry.source, "SKILL.md"))).toBe(true);
    expect(entry.mcpServers).toEqual({ mutinybim: { type: "http", url: coreServerUrl } });
  });
});
