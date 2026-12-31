/** @jest-environment node */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asElementId } from "@permitzip/bim-kernel";
import { clientProtocol } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { GUEST_LINE } from "../src/walk-contract";
import { createApp } from "../src/app";
import { available, DAY, MINUTE } from "../src/booking-times";
import { defaults, blankBrand, planPresentation } from "../src/booking-contract";
import { googleCalendar } from "../src/booking-google";
import { readLinkKeys } from "../src/linked-hosts";
import { z } from "zod";

// Use the same hosted sockets as the editor and Walk. A lobby response alone
// doesn't prove that a booked guest can participate in the project meeting.
function participant(base: string, origin: string, modelId: string, actor: string, cookie: string, session?: string) {
  const socket = new WebSocket(base.replace("http", "ws") + "/sync", session ? [GUEST_LINE, session] : [], {
    headers: { origin, cookie },
  });
  let displayed: boolean | undefined;
  let arrived = false,
    present = false,
    guestSeen = false,
    failed = false;
  socket.on("error", () => {
    failed = true;
  });
  socket.on("open", () =>
    socket.send(
      JSON.stringify({
        type: "hello",
        actor: { id: actor, name: "Test", kind: "human" },
        modelId,
        lastRevision: 0,
        protocol: clientProtocol(),
      }),
    ),
  );
  socket.on("message", (raw) => {
    const text = raw.toString();
    const type = z.looseObject({ type: z.string() }).parse(JSON.parse(text)).type;
    if (["welcome", "welcome_part", "play_copy"].includes(type)) arrived = true;
    if (type === "meeting") {
      present = true;
      if (text.includes('"kind":"estimate"')) displayed = text.includes('"labor":123400');
      if (text.includes('"name":"Sam"') && text.includes('"guest":true')) guestSeen = true;
    }
  });
  async function until(done: () => boolean) {
    for (let i = 0; i < 500 && !failed; i++) {
      if (done()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error("Timed out joining scheduled Meet");
  }
  return {
    close: () => socket.terminate(),
    async join() {
      await until(() => arrived);
      socket.send(JSON.stringify({ type: "meeting", act: { kind: "join", start: !session } }));
      await until(() => present);
    },
    seeGuest: () => until(() => guestSeen),
    share(show: boolean) {
      const estimate = show ? {
        basis: "allowances", currency: "USD", missing: 2, warnings: 0,
        rows: [{ name: "Mechanical", labor: 123400, material: 0, other: 0, unsplit: 0 }],
      } : null;
      socket.send(JSON.stringify({ type: "meeting", act: { kind: "estimate", estimate } }));
    },
    seeEstimate: (visible: boolean) => until(() => displayed === visible),
  };
}

const utc = Date.parse("2027-01-11T00:00:00Z");
const at = (hour: number) => utc + hour * 60 * MINUTE;

test("an external policy can cap the presentation or fall back to available material", () => {
  expect(planPresentation("none", "tour", "album")).toEqual({ model: "none", album: "album" });
  expect(planPresentation("tour", "none")).toEqual({ model: "none" });
  expect(planPresentation("wireframe", "tour")).toEqual({ model: "wireframe" });
  expect(planPresentation("tour", "wireframe", "album")).toEqual({ model: "wireframe", album: "album" });
  expect(planPresentation("tour", "tour")).toEqual({ model: "tour" });
});

test("boundaries, buffers, holidays, daily limit, working hours and lead time", () => {
  const rule = { ...defaults, zone: "UTC", before: 15, after: 15, limit: 1, hours: [{ day: 1, from: 540, to: 720 }] };
  const options = available(rule, utc, utc, utc + DAY, [{ start: at(10), end: at(10.5) }]);
  expect(options).toEqual([at(9), at(11), at(11.5)]);
  expect(available(rule, at(9.1), utc, utc + DAY, [])).toEqual([at(11.5)]);
  expect(available({ ...rule, off: ["2027-01-11"] }, utc, utc, utc + DAY, [])).toEqual([]);
  expect(available(rule, utc, utc, utc + DAY, [{ start: at(8), end: at(9), own: true }])).toEqual([]);
  expect(
    available({ ...rule, minutes: 60, interval: 15 }, utc, utc, utc + DAY, [{ start: at(10.25), end: at(10.75) }]),
  ).toEqual([at(9), at(11)]);
});

test("spring-forward skips nonexistent starts and fall-back keeps both real instants", () => {
  const rule = { ...defaults, notice: 0, hours: [{ day: 0, from: 60, to: 240 }] };
  const spring = Date.parse("2027-03-14T00:00Z");
  const fall = Date.parse("2027-11-07T00:00Z");
  expect(available(rule, spring, spring, spring + DAY, [])).toHaveLength(4);
  expect(available(rule, fall, fall, fall + DAY, [])).toHaveLength(8);
});

test("Google free/busy errors never become free time", async () => {
  const provider = googleCalendar(
    "https://example.test",
    async () => Response.json({ calendars: { primary: { errors: [{ reason: "notFound" }], busy: [] } } }),
    { ...process.env, MUTINYBIM_GOOGLE_CALENDAR_ID: "client", MUTINYBIM_GOOGLE_CALENDAR_SECRET: "test" },
  );
  await expect(provider!.busy("test", utc, utc + DAY)).rejects.toThrow();
});

test("hosted booking checks OAuth, organization, live revisions, double submits, lobbies and revocation", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "mutiny-booking-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    origin: "http://127.0.0.1:9991",
    dataDir,
    modelLimit: 3,
    signupOpen: true,
    providers: [],
    quote: null,
    secure: false,
  };
  const events: { location: string; summary: string }[] = [];
  const event = z.looseObject({
    id: z.string(),
    location: z.string(),
    summary: z.string(),
    attendees: z.array(z.looseObject({ email: z.string() })),
  });
  let blocked: number | null = null;
  const google = googleCalendar(
    config.origin,
    async (url, init) => {
      if (url.endsWith("/token"))
        return Response.json({
          access_token: "test",
          refresh_token: "private",
          scope:
            "https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.events.owned",
        });
      if (url.endsWith("/freeBusy"))
        return Response.json({
          calendars: {
            primary: {
              busy: blocked
                ? [{ start: new Date(blocked).toISOString(), end: new Date(blocked + MINUTE).toISOString() }]
                : [],
            },
          },
        });
      if (!url.endsWith("events?sendUpdates=all")) throw Error("Unexpected Google endpoint");
      const body = event.parse(JSON.parse(String(init?.body)));
      events.push(body);
      return Response.json({ status: "confirmed", id: body.id });
    },
    { ...process.env, MUTINYBIM_GOOGLE_CALENDAR_ID: "client", MUTINYBIM_GOOGLE_CALENDAR_SECRET: "test" },
  );
  const app = createApp(config, {
    editor: false,
    calendar: google,
    linkKeys: readLinkKeys({ ...process.env, MUTINYBIM_WEB_LINK_KEY: "x".repeat(40) }),
  });
  try {
    await app.listen();
    const a = app.server.address();
    if (!a || typeof a === "string") throw Error("No address");
    const base = "http://127.0.0.1:" + a.port;
    const send = (body: unknown, cookie = "", origin = config.origin) =>
      fetch(base + "/api/booking", {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const form = (url: string, body: Record<string, string>, cookie = "") =>
      fetch(base + url, {
        method: "POST",
        headers: { cookie, origin: config.origin },
        redirect: "manual",
        body: new URLSearchParams(body),
      });
    const signup = async (name: string) =>
      (await form("/signup", { name, email: name + "@example.test", password: "correct-horse" })).headers
        .get("set-cookie")
        ?.match(/mutinybim_session=[^;]+/)?.[0] ?? "";
    const owner = await signup("avery"),
      guest = await signup("blair");
    const user = await app.db.userByEmail("avery@example.test");
    expect(user).toBeTruthy();
    const model =
      (await form("/models", { name: "Test building", start: "blank" }, owner)).headers
        .get("location")
        ?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
    expect(model).toBeTruthy();
    const make = { action: "create", model, team: "", title: "RFP", duration: null, preview: true };
    expect((await send(make)).status).toBe(401);
    expect((await send(make, guest)).status).toBe(404);
    expect((await send(make, owner, "https://other.example")).status).toBe(403);
    expect((await send(make, owner)).status).toBe(503);
    const { redirect } = z.object({ redirect: z.url() }).parse(await (await send({ action: "connect" }, owner)).json());
    const state = new URL(redirect).searchParams.get("state");
    const callback = async (cookie: string) =>
      (
        await fetch(base + "/meet/google/callback?code=fixture&state=" + state, {
          headers: { cookie },
          redirect: "manual",
        })
      ).headers.get("location");
    expect(await callback(guest)).toContain("failed");
    expect(await callback(owner)).toContain("connected");
    expect(await callback(owner)).toContain("failed");
    await app.db.confirmEmail(user!.id, user!.email);
    await form("/organizations", { action: "create", name: "Design team" }, owner);
    const team = (await app.db.organizations.read(user!.id)).groups[0]!.id;
    const settings = {
      action: "save",
      team,
      brand: { ...blankBrand, name: "Studio" },
      schedule: { ...defaults, minutes: 15 },
    };
    expect((await send(settings, guest)).status).toBe(404);
    expect((await send(settings, owner)).status).toBe(200);
    const { id, url } = z
      .object({ id: z.uuid(), url: z.url() })
      .parse(await (await send({ ...make, team }, owner)).json());
    const key = new URL(url).hash.slice(1);
    const info = () => send({ action: "info", key }).then((r) => r.json());
    expect(await info()).toMatchObject({ brand: { name: "Studio" }, minutes: 15, revision: 0 });
    const picture = {
      image:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApWZ+wAAAABJRU5ErkJggg==",
      label: "AI concept",
      caption: "Street view",
    };
    const stage = { action: "album", model, slides: [picture, { ...picture, label: "Rendering" }] };
    expect((await send(stage, guest)).status).toBe(404);
    expect(
      (await send({ ...stage, slides: [{ ...picture, image: "data:image/png;base64,AAAA" }] }, owner)).status,
    ).toBe(400);
    expect((await send({ ...stage, slides: [...stage.slides, ...stage.slides] }, owner)).status).toBe(400);
    const { album } = z.object({ album: z.uuid() }).parse(await (await send(stage, owner)).json());
    const presentation = planPresentation("none", "tour", album);
    expect((await send({ ...make, presentation }, owner)).status).toBe(400);
    const mediaLink = z
      .object({ id: z.uuid(), url: z.url() })
      .parse(await (await send({ ...make, presentation, preview: false }, owner)).json());
    const mediaKey = new URL(mediaLink.url).hash.slice(1);
    const mediaInfo = () => send({ action: "info", key: mediaKey }).then((r) => r.json());
    const mediaScene = () => send({ action: "scene", key: mediaKey });
    const pictures = () => send({ action: "pictures", key: mediaKey });
    expect(await mediaInfo()).toMatchObject({ gallery: expect.any(String), revision: null, wireframe: false });
    expect(await (await pictures()).json()).toEqual({ slides: stage.slides });
    expect((await mediaScene()).status).toBe(404);
    expect((await send({ action: "pictures", key })).status).toBe(404);
    const update = { action: "present", id: mediaLink.id, presentation: { model: "wireframe", album } };
    expect((await send(update, guest)).status).toBe(404);
    expect((await send(update, owner)).status).toBe(200);
    expect(await mediaInfo()).toMatchObject({ revision: 0, wireframe: true });
    expect((await mediaScene()).status).toBe(200);
    expect((await send({ ...update, presentation: { model: "none" } }, owner)).status).toBe(200);
    expect((await pictures()).status).toBe(404);
    expect((await mediaScene()).status).toBe(404);
    expect((await send({ action: "revoke", id: mediaLink.id }, owner)).status).toBe(200);
    expect((await send({ action: "info", key: mediaKey })).status).toBe(404);
    const scene = () => send({ action: "scene", key });
    expect((await scene()).status).toBe(200);
    const { main } = await app.models.host(model);
    const edit = await main.sequencer.submit({
      actor: { id: user!.id, name: "Avery", kind: "human" },
      baseRevision: 0,
      idempotencyKey: "wall",
      command: {
        type: "create_element",
        elementId: asElementId("wall-1"),
        kind: "wall",
        levelId: "level-1",
        size: { thicknessMm: 200 },
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
      },
    });
    expect(edit.status).toBe("committed");
    expect(await info()).toMatchObject({ revision: 1 });
    expect(await (await scene()).text()).toContain("wall-1");
    const slots = async () =>
      z.object({ times: z.array(z.number()) }).parse(await (await send({ action: "slots", week: 0, key })).json())
        .times;
    const times = await slots();
    expect(times.length).toBeGreaterThan(1);
    blocked = times[0]!;
    const reserve = (time: number) => send({ action: "reserve", time, key, name: "Sam", email: "sam@example.test" });
    expect((await reserve(blocked)).status).toBe(409);
    const time = times[1]!;
    expect((await Promise.all([reserve(time), reserve(time)])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(events).toHaveLength(1);
    expect(await slots()).not.toContain(time);
    const ticket = new URL(events[0]!.location).hash.slice(1);
    expect((await send({ action: "lobby", key })).status).toBe(404);
    expect(await (await send({ action: "lobby", key: ticket })).json()).toMatchObject({
      start: time,
      host: null,
      minutes: 15,
    });
    expect((await send({ action: "join", key: ticket, name: "Sam" })).status).toBe(409);
    expect((await send({ action: "start", key: ticket }, owner)).status).toBe(409);
    const now = jest.spyOn(Date, "now").mockReturnValue(time);
    try {
      const join = () => send({ action: "join", key: ticket, name: "Sam" });
      expect(await (await join()).json()).toMatchObject({ error: expect.stringContaining("this appointment") });
      expect((await send({ action: "start", key: ticket }, guest)).status).toBe(404);
      expect((await send({ action: "start", key: ticket }, owner)).status).toBe(200);
      expect(await (await join()).json()).toMatchObject({ error: expect.stringContaining("entered Mutiny Meet") });
      const host = participant(base, config.origin, model, user!.id, owner);
      try {
        await host.join();
        const admitted = await join();
        expect(admitted.status).toBe(200);
        const { session } = z.object({ session: z.string() }).parse(await admitted.json());
        const visitor = participant(base, config.origin, model, "anonymous", "", session);
        try {
          await visitor.join();
          await host.seeGuest();
          host.share(true);
          await visitor.seeEstimate(true);
          host.share(false);
          await visitor.seeEstimate(false);
        } finally {
          visitor.close();
        }
      } finally {
        host.close();
      }
    } finally {
      now.mockRestore();
    }
    expect((await send({ action: "revoke", id }, guest)).status).toBe(404);
    expect((await send({ action: "revoke", id }, owner)).status).toBe(200);
    expect((await scene()).status).toBe(404);
    expect((await send({ action: "lobby", key: ticket })).status).toBe(404);
    expect((await send({ action: "disconnect" }, owner)).status).toBe(200);
    expect((await send(make, owner)).status).toBe(503);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 180000);
