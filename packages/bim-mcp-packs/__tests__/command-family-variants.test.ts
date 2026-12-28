/** @jest-environment node */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { withBimToolAnnotations } from "@permitzip/bim-mcp-packs";
import { commandFamily, describeFamily, familyVariants } from "../src/parts/describe-commands";
import { withElementIdAlias } from "../src/parts/vocabulary";

const line = z.object({ shape: z.literal("line"), length: z.number() });
const circle = z.object({ shape: z.literal("circle"), radius: z.number() });

it.each([
  ["discriminated", z.discriminatedUnion("shape", [line, circle])],
  ["plain", z.union([line, circle])],
])("lists the variants of a %s union in order and describes one", (kind, schema) => {
  const family = commandFamily<unknown>({ tool: `test_draw_${kind}`, field: "items", label: "Shapes", schema, discriminator: "shape" });
  expect(familyVariants(family)).toEqual(["line", "circle"]);
  expect(describeFamily(family)).toMatchObject({ shape: ["line", "circle"] });
  expect(describeFamily(family, "circle")).toMatchObject({ shape: "circle", schema: { properties: { radius: { type: "number" } } } });
  expect(describeFamily(family, "arc")).toContain("It has: line, circle.");
});

it("describes the whole schema of a family without variants", () => {
  const family = commandFamily<unknown>({ tool: "test_draw_line", field: "item", label: "A line", schema: line });
  expect(familyVariants(family)).toEqual([]);
  expect(describeFamily(family)).toMatchObject({ schema: { properties: { length: { type: "number" } } } });
});

it.each([withElementIdAlias, withBimToolAnnotations])("$name leaves the server's other members working", (wrap) => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  const wrapped = wrap(server);
  expect(wrapped.server).toBe(server.server);
  const { isConnected } = wrapped;
  expect(isConnected()).toBe(false);
});
