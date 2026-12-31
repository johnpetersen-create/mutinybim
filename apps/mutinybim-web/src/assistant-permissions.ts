// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ModelAccessRequest, ShowcaseRequest } from "@permitzip/bim-script";
import { MCP_SCOPE } from "./assistant-auth";
import type { AssistantGrantRow } from "./db";

export const groups = {
  "Showcases": ["cover", "save", "withdraw"],
  "Public sharing": ["publish", "drawings", "listed", "portfolio"],
  "Models and company access": ["create", "view", "edit", "unshare", "removeEdit"],
  "Bookings": ["meetingLink", "meetingPreview", "revokeMeetingLink"],
} as const;
type Permission = (typeof groups)[keyof typeof groups][number];
const permission = z.enum(Object.values(groups).flat());
export const labels: Record<Permission, string> = {
  cover: "Change covers, including uploaded images. Public covers go live immediately.",
  save: "Save private snapshots.",
  withdraw: "Withdraw showcases. Their links, embeds and public drawings stop working permanently.",
  publish: "Publish walkthroughs and covers. Anyone with the link can open or embed them.",
  drawings: "Include drawings when publishing.",
  listed: "List new walkthroughs on the Mutiny BIM homepage.",
  portfolio: "List new walkthroughs in company portfolios.",
  create: "Create new models. Sharing them also needs the relevant access permission.",
  view: "Give a whole company view access to my models.",
  edit: "Give a whole company edit access to my models.",
  unshare: "Remove company view access. Company showcases may disappear.",
  removeEdit: "Remove or reduce company edit access. Company showcases may disappear.",
  meetingLink: "Create meeting links. Anyone with a link can see the project name and book a time.",
  meetingPreview: "Include the live guest view and future changes in meeting links.",
  revokeMeetingLink: "Close meeting links and their appointment lobbies.",
};

// Derive every required choice from validated host actions and the actual
// release. A combined action needs all of them on the same connection.
export function requiredPermissions(request: ShowcaseRequest | ModelAccessRequest, release?: Record<string, unknown>): Permission[] {
  switch (request.action) {
    case "status": return [];
    case "publish": {
      const required: Permission[] = ["publish"];
      if (release?.file !== "" || release.fileName) required.push("drawings");
      if (request.listed) required.push("listed");
      if (request.portfolio) required.push("portfolio");
      return required;
    }
    case "create": return request.grant ? ["create", request.grant] : ["create"];
    case "share":
      if (request.grant === "none") return [request.previous === "edit" ? "removeEdit" : "unshare"];
      return request.previous === "edit" && request.grant === "view" ? ["removeEdit", "view"] : [request.grant];
    case "meetingLink": return request.preview || request.presentation?.album ? ["meetingLink", "meetingPreview"] : ["meetingLink"];
    case "revokeMeetingLink":
    case "cover":
    case "save":
    case "withdraw": return [request.action];
  }
}
const selection = z.array(permission).max(permission.options.length);
export type Choices = { version: string; allowed: Permission[] };
export type StandingPermission = (user: string, grant: string, actions: Permission[]) => string | undefined;

// This fragment only selects a card on the signed-in person's Connect page.
// Never send a raw grant id, token or form version to the assistant.
export function assistantAnchor(grant: string) {
  return "assistant-" + createHash("sha256").update(grant).digest("hex").slice(0, 24);
}

export function permissionReference(args: unknown, origin: string, user: string, grant: string, standing: StandingPermission) {
  const parsed = z.strictObject({ search: z.string() }).safeParse(args);
  if (!parsed.success || !/^(assistant permissions|standing approvals?)$/i.test(parsed.data.search.trim())) return;
  const actions = permission.options.map(key => ({
    action: key, description: labels[key], allowedWithoutAsking: Boolean(standing(user, grant, [key])),
  }));
  return { content: [{ type: "text", text: JSON.stringify({
    settingsUrl: origin + "/connect#" + assistantAnchor(grant),
    instructions: "Only the signed-in person can change these choices. Each combined request needs every relevant permission. Model and company rights still apply.",
    actions,
  }) }] };
}

export function eligibleAssistant(grant: AssistantGrantRow) {
  return grant.scope === MCP_SCOPE && Date.parse(grant.refresh_expires_at) > Date.now();
}

// Like showcase releases, these live on the single hosted authority. This is
// only a preference about asking. The active OAuth grant and all rights are
// checked independently, even after a restart or token rotation.
export class AssistantPermissions {
  private opened?: DatabaseSync;
  constructor(private readonly file: string) {}
  private get db() {
    if (this.opened) return this.opened;
    const db = new DatabaseSync(this.file);
    db.exec(`CREATE TABLE IF NOT EXISTS choices(
      user TEXT NOT NULL, grant_id TEXT NOT NULL, version TEXT NOT NULL,
      allowed TEXT NOT NULL, PRIMARY KEY(user, grant_id)
    )`);
    this.opened = db;
    return db;
  }
  close() { this.opened?.close(); }

  read(user: string, grant: string): Choices {
    const row = this.db.prepare("SELECT version, allowed FROM choices WHERE user=? AND grant_id=?").get(user, grant);
    if (!row) return { version: "initial", allowed: [] };
    return { version: z.uuid().parse(row.version), allowed: selection.parse(JSON.parse(z.string().parse(row.allowed))) };
  }

  readonly standing: StandingPermission = (user, grant, actions) => {
    if (!actions.length) return undefined;
    const { version, allowed } = this.read(user, grant);
    return actions.every(action => allowed.includes(action)) ? version : undefined;
  };

  save(user: string, grant: string, form: URLSearchParams) {
    const previous = form.get("previous");
    const parsed = selection.safeParse(form.getAll("allow"));
    if (!parsed.success || new Set(parsed.data).size !== parsed.data.length || !previous) return false;
    // A stale tab must never silently restore a permission that was revoked.
    const version = randomUUID(), values = JSON.stringify(parsed.data);
    const result = previous === "initial"
      ? this.db.prepare("INSERT OR IGNORE INTO choices VALUES (?,?,?,?)").run(user, grant, version, values)
      : this.db.prepare("UPDATE choices SET version=?, allowed=? WHERE user=? AND grant_id=? AND version=?")
        .run(version, values, user, grant, previous);
    return result.changes === 1;
  }
  forget(user: string, grant: string) {
    this.db.prepare("DELETE FROM choices WHERE user=? AND grant_id=?").run(user, grant);
  }
}
