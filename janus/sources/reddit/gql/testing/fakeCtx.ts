import type { AccountRef } from "../../../../core/adapter";
import type { JanusId } from "../../../../core/ids";
import type { Post } from "../../../../core/model";
import { REDDIT_INSTANCE, rid } from "../../mappers/shared";
import { preflight } from "../../routeMarks";
import {
  assertMutationOk,
  classifyGqlResponse,
  type RawGqlResponse,
} from "../classify";
import { verdictEvent } from "../client";
import {
  createSessionCache,
  type GqlCtx,
  type GqlEvent,
  type GqlResult,
  type GqlRunOptions,
} from "../context";
import { GqlAuthError, GqlHashError } from "../errors";
import {
  gqlOperation,
  gqlOpOff,
  gqlOpUsable,
  type GqlOpName,
} from "../operations";
import { loadGqlFixture } from "./fixtures";

/**
 * A GqlCtx for area tests that answers from fixtures.
 *
 * Only the transport, the token and the rate window are fake. The registry,
 * the guest preflight, the backup rule and classifyGqlResponse are the real
 * ones, so a test sees exactly the errors production would throw, and the
 * events it would report (with their codes, though not deduplicated). Retired
 * hashes are remembered per ctx (not in the shared registry), so tests
 * don't leak into each other.
 */

/** A response: a fixture file (a bare name gets `.json`) or a literal body. */
export type FakeResponse = {
  file?: string;
  body?: unknown;
  status?: number;
  headers?: Record<string, string>;
};
/**
 * A fixture name, a response, or a function of the variables and of how many
 * times this op was called before (0 on the first call).
 */
export type FakeRoute =
  | string
  | FakeResponse
  | ((vars: any, n: number) => string | FakeResponse);

const GUEST: AccountRef = {
  id: rid("user", "__guest__"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "Guest",
  isGuest: true,
};
const ME: AccountRef = {
  id: rid("user", "me"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "me",
  isGuest: false,
};

function rawResponse(r: FakeResponse): RawGqlResponse {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {}))
    headers[k.toLowerCase()] = v;
  const text =
    r.file !== undefined
      ? loadGqlFixture(r.file)
      : typeof r.body === "string"
        ? r.body
        : JSON.stringify(r.body ?? null);
  return { status: r.status ?? 200, text, headers };
}

export function fakeGqlCtx(opts: {
  /** An op with no route throws "no fake response for <op>". */
  responses: Partial<Record<GqlOpName, FakeRoute>>;
  /** Default "guest". */
  account?: "guest" | "me";
  /** What mutate()'s signed-in check sees; default: the account's kind. */
  tokenKind?: "guest" | "user";
  budgetLow?: boolean;
  postMeta?: Record<string, { sub: string; permalink?: string }>;
  /** Simulate a dead or switched-off hash (the backup path). */
  usable?: Partial<Record<GqlOpName, boolean>>;
}): GqlCtx & {
  calls: { op: GqlOpName; vars: any }[];
  remembered: Post[];
  events: GqlEvent[];
} {
  const calls: { op: GqlOpName; vars: any }[] = [];
  const remembered: Post[] = [];
  const events: GqlEvent[] = [];
  const dead = new Set<GqlOpName>();
  const meta = new Map<string, { sub: string; permalink?: string }>();
  const account = opts.account === "me" ? ME : GUEST;
  const tokenKind = opts.tokenKind ?? (account.isGuest ? "guest" : "user");

  const usable = (op: GqlOpName) =>
    !dead.has(op) && (opts.usable?.[op] ?? gqlOpUsable(op));
  const backupOf = (op: GqlOpName, o: GqlRunOptions) => {
    const backup = gqlOperation(op).backup as GqlOpName | undefined;
    return backup && !o.noBackup && usable(backup) ? backup : undefined;
  };

  function respond(op: GqlOpName, vars: any): RawGqlResponse {
    const route = opts.responses[op];
    if (route === undefined) throw new Error(`no fake response for ${op}`);
    const n = calls.filter((c) => c.op === op).length;
    calls.push({ op, vars });
    const r = typeof route === "function" ? route(vars, n) : route;
    return rawResponse(typeof r === "string" ? { file: r } : r);
  }

  /** One request for `op` as the client sends it: guest check, send, classify. */
  function send<T>(
    op: GqlOpName,
    variables: Record<string, unknown>,
    o: GqlRunOptions,
  ) {
    const def = gqlOperation(op);
    if (def.auth === "user" && account.isGuest && !o.expectUser)
      throw preflight(new GqlAuthError(op));
    const res = classifyGqlResponse<T>(def, respond(op, variables));
    if (res.event) events.push(verdictEvent(def, res));
    return res;
  }

  /** What the runtime's check decides, from the account and token kind. */
  async function assertSignedIn(op: GqlOpName): Promise<void> {
    if (account.isGuest || tokenKind !== "user")
      throw preflight(new GqlAuthError(op));
  }

  async function run<T = any>(
    op: GqlOpName,
    variables: Record<string, unknown>,
    o: GqlRunOptions = {},
  ): Promise<GqlResult<T>> {
    let name = op;
    if (!usable(op)) {
      // Switched off by the remote file: off, backup included (client.ts).
      const backup = gqlOpOff(op) ? undefined : backupOf(op, o);
      if (!backup) throw preflight(new GqlHashError(op, gqlOperation(op).hash));
      events.push({ kind: "op", op, outcome: "backup_used", code: backup });
      name = backup;
    }
    const res = send<T>(name, variables, o);
    if (res.ok) return res.result;
    if (res.hashDead) {
      dead.add(name);
      // A retired hash ran nothing, so even a write may try the backup once.
      const backup = name === op ? backupOf(op, o) : undefined;
      if (backup) {
        events.push({ kind: "op", op, outcome: "backup_used", code: backup });
        const retry = send<T>(backup, variables, o);
        if (retry.ok) return retry.result;
        if (retry.hashDead) dead.add(backup);
        throw retry.error;
      }
    }
    throw res.error;
  }

  return {
    calls,
    remembered,
    events,
    run,
    async mutate<T = Record<string, unknown>>(
      op: GqlOpName,
      variables: Record<string, unknown>,
    ): Promise<T> {
      await assertSignedIn(op);
      const result = await run(op, variables);
      return assertMutationOk(gqlOperation(op), result) as T;
    },
    assertSignedIn,
    account: () => account,
    remember(posts: Post[]): Post[] {
      for (const p of posts) {
        remembered.push(p);
        meta.set(p.id, {
          sub: p.community.name,
          permalink: p.permalinkRoute?.params?.permalink,
        });
      }
      return posts;
    },
    postMeta: (id: JanusId) => opts.postMeta?.[id] ?? meta.get(id),
    cache: createSessionCache(),
    budgetLow: () => !!opts.budgetLow,
    now: () => Date.now(),
    event: (e: GqlEvent) => {
      events.push(e);
    },
  };
}
