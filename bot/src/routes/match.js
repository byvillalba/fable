/**
 * Matches a request against the dashboard route table.
 *
 * A path pattern is a plain URL path where a segment starting with `:` is a
 * parameter: `/api/guilds/:guildId/team/members/:userId`. Parameters stay
 * URL-encoded, exactly as the old regex routes captured them, so the handlers
 * keep decoding them themselves.
 */

/** Splits a pattern once, when the module loads, instead of per request. */
export function compileRoute(route) {
  return {
    ...route,
    segments: route.path.split('/'),
  };
}

/**
 * Returns the matching route with the parameters by name and the capture list
 * the handlers expect (`captures[1]` is the first parameter, like a regex
 * match).
 */
export function matchRoute(routes, method, pathname) {
  const segments = pathname.split('/');

  for (const route of routes) {
    if (!route.methods.includes(method)) continue;
    if (route.segments.length !== segments.length) continue;

    const params = {};
    const captures = [pathname];
    let matched = true;

    for (let index = 0; index < segments.length; index += 1) {
      const expected = route.segments[index];
      const actual = segments[index];

      if (expected.startsWith(':')) {
        if (!actual) {
          matched = false;
          break;
        }
        const name = expected.slice(1);
        const pattern = route.paramPatterns?.[name];
        // A few ids were constrained by the old regexes; keep that check.
        if (pattern && !pattern.test(actual)) {
          matched = false;
          break;
        }
        params[name] = actual;
        captures.push(actual);
        continue;
      }

      if (expected !== actual) {
        matched = false;
        break;
      }
    }

    if (matched) return { route, params, captures };
  }

  return null;
}
