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
export type Permission = (typeof groups)[keyof typeof groups][number];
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
    // Company and creation rules never authorize a personal invitation or
    // a permanent copy. An empty list grants no standing approval.
    case "status":
    case "inbox":
    case "outgoing":
    case "ownerSettings":
    case "recoverCompany":
    case "recoveryStatus":
    case "requestRecovery":
    case "decideRecovery":
    case "companyStatus":
    case "adoptCompany":
    case "personalShare":
    case "offerCompany":
    case "companyShare":
    case "forkRequests":
    case "forkStatus":
    case "invite":
    case "cancelInvite":
    case "answerInvite":
    case "requestFork":
    case "cancelForkRequest":
    case "approveForkRequest":
    case "declineForkRequest":
    case "allowFork":
    case "stopFork":
    case "fork": return [];
    case "publish": {
      const required: Permission[] = ["publish"];
      if (release?.file !== "" || release.fileName) required.push("drawings");
      if (request.listed) required.push("listed");
      if (request.portfolio) required.push("portfolio");
      return required;
    }
    case "create":
      // Standing private creation never confers a company ownership transfer.
      if (request.ownership === "company" || (!request.ownership && !request.organization)) return [];
      return request.grant ? ["create", request.grant] : ["create"];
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
export const selection = z.array(permission).max(permission.options.length);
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
    settingsUrl: origin + "/connect?assistant=" + assistantAnchor(grant) + "#" + assistantAnchor(grant),
    proposal: {
      tool: "bim_run_script", args: { model_id: "account", script: { key: "host.assistant-permissions", version: "1" },
        values: { actions: "cover", mode: "add", scope: "current" } },
      instructions: "Pass comma-separated action keys or use template instead of actions. Templates are covers (cover), showcase (save, cover), cleanup (withdraw, unshare). Choose add or remove and current, choose or all for existing connections. Return reviewUrl to the person. No apply tool can change permissions.",
    },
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
    return this.saveBatch(user, [{ grant, previous: form.get("previous"), allowed: form.getAll("allow") }]);
  }

  // A stale tab must never silently restore revoked permissions. Check every
  // version and commit the selected connections together, including removals.
  saveBatch(user: string, changes: { grant: string; previous: string | null; allowed: string[] }[]) {
    if (!changes.length || new Set(changes.map(c => c.grant)).size !== changes.length) return false;
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { grant, previous, allowed } of changes) {
        const parsed = selection.safeParse(allowed);
        const current = this.read(user, grant);
        if (!parsed.success || new Set(allowed).size !== allowed.length || previous !== current.version) {
          db.exec("ROLLBACK");
          return false;
        }
        if (current.allowed.length === allowed.length && current.allowed.every(key => allowed.includes(key))) continue;
        db.prepare(`INSERT INTO choices(user, grant_id, version, allowed) VALUES (?,?,?,?)
          ON CONFLICT(user,grant_id) DO UPDATE SET version=excluded.version, allowed=excluded.allowed`)
          .run(user, grant, randomUUID(), JSON.stringify(parsed.data));
      }
      db.exec("COMMIT");
      return true;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  saveForm(user: string, grants: readonly AssistantGrantRow[], form: URLSearchParams) {
    const active = new Set(grants.filter(g => g.user_id === user && eligibleAssistant(g)).map(g => g.id));
    const ids = new Set<string>();
    for (const key of form.keys()) {
      if (key === "focus") continue;
      const parts = /^(previous|allow)\.(.+)$/.exec(key);
      if (!parts?.[2] || !active.has(parts[2])) return false;
      ids.add(parts[2]);
    }
    if (form.has("focus") && !ids.has(form.get("focus") ?? "")) return false;
    return this.saveBatch(user, [...ids].map(grant => {
      const versions = form.getAll("previous." + grant);
      return { grant, previous: versions.length === 1 ? versions[0] ?? null : null, allowed: form.getAll("allow." + grant) };
    }));
  }

  forget(user: string, grant: string) {
    this.db.prepare("DELETE FROM choices WHERE user=? AND grant_id=?").run(user, grant);
  }
}
