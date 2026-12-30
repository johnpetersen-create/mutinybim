import { z } from "zod";
import type { ShareRole, ShareRow } from "./db";

/**
 * Who can open a hosted model, and why (#2334), built only from records the
 * app already keeps: the owner, personal shares, team grants and answered
 * invitations. Only the model's owner sees it. A team grant shows its role and
 * date, never the team's name or members. Removed shares and role changes are
 * not recorded today, so they can't be listed.
 */

/** How many answered, declined and cancelled invitations the owner sees. */
export const INVITATION_HISTORY_LIMIT = 20;
/** How many of the owner's latest answers are read to find the last one per address. */
export const ANSWERED_WINDOW = 200;

/** A team's grant on a model, as the model's owner may see it. */
export interface TeamGrant {
  readonly role: ShareRole;
  readonly created_at: string;
}

export type AnsweredState = "accepted" | "declined" | "cancelled";

/** An invitation that is no longer open. */
export interface AnsweredInvitation {
  readonly id: string;
  readonly email: string;
  readonly role: ShareRole;
  readonly state: AnsweredState;
  readonly created_at: string;
  readonly answered_at: string;
  /** Who accepted or declined it. Null when it was cancelled or that account is gone. */
  readonly answered_by: string | null;
}

const role = z.enum(["view", "edit"]);
const timestamp = z.iso.datetime({ offset: true });

// Only role and date are read; the queries never ask for a team's id or name.
export const teamGrantSchema: z.ZodType<TeamGrant> = z.object({ role, created_at: timestamp });

export const answeredInvitationSchema: z.ZodType<AnsweredInvitation> = z.object({
  id: z.string(),
  email: z.string(),
  role,
  state: z.enum(["accepted", "declined", "cancelled"]),
  created_at: timestamp,
  answered_at: timestamp,
  answered_by: z.string().nullable(),
});

/** Checks the rows a store read. A damaged row stops the page rather than hiding someone who has access. */
export function readRows<T>(schema: z.ZodType<T>, rows: unknown, what: string): T[] {
  if (!Array.isArray(rows)) throw new Error(`[mutinybim-web] ${what}: expected an array of rows`);
  return rows.map((row, i) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) throw new Error(`[mutinybim-web] ${what}: row ${i} is not valid (${parsed.error.issues[0]?.message ?? "unknown"})`);
    return parsed.data;
  });
}

/** One way into the model. */
export type AccessWay =
  | { readonly kind: "owner"; readonly name: string; readonly email: string }
  | {
      readonly kind: "share";
      readonly userId: string;
      readonly name: string;
      readonly email: string;
      readonly role: ShareRole;
      readonly since: string;
      /** The accepted invitation behind this share, when there is one. */
      readonly invitation: { readonly email: string; readonly sent: string; readonly accepted: string } | null;
    }
  | { readonly kind: "team"; readonly role: ShareRole; readonly since: string };

export interface ModelAudience {
  readonly ways: readonly AccessWay[];
  /** Stored files everyone listed can download. */
  readonly fileCount: number;
  /** The owner's latest answered, declined and cancelled invitations, newest first. */
  readonly history: readonly AnsweredInvitation[];
}

export interface AudienceInput {
  readonly owner: { readonly display_name: string; readonly email: string };
  readonly shares: readonly ShareRow[];
  readonly teams: readonly TeamGrant[];
  /** Accepted invitations on this model, any order. */
  readonly accepted: readonly AnsweredInvitation[];
  /** The owner's answered invitations, any order. */
  readonly answered: readonly AnsweredInvitation[];
  /** All open invitations on the model. A later invitation to an address replaces its earlier answers. */
  readonly open: readonly { readonly id: string; readonly email: string; readonly created_at: string }[];
  readonly fileCount: number;
}

const time = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

const newestFirst = (a: AnsweredInvitation, b: AnsweredInvitation): number =>
  time(b.answered_at) - time(a.answered_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/**
 * Each address's latest invitation, when it is no longer open. Inviting an
 * address again replaces its open invitation, which the records keep as
 * cancelled; listing those would show the owner their own re-sends.
 */
function lastPerAddress(answered: readonly AnsweredInvitation[], open: AudienceInput["open"]): AnsweredInvitation[] {
  // The stores allow only one open invitation per address. A resend can
  // have the same timestamp as the invitation it cancelled.
  const seen = new Set(open.map((i) => i.email));
  return [...answered].sort(newestFirst).filter((i) => {
    if (seen.has(i.email)) return false;
    seen.add(i.email);
    return true;
  });
}

/**
 * The owner first, then personal shares and team grants, each oldest first.
 * The invitation must have been open when the grant was created. An older
 * acceptance may predate a re-grant, and a later invitation can be accepted
 * without changing an existing share. PostgreSQL records the grant at the
 * transaction start and the answer at the time of the update.
 */
export function buildModelAudience(input: AudienceInput): ModelAudience {
  const grantedAt = new Map(input.shares.map((s) => [s.user_id, time(s.created_at)]));
  const accepted = new Map<string, AnsweredInvitation>();
  for (const i of input.accepted) {
    if (i.state !== "accepted" || !i.answered_by) continue;
    const at = grantedAt.get(i.answered_by);
    if (at === undefined || time(i.created_at) > at || at > time(i.answered_at)) continue;
    const prior = accepted.get(i.answered_by);
    if (!prior || newestFirst(i, prior) > 0) accepted.set(i.answered_by, i);
  }
  const shares: AccessWay[] = [...input.shares]
    .sort((a, b) => time(a.created_at) - time(b.created_at))
    .map((s) => {
      const behind = accepted.get(s.user_id);
      return {
        kind: "share", userId: s.user_id, name: s.display_name, email: s.email, role: s.role, since: s.created_at,
        invitation: behind ? { email: behind.email, sent: behind.created_at, accepted: behind.answered_at } : null,
      };
    });
  const teams: AccessWay[] = [...input.teams]
    .sort((a, b) => time(a.created_at) - time(b.created_at))
    .map((t) => ({ kind: "team", role: t.role, since: t.created_at }));
  return {
    ways: [{ kind: "owner", name: input.owner.display_name, email: input.owner.email }, ...shares, ...teams],
    fileCount: input.fileCount,
    history: lastPerAddress(input.answered, input.open).slice(0, INVITATION_HISTORY_LIMIT),
  };
}
