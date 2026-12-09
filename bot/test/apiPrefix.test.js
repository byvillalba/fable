import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveApiPath } from '../src/http/server.js';

test('without a prefix every path stays untouched', () => {
  assert.equal(resolveApiPath('/api/health', ''), '/api/health');
  assert.equal(resolveApiPath('/v1/fable/health', ''), '/v1/fable/health');
});

test('the prefix answers the API routes', () => {
  assert.equal(resolveApiPath('/v1/fable/health', '/v1/fable'), '/api/health');
  assert.equal(resolveApiPath('/v1/fable', '/v1/fable'), '/api/');
  assert.equal(resolveApiPath('/v1/fable/connect/register', '/v1/fable'), '/api/connect/register');
});

test('an explicit api segment behind the prefix is not doubled', () => {
  assert.equal(resolveApiPath('/v1/fable/api/health', '/v1/fable'), '/api/health');
  assert.equal(
    resolveApiPath('/v1/fable/api/connect/register', '/v1/fable'),
    '/api/connect/register',
  );
});

test('paths that only look similar stay untouched', () => {
  assert.equal(resolveApiPath('/v1/fablex/health', '/v1/fable'), '/v1/fablex/health');
  assert.equal(resolveApiPath('/v1/other/health', '/v1/fable'), '/v1/other/health');
});
