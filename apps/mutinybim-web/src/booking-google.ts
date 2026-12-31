// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { Fetch } from "./oauth";
import type { Busy } from "./booking-times";

export interface CalendarProvider {
  authorization(state: string, challenge: string): string;
  exchange(code: string, verifier: string): Promise<string>;
  busy(refresh: string, from: number, to: number): Promise<Busy[]>;
  invite(
    refresh: string,
    event: { id: string; title: string; start: number; end: number; email: string; name: string; url: string },
  ): Promise<void>;
}
const iso = (t: number) => new Date(t).toISOString();
const instant = z.iso.datetime({ offset: true }).transform((v) => Date.parse(v));
const busyAnswer = z.looseObject({
  calendars: z.record(
    z.string(),
    z.looseObject({
      errors: z.array(z.unknown()).max(0).optional(),
      busy: z.array(z.object({ start: instant, end: instant }).refine((x) => x.end > x.start)),
    }),
  ),
});

export function googleCalendar(origin: string, http: Fetch = fetch, env = process.env): CalendarProvider | null {
  const client_id = env.MUTINYBIM_GOOGLE_CALENDAR_ID?.trim();
  const client_secret = env.MUTINYBIM_GOOGLE_CALENDAR_SECRET?.trim();
  if (!client_id || !client_secret) return null;
  const redirect_uri = origin + "/meet/google/callback";
  const scope = ["calendar.freebusy", "calendar.events.owned"].map((s) => "https://www.googleapis.com/auth/" + s).join(" ");
  async function request(url: string, body: string | URLSearchParams, auth?: string) {
    const response = await http(url, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(12000),
      redirect: "error",
      ...(auth ? { headers: { authorization: "Bearer " + auth, "content-type": "application/json" } } : {}),
    });
    if (!response.ok) throw new Error("Calendar provider declined the request.");
    const json: unknown = await response.json();
    return json;
  }
  const token = (fields: Record<string, string>) =>
    request("https://oauth2.googleapis.com/token", new URLSearchParams({ client_id, client_secret, ...fields }));
  async function call(refresh_token: string, path: string, data: object) {
    const answer = z
      .looseObject({ access_token: z.string().min(1) })
      .parse(await token({ refresh_token, grant_type: "refresh_token" }));
    return request("https://www.googleapis.com/calendar/v3/" + path, JSON.stringify(data), answer.access_token);
  }
  return {
    authorization: (state, challenge) =>
      "https://accounts.google.com/o/oauth2/v2/auth?" +
      new URLSearchParams({
        client_id,
        redirect_uri,
        scope,
        state,
        response_type: "code",
        access_type: "offline",
        prompt: "consent",
        code_challenge: challenge,
        code_challenge_method: "S256",
      }),
    async exchange(code, code_verifier) {
      const answer = z
        .looseObject({ refresh_token: z.string().min(1), scope: z.string() })
        .parse(await token({ code, code_verifier, redirect_uri, grant_type: "authorization_code" }));
      if (!scope.split(" ").every((s) => answer.scope.split(" ").includes(s)))
        throw new Error("Missing Calendar permission.");
      return answer.refresh_token;
    },
    async busy(refresh, from, to) {
      const answer = busyAnswer.parse(
        await call(refresh, "freeBusy", {
          timeMin: iso(from),
          timeMax: iso(to),
          items: [{ id: "primary" }],
        }),
      );
      const calendars = Object.values(answer.calendars);
      if (calendars.length !== 1 || !calendars[0]) throw new Error("Calendar availability missing.");
      return calendars[0].busy;
    },
    async invite(refresh, event) {
      const result = await call(refresh, "calendars/primary/events?sendUpdates=all", {
        id: event.id,
        summary: event.title,
        location: event.url,
        description: "Join Mutiny Meet\n" + event.url,
        start: { dateTime: iso(event.start) },
        end: { dateTime: iso(event.end) },
        guestsCanModify: false,
        guestsCanInviteOthers: false,
        attendees: [{ email: event.email, displayName: event.name }],
      });
      z.looseObject({ id: z.literal(event.id), status: z.literal("confirmed") }).parse(result);
    },
  };
}
