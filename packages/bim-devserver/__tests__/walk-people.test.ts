/** @jest-environment node */
/** Who this computer's server offers to whoever walks: the list, one of them, and the file they are drawn from. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import { listOf, offered, smallFigure } from "../../bim-script/__tests__/support/small-figure";
import { startEphemeralServer } from "./start-ephemeral-server";
import { sendWalkPeople, WALK_PEOPLE_ROUTE } from "../src/walk-people";

it("says who there are, and sends one's part type and file, or that nobody has that name", async () => {
  const reed = smallFigure(1700);
  const figures = new OfferedFigures([{ ...listOf(offered("firm.reed", reed)), everyday: ["firm.reed"] }], { get: async () => reed.bytes });
  const server = createServer((req, res) => void sendWalkPeople(figures, res, new URL(req.url ?? "/", "http://127.0.0.1")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const get = (query = "") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${WALK_PEOPLE_ROUTE}${query}`);
  try {
    expect(await (await get()).json()).toEqual({ everyday: ["firm.reed"], figures: [{ id: "firm.reed", name: "Someone called firm.reed" }] });
    expect(await (await get("?id=firm.reed")).json()).toMatchObject({ definition: { familyName: "Someone called firm.reed" } });
    expect(new Uint8Array(await (await get("?id=firm.reed&file=1")).arrayBuffer())).toEqual(reed.bytes);
    expect(await (await get("?id=firm.nobody")).json()).toEqual({ definition: null });
    expect((await get("?id=firm.nobody&file=1")).status).toBe(404);
  } finally {
    server.close();
  }
});

it("has the people who come with MutinyBIM when it runs as npm run demo starts it", async () => {
  const server = await startEphemeralServer("blank");
  try {
    const answer = await (await fetch(`${server.origin}${WALK_PEOPLE_ROUTE}`)).json() as { everyday: string[]; figures: { id: string }[] };
    expect(answer.everyday).toEqual(["people.construction-woman", "people.construction-man", "people.vest-man"]);
    expect(answer.figures.map(({ id }) => id)).toEqual(expect.arrayContaining(answer.everyday));
  } finally {
    await server.stop();
  }
});
