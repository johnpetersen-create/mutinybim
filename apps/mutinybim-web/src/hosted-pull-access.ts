// SPDX-License-Identifier: Apache-2.0
import { parseAgentSubject } from "@permitzip/bim-kernel";
import type { Db } from "./db";

/** Constructed by the authenticated assistant host, never parsed from a model request. */
export interface AgentMergeLogin {
  readonly userId: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly mayComment: boolean;
  readonly current: () => Promise<boolean>;
}

export class MergeRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const unavailable = () => new MergeRefusal(404, "This merge isn't available to you.");
export const stale = () => new MergeRefusal(409, "The branch or its parent changed. Refresh the proposal before reviewing it.");

export async function verifiedAgent(db: Db, login: AgentMergeLogin) {
  if (parseAgentSubject(login.actorId)?.personSubject !== login.userId || !await login.current()) throw unavailable();
  return db.userById(login.userId);
}
