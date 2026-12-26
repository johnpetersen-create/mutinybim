/**
 * @jest-environment node
 *
 * bim_save_firm_part keeps what was drawn on a part, and leaves the project's
 * picture files behind, in the words every library save uses.
 */
import { exampleRooftopUnit, paintPart, partTypeDefinitionSchema, setPartMeshProvider, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerBimCutSheetTools } from "../src/library/cut-sheet";
import type { CutSheetToolsHost } from "../src/library/capabilities";

afterAll(() => setPartMeshProvider(null));

it("saves a painted part without its picture file, and says it stayed", async () => {
  type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[] }>;
  const tools = new Map<string, Handler>();
  const server = { registerTool: (name: string, _config: unknown, handler: Handler) => { tools.set(name, handler); } } as unknown as McpServer;
  const save = jest.fn(async (_definition: PartTypeDefinition, _person: string) => ({ status: "added", modelId: "unit", revision: 1 }));
  registerBimCutSheetTools(server, { readCutSheet: jest.fn(), firmParts: async () => ({ save }), signedInPerson: async () => "person" } as unknown as CutSheetToolsHost);

  const picture = { kind: "picture", picture: { fileId: "private-file", contentHash: `sha384:${"0".repeat(96)}` }, x: 0, y: 0, width: 9, height: 9 } as const;
  const drawn = { kind: "rect", x: 0, y: 0, width: 9, height: 9, fill: "#ff0000" } as const;
  const { familyName, ...definition } = partTypeDefinitionSchema.parse(paintPart(exampleRooftopUnit(), { id: "part.skin", name: "Skin", color: "#ffffff", textures: { paint: { color: { width: 64, height: 64, marks: [picture, drawn] } } } }));
  const answer = await tools.get("bim_save_firm_part")?.({ part_name: familyName, definition }, {});
  expect(answer?.content[0]?.text).toContain("Its picture stays in this project");
  const kept = JSON.stringify(save.mock.calls[0]?.[0]);
  expect(kept).toContain("#ff0000");
  expect(kept).not.toContain("private-file");
}, 60_000);
