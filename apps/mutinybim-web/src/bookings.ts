// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { parseBranchModelId, readPictureFile } from "@permitzip/bim-kernel";
import { bindOAuthState, digestSha512, pkcePair, randomToken } from "./secrets";
import { openWith, sealWith, type LinkKeys } from "./linked-hosts";
import { can } from "./organization-permissions";
import { keyedQueue } from "./keyed-queue";
import { freezeWalk } from "./showcases";
import { bookingAsk, brand, blankBrand, defaults, schedule, slides, type Presentation } from "./booking-contract";
import { available, MINUTE, DAY } from "./booking-times";
import type { WebStore } from "./db";
import type { WebModels } from "./web-storage";
import type { ModelMeshFiles } from "./model-mesh-files";
import type { CalendarProvider } from "./booking-google";

export class BookingError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function denied(): never {
  throw new BookingError(404, "This link is unavailable. Ask the host for a new one.");
}
function unavailable(): never {
  throw new BookingError(503, "Calendar unavailable. Try again later or ask the host to reconnect Google Calendar.");
}
const linkSchema = z.object({
  id: z.uuid(),
  owner: z.string(),
  model: z.string(),
  base: z.string(),
  team: z.string(),
  title: z.string(),
  duration: z.number().nullable(),
  preview: z.number(),
  expires: z.number(),
});
type Link = z.infer<typeof linkSchema>;
type MeetingRequest = Extract<
  import("@permitzip/bim-script").ShowcaseRequest,
  { action: "meetingLink" | "revokeMeetingLink" }
>;
type Ask = z.infer<typeof bookingAsk>;
const preferences = z.object({ brand, schedule: schedule.nullable() });
const utcDay = (now: number) => Math.floor(now / DAY) * DAY;
const baseOf = (model: string) => parseBranchModelId(model)?.baseModelId ?? model;

interface Options {
  file: string;
  records: Pick<WebStore, "modelById" | "organizations">;
  models: Pick<WebModels, "headFor" | "copyAdmission">;
  revision(base: string, model: string): Promise<number | null>;
  meshes: ModelMeshFiles;
  origin: string;
  keys: LinkKeys | null;
  calendar: CalendarProvider | null;
  direct: boolean;
  join(link: Link, name: string, ticket: string, until: number): Promise<{ session: string; expires: number }>;
  now?: () => number;
}

type Scene = Awaited<ReturnType<typeof freezeWalk>>;
/** Same persistence boundary as Showcases. One authority owns this volume.
 * Neither guest addresses nor refresh credentials are stored in clear text. */
export class Bookings {
  private opened?: DatabaseSync;
  private readonly queue = keyedQueue();
  private readonly now: () => number;
  // Each project room can admit guests from just the appointment the host opened.
  private readonly started = new Map<string, { ticket: string; end: number }>();
  private readonly scenes = new Map<string, Promise<Scene>>();
  constructor(private readonly options: Options) {
    this.now = options.now ?? (() => Date.now());
  }
  private get db() {
    if (this.opened) return this.opened;
    const db = new DatabaseSync(this.options.file);
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calendars(owner TEXT PRIMARY KEY, secret TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS consent(owner TEXT PRIMARY KEY, state TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY, digest TEXT UNIQUE, owner TEXT NOT NULL,
        model TEXT NOT NULL, base TEXT NOT NULL, team TEXT NOT NULL, title TEXT NOT NULL,
        preview INTEGER NOT NULL, duration INTEGER, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS albums(id TEXT PRIMARY KEY, owner TEXT NOT NULL, model TEXT NOT NULL,
        created INTEGER NOT NULL, content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS galleries(link TEXT PRIMARY KEY REFERENCES links(id) ON DELETE CASCADE,
        album TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE, version TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS mine ON links(owner,expires);
      CREATE TABLE IF NOT EXISTS reservations(ticket TEXT PRIMARY KEY, link TEXT REFERENCES links(id) ON DELETE CASCADE,
        owner TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, lead INTEGER NOT NULL, tail INTEGER NOT NULL,
        confirmed INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS timeline ON reservations(owner,start);
    `);
    this.opened = db;
    return db;
  }
  admits(id: string, model: string, ticket: string) {
    const open = this.started.get(model);
    return (
      open?.ticket === ticket &&
      open.end > this.now() &&
      !!this.db.prepare("SELECT id FROM links WHERE id=? AND digest IS NOT NULL").get(id)
    );
  }
  close() {
    this.opened?.close();
    this.scenes.clear();
  }
  forget(base: string, owner: string) {
    this.db.prepare("DELETE FROM links WHERE base=? AND owner=?").run(base, owner);
  }
  private prefs(owner: string, team = "") {
    const row = this.db
      .prepare("SELECT data FROM preferences WHERE scope=?")
      .get(team ? "org:" + team : "user:" + owner);
    return row ? preferences.parse(JSON.parse(z.string().parse(row.data))) : { brand: blankBrand, schedule: null };
  }
  private secret(owner: string) {
    return z
      .string()
      .optional()
      .parse(this.db.prepare("SELECT secret FROM calendars WHERE owner=?").get(owner)?.secret);
  }
  private credentials(owner: string) {
    const { keys, calendar } = this.options;
    const secret = this.secret(owner);
    if (!keys || !calendar || !secret) return unavailable();
    const clear = openWith(keys, secret);
    if (!clear) return unavailable();
    const data = z.object({ owner: z.literal(owner), refresh: z.string() }).parse(JSON.parse(clear.plain));
    if (clear.stale)
      this.db.prepare("UPDATE calendars SET secret=? WHERE owner=?").run(sealWith(keys, clear.plain), owner);
    return { calendar, refresh: data.refresh };
  }
  async callback(owner: string, session: string, state: string, code: string) {
    const { calendar, keys } = this.options;
    if (!session || !state || !code || !calendar || !keys) return false;
    const row = this.db
      .prepare("DELETE FROM consent WHERE owner=? AND state=? AND expires>? RETURNING verifier")
      .get(owner, bindOAuthState(state, session), this.now());
    if (!row) return false;
    return this.queue(owner, async () => {
      const refresh = await calendar.exchange(code, z.string().parse(row.verifier)).catch(() => null);
      if (!refresh) return false;
      this.db
        .prepare("INSERT OR REPLACE INTO calendars VALUES(?,?)")
        .run(owner, sealWith(keys, JSON.stringify({ owner, refresh })));
      return true;
    });
  }
  private async project(owner: string, model: string, team: string) {
    const base = baseOf(model);
    const row = await this.options.records.modelById(base);
    if (
      !row ||
      row.owner_id !== owner ||
      row.is_template ||
      (base !== model && !(await this.options.models.copyAdmission(base, model, owner, true)))
    )
      denied();
    const group = team
      ? (await this.options.records.organizations.read(owner, base)).groups.find((g) => g.id === team && g.role)
      : null;
    if (team && !group) denied();
    const personal = this.prefs(owner);
    const org = team ? this.prefs(owner, team) : null;
    const branding = org?.brand ?? personal.brand;
    return {
      project: row.name,
      brand: { ...branding, name: branding.name || group?.name || personal.brand.name || "Mutiny Meet" },
      rule: personal.schedule ?? org?.schedule ?? defaults,
    };
  }
  private album(owner: string, model: string, id: string) {
    const album = this.db
      .prepare("SELECT content FROM albums WHERE id=? AND owner=? AND model=?")
      .get(id, owner, model);
    if (!album) denied();
    return slides.parse(JSON.parse(z.string().parse(album.content)));
  }
  private present(id: string, owner: string, model: string, plan: Presentation) {
    if (plan.album) this.album(owner, model, plan.album);
    this.db
      .prepare("UPDATE links SET preview=? WHERE id=? AND owner=? AND model=?")
      .run(plan.model === "tour" ? 1 : plan.model === "wireframe" ? 2 : 0, id, owner, model);
    if (plan.album) this.db.prepare("INSERT OR REPLACE INTO galleries VALUES(?,?,?)").run(id, plan.album, randomUUID());
    else this.db.prepare("DELETE FROM galleries WHERE link=?").run(id);
  }
  private active(id: string, appointment = false): Link {
    const row = this.db.prepare("SELECT * FROM links WHERE id=? AND digest IS NOT NULL").get(id);
    if (!row) denied();
    const link = linkSchema.parse(row);
    if (!appointment && link.expires <= this.now()) denied();
    return link;
  }
  private async resolve(link: Link, appointment = false) {
    const { rule, project, brand } = await this.project(link.owner, link.model, link.team);
    const minutes = link.duration ?? rule.minutes;
    this.active(link.id, appointment);
    return {
      rule: { ...rule, minutes },
      info: {
        title: link.title,
        project,
        brand,
        minutes,
        zone: rule.zone,
        days: rule.days,
        revision: null as number | null,
        wireframe: link.preview === 2,
        gallery: appointment
          ? null
          : z
              .string()
              .nullable()
              .parse(this.db.prepare("SELECT version FROM galleries WHERE link=?").get(link.id)?.version ?? null),
      },
    };
  }
  private async scene(link: Link, digest?: string) {
    if (!link.preview) denied();
    const revision = await this.options.revision(link.base, link.model);
    if (revision === null) denied();
    const key = JSON.stringify([link.owner, link.model, revision]);
    let pending = this.scenes.get(key);
    if (!pending) {
      if (this.scenes.size >= 2) throw new BookingError(503, "The preview is busy. Try again shortly.");
      pending = this.options.models
        .headFor(link.base, link.model)
        .then((model) => (model && model.revision === revision ? freezeWalk(model, this.options.meshes) : null));
      this.scenes.set(key, pending);
      const expire = () => {
        setTimeout(() => this.scenes.delete(key), 15000).unref();
      };
      void pending.then(expire, expire);
    }
    const scene = await pending;
    await this.resolve(link);
    if (!this.active(link.id).preview) denied();
    const bytes = digest ? scene?.shapes.get(digest) : scene?.scene;
    if (!bytes) denied();
    return { bytes, compressed: !digest };
  }
  private async times(link: Link, from: number, to: number) {
    const { owner } = link;
    const { rule } = await this.resolve(link);
    const { calendar, refresh } = this.credentials(owner);
    const busy = await calendar.busy(refresh, from - DAY, to + DAY * 2).catch(unavailable);
    for (const row of this.db
      .prepare("SELECT start,end,lead,tail FROM reservations WHERE owner=? AND start BETWEEN ? AND ?")
      .all(owner, from - 3 * DAY, to + 3 * DAY)) {
      busy.push({
        start: Number(row.start),
        end: Number(row.end),
        before: Number(row.lead),
        after: Number(row.tail),
        own: true,
      });
    }
    const current = await this.resolve(link);
    if (JSON.stringify(rule) !== JSON.stringify(current.rule))
      throw new BookingError(409, "Hours changed. Refresh the schedule.");
    return { times: available(rule, this.now(), from, to, busy), rule, calendar, refresh, info: current.info };
  }
  async proposal(owner: string, model: string, request: MeetingRequest) {
    if (request.action === "revokeMeetingLink") {
      const link = this.active(request.id);
      if (link.owner !== owner || link.model !== model) denied();
      return { action: request.action, title: link.title, id: link.id };
    }
    const { brand } = await this.project(owner, model, request.organization ?? "");
    this.credentials(owner);
    const plan = request.presentation;
    if (plan && request.preview !== (plan.model !== "none"))
      throw new BookingError(400, "Check the model sharing choice.");
    const pictures = plan?.album
      ? this.album(owner, model, plan.album).map(({ label, caption }) => ({ label, caption }))
      : [];
    return {
      action: request.action,
      title: request.title,
      company: brand.name,
      preview: request.preview,
      presentation: plan,
      pictures,
    };
  }
  async apply(owner: string, model: string, request: MeetingRequest, recheck: () => Promise<void>) {
    await this.proposal(owner, model, request);
    if (request.action === "revokeMeetingLink") {
      await recheck();
      return this.ask({ action: "revoke", id: request.id }, owner);
    }
    return this.ask(
      {
        action: "create",
        title: request.title,
        preview: request.preview,
        presentation: request.presentation,
        model,
        team: request.organization ?? "",
        duration: request.duration ?? null,
      },
      owner,
      "",
      { requestId: request.requestId, recheck },
    );
  }
  async ask(
    ask: Ask,
    actor: string | null,
    session = "",
    script?: { requestId: string; recheck: () => Promise<void> },
  ) {
    if (!("key" in ask)) {
      if (!actor) throw new BookingError(401, "Sign in to manage meeting links.");
      const { calendar, keys } = this.options;
      if (ask.action === "connect") {
        if (!keys || !calendar || !session) unavailable();
        const state = randomToken(),
          pair = pkcePair();
        this.db
          .prepare("INSERT OR REPLACE INTO consent VALUES(?,?,?,?)")
          .run(actor, bindOAuthState(state, session), pair.verifier, this.now() + 10 * MINUTE);
        return { redirect: calendar.authorization(state, pair.challenge) };
      }
      if (ask.action === "disconnect")
        return this.queue(actor, async () => {
          this.db.prepare("DELETE FROM consent WHERE owner=?").run(actor);
          this.db.prepare("DELETE FROM calendars WHERE owner=?").run(actor);
          return { ok: true };
        });
      if (ask.action === "revoke") {
        if (!this.db.prepare("UPDATE links SET digest=NULL WHERE id=? AND owner=?").run(ask.id, actor).changes)
          denied();
        return { ok: true };
      }
      if (ask.action === "album") {
        await this.project(actor, ask.model, "");
        for (const { image } of ask.slides) {
          const file = readPictureFile(Buffer.from(image.slice(image.indexOf(",") + 1), "base64"));
          if ("problem" in file || !image.startsWith("data:" + file.mime + ";base64,"))
            throw new BookingError(400, "Choose a valid JPEG, PNG or WebP up to 4096 pixels per side.");
        }
        this.db
          .prepare("DELETE FROM albums WHERE created < ? AND id NOT IN (SELECT album FROM galleries)")
          .run(this.now() - DAY);
        if (Number(this.db.prepare("SELECT count(*) AS n FROM albums WHERE owner=?").get(actor)?.n) >= 120)
          throw new BookingError(409, "The gallery limit has been reached.");
        const album = randomUUID();
        this.db
          .prepare("INSERT INTO albums VALUES(?,?,?,?,?)")
          .run(album, actor, ask.model, this.now(), JSON.stringify(ask.slides));
        return { album };
      }
      if (ask.action === "present") {
        const link = this.active(ask.id);
        if (link.owner !== actor) denied();
        await this.resolve(link);
        this.present(link.id, actor, link.model, ask.presentation);
        return { ok: true };
      }
      if (ask.action === "create") {
        await this.project(actor, ask.model, ask.team);
        this.credentials(actor);
        const plan = ask.presentation;
        if (plan && ask.preview !== (plan.model !== "none"))
          throw new BookingError(400, "Check the model sharing choice.");
        if (plan?.album) this.album(actor, ask.model, plan.album);
        if (script) await script.recheck();
        const key = randomToken(),
          id = script?.requestId ?? randomUUID(),
          now = this.now();
        if (this.db.prepare("SELECT id FROM links WHERE id=?").get(id))
          throw new BookingError(409, "Already used. Check Meeting settings.");
        this.db.prepare("DELETE FROM links WHERE expires<?").run(now - 93 * DAY);
        if (
          Number(
            this.db
              .prepare("SELECT count(*) AS n FROM links WHERE owner=? AND expires>? AND digest IS NOT NULL")
              .get(actor, now)?.n,
          ) >= 100
        )
          throw new BookingError(409, "Revoke an old meeting link first.");
        this.db
          .prepare("INSERT INTO links VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(
            id,
            digestSha512(key),
            actor,
            ask.model,
            baseOf(ask.model),
            ask.team,
            ask.title,
            Number(ask.preview),
            ask.duration,
            now + 90 * DAY,
          );
        if (plan) this.present(id, actor, ask.model, plan);
        return { id, url: this.options.origin + "/book#" + key };
      }
      const groups = (await this.options.records.organizations.read(actor)).groups
        .filter((g) => g.role)
        .map((g) => ({ id: g.id, name: g.name, admin: can(g, "admin") }));
      if (ask.team && !groups.some((g) => g.id === ask.team && g.admin)) denied();
      if (ask.action === "save") {
        this.db
          .prepare("INSERT OR REPLACE INTO preferences VALUES(?,?)")
          .run(
            ask.team ? "org:" + ask.team : "user:" + actor,
            JSON.stringify({ brand: ask.brand, schedule: ask.schedule }),
          );
        return { ok: true };
      }
      const links = this.db
        .prepare(
          "SELECT id,model,title,expires FROM links WHERE owner=? AND expires>? AND digest IS NOT NULL ORDER BY expires DESC",
        )
        .all(actor, this.now());
      return {
        ...this.prefs(actor, ask.team),
        ...(ask.model ? { project: (await this.project(actor, ask.model, "")).project } : {}),
        groups,
        links,
        connected: !!this.secret(actor),
        configured: !!(calendar && keys),
      };
    }
    const digest = digestSha512(ask.key);
    if (ask.action === "lobby" || ask.action === "start" || ask.action === "join") {
      const row = this.db
        .prepare("SELECT link,start,end FROM reservations WHERE ticket=? AND confirmed=1 AND end>?")
        .get(digest, this.now());
      if (!row) denied();
      const link = this.active(String(row.link), true);
      const { info } = await this.resolve(link, true);
      const start = Number(row.start),
        end = Number(row.end);
      if (ask.action === "lobby") {
        const branch = link.model.slice(link.base.length + 1);
        return {
          ...info,
          minutes: (end - start) / MINUTE,
          start,
          end,
          direct: this.options.direct,
          host:
            actor === link.owner
              ? "/m/" + link.base + "?view=3d&meet=1" + (branch ? "&branch=" + encodeURIComponent(branch) : "")
              : null,
        };
      }
      if (this.now() < start - 5 * MINUTE)
        throw new BookingError(409, "The room opens five minutes before your appointment.");
      if (ask.action === "start") {
        if (actor !== link.owner) denied();
        for (const [model, meeting] of this.started) if (meeting.end <= this.now()) this.started.delete(model);
        const previous = this.started.get(link.model);
        if (previous && previous.ticket !== digest)
          throw new BookingError(409, "The previous appointment is still in progress. Try again at the start time.");
        this.started.set(link.model, { ticket: digest, end });
        return { ok: true };
      }
      if (!this.admits(link.id, link.model, digest))
        throw new BookingError(409, "Your host has not started this appointment yet. Try joining in a moment.");
      return this.options.join(link, ask.name, digest, end);
    }
    const row = this.db.prepare("SELECT id FROM links WHERE digest=?").get(digest);
    if (!row) denied();
    const link = this.active(String(row.id));
    if (ask.action === "pictures") {
      await this.resolve(link);
      const row = this.db.prepare("SELECT album FROM galleries WHERE link=?").get(link.id);
      if (!row) denied();
      return { slides: this.album(link.owner, link.model, String(row.album)) };
    }
    if (ask.action === "info" || ask.action === "scene") {
      const { info } = await this.resolve(link);
      if (ask.action === "scene") return this.scene(link, ask.digest);
      if (link.preview) info.revision = await this.options.revision(link.base, link.model).catch(() => null);
      this.active(link.id);
      return info;
    }
    if (ask.action === "slots") {
      const from = utcDay(this.now()) + ask.week * 7 * DAY,
        to = from + 7 * DAY;
      const { times } = await this.times(link, from, to);
      return { times, from, to };
    }
    return this.queue(link.owner, async () => {
      if (ask.time < this.now() || ask.time >= this.now() + 90 * DAY) denied();
      const { times, calendar, refresh, rule, info } = await this.times(link, ask.time, ask.time + 1);
      if (!times.includes(ask.time)) throw new BookingError(409, "That time is no longer open. Choose another time.");
      const key = randomToken(),
        ticket = digestSha512(key),
        end = ask.time + rule.minutes * MINUTE;
      const url = this.options.origin + "/appointment#" + key;
      this.active(link.id);
      this.db
        .prepare("INSERT INTO reservations VALUES(?,?,?,?,?,?,?,0)")
        .run(ticket, link.id, link.owner, ask.time, end, rule.before, rule.after);
      try {
        await calendar.invite(refresh, {
          id: ticket.slice(0, 48),
          title: info.project + " · " + link.title,
          start: ask.time,
          end,
          email: ask.email,
          name: ask.name,
          url,
        });
      } catch {
        this.db.prepare("DELETE FROM reservations WHERE ticket=?").run(ticket);
        unavailable();
      }
      this.db.prepare("UPDATE reservations SET confirmed=1 WHERE ticket=?").run(ticket);
      return { ok: true };
    });
  }
}
