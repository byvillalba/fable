import assert from 'node:assert/strict';
import test from 'node:test';
import { MODULE_IDS } from '../src/lib/core/dashboardAccess.js';
import { ROUTE_TABLE } from '../src/routes/index.js';
import { matchRoute } from '../src/routes/match.js';

/**
 * The route table is the only way a dashboard request reaches code, so these
 * checks are the safety net for the access gate: a new server route cannot be
 * added without deciding which dashboard area may open it.
 */

test('every route answers at least one method and has a handler', () => {
  for (const route of ROUTE_TABLE) {
    assert.ok(Array.isArray(route.methods) && route.methods.length, `methods: ${route.path}`);
    for (const method of route.methods) {
      assert.match(method, /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/, `method: ${route.path}`);
    }
    assert.equal(typeof route.handler, 'function', `handler: ${route.path}`);
    assert.ok(route.path.startsWith('/'), `path: ${route.path}`);
  }
});

test('no two routes claim the same method and path', () => {
  const seen = new Set();
  for (const route of ROUTE_TABLE) {
    for (const method of route.methods) {
      const key = `${method} ${route.path}`;
      assert.equal(seen.has(key), false, `duplicate route: ${key}`);
      seen.add(key);
    }
  }
});

test('every server route declares the dashboard area it belongs to', () => {
  for (const route of ROUTE_TABLE) {
    if (!route.path.startsWith('/api/guilds/:guildId')) continue;
    const declared = Boolean(route.module) || route.shared === true || route.ownerOnly === true;
    assert.equal(
      declared,
      true,
      `${route.path} needs "module", "shared" or "ownerOnly" - the gate rejects it otherwise`,
    );
    // A route cannot be both restricted and shared.
    assert.equal(
      Boolean(route.module) && (route.shared === true || route.ownerOnly === true),
      false,
      `${route.path} must not combine module with shared/ownerOnly`,
    );
  }
});

test('every declared module is a real dashboard area', () => {
  for (const route of ROUTE_TABLE) {
    if (!route.module) continue;
    assert.ok(MODULE_IDS.includes(route.module), `unknown module "${route.module}" on ${route.path}`);
  }
});

test('a path parameter appears only once per route', () => {
  for (const route of ROUTE_TABLE) {
    const names = route.path
      .split('/')
      .filter((segment) => segment.startsWith(':'))
      .map((segment) => segment.slice(1));
    assert.equal(new Set(names).size, names.length, `duplicate parameter on ${route.path}`);
  }
});

test('the matcher resolves parameters and rejects other methods', () => {
  const ok = matchRoute(ROUTE_TABLE, 'POST', '/api/guilds/123/team/members/456');
  assert.ok(ok, 'expected the team member route to match');
  assert.equal(ok.route.path, '/api/guilds/:guildId/team/members/:userId');
  assert.equal(ok.params.guildId, '123');
  assert.equal(ok.params.userId, '456');
  // The handlers keep decoding, so the raw segment is what they receive.
  assert.equal(ok.captures[1], '123');
  assert.equal(ok.captures[2], '456');

  assert.equal(matchRoute(ROUTE_TABLE, 'GET', '/api/guilds/123/team/members/456'), null);
  assert.equal(matchRoute(ROUTE_TABLE, 'DELETE', '/api/guilds/123/overview'), null);
  assert.equal(matchRoute(ROUTE_TABLE, 'GET', '/api/unknown'), null);
});

test('parameter constraints from the old regex routes still apply', () => {
  assert.ok(matchRoute(ROUTE_TABLE, 'GET', `/api/team-link/${'a'.repeat(20)}`));
  assert.equal(matchRoute(ROUTE_TABLE, 'GET', '/api/team-link/short'), null);
  assert.ok(matchRoute(ROUTE_TABLE, 'DELETE', '/api/admin/owners/123456789012345'));
  assert.equal(matchRoute(ROUTE_TABLE, 'DELETE', '/api/admin/owners/abc'), null);
  assert.ok(matchRoute(ROUTE_TABLE, 'POST', '/api/guilds/1/applications/2/accept'));
  assert.equal(matchRoute(ROUTE_TABLE, 'POST', '/api/guilds/1/applications/2/maybe'), null);
});
