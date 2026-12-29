/**
 * What a failed route attempt means for the routes after it.
 *
 * Reddit can be read four ways now (JSON hosts, web pages, the app's GraphQL
 * and, for writes, the web forms), and the route runner has to know more
 * about an error than its class says: whether anything was sent, whether the
 * answer is about the content rather than the route, whether Reddit's own
 * backend fell over. These marks carry that. They are a property on the
 * error, so core/errors.ts needs no new classes and every existing
 * `instanceof` check still holds.
 *
 * The marks live in one non-enumerable property, so they never show up in a
 * test's `toEqual` or a logged error. Marking an error twice merges the flags.
 */

interface RouteMarks {
  preflight?: true;
  final?: true;
  upstream?: true;
  refused?: true;
  redirected?: true;
}

const KEY = "__janusRoute";

function marksOf(e: unknown): RouteMarks {
  return (
    (e !== null &&
      typeof e === "object" &&
      ((e as Record<string, unknown>)[KEY] as RouteMarks | undefined)) ||
    {}
  );
}

function mark<E extends Error>(e: E, flag: keyof RouteMarks): E {
  const existing = (e as unknown as Record<string, RouteMarks | undefined>)[
    KEY
  ];
  if (existing) existing[flag] = true;
  else
    Object.defineProperty(e, KEY, {
      value: { [flag]: true },
      enumerable: false,
      writable: true,
      configurable: true,
    });
  return e;
}

/**
 * Nothing was sent: a guest on a signed-in op, an op switched off or its
 * hash known dead, a token mint cooling down, the app API's window below its
 * floor, a write with no modhash, or a route that can't serve this call. The
 * runner moves on and records no health.
 */
export function preflight<E extends Error>(e: E): E {
  return mark(e, "preflight");
}

/**
 * A real answer that only looks like a block (a private community, a write
 * Reddit rejected). Another route would say the same, so the runner stops.
 */
export function finalAnswer<E extends Error>(e: E): E {
  return mark(e, "final");
}

/**
 * Reddit's backend failed behind a working route (gql "internal error",
 * code 0, UPSTREAM_TIMEOUT). Reads try the next route without counting a
 * block. The write may have landed, so only one that's harmless to repeat (a
 * vote) does the same.
 */
export function upstream<E extends Error>(e: E): E {
  return mark(e, "upstream");
}

/**
 * Provably not executed: a gql 400 from the router, a 401/403, a persisted
 * query Reddit no longer knows. Even a write that must not repeat may try
 * the next route.
 */
export function refused<E extends Error>(e: E): E {
  return mark(e, "refused");
}

/**
 * A ParseError on a response that came from another URL than the one asked
 * for: a login wall or block page reached by redirect, so the request itself
 * never got a real answer.
 */
export function redirected<E extends Error>(e: E): E {
  return mark(e, "redirected");
}

export function isPreflight(e: unknown): boolean {
  return !!marksOf(e).preflight;
}

export function isFinal(e: unknown): boolean {
  return !!marksOf(e).final;
}

export function isUpstream(e: unknown): boolean {
  return !!marksOf(e).upstream;
}

export function isRefused(e: unknown): boolean {
  return !!marksOf(e).refused;
}

export function isRedirected(e: unknown): boolean {
  return !!marksOf(e).redirected;
}
