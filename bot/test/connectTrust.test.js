import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

import { ConnectTrust } from '../src/lib/core/connectTrust.js';

function sign(secret, raw) {
  return createHmac('sha256', secret).update(`fable-introspect-v1\n${raw}`).digest('hex');
}

/** A trust instance that is registered but never touches the network. */
function registeredTrust() {
  const trust = new ConnectTrust();
  trust.connectUrl = 'https://connect.example.test';
  trust.deploymentId = `dep_${'a'.repeat(24)}`;
  trust.secret = 'b'.repeat(48);
  return trust;
}

const request = { headers: { authorization: 'Bearer dashboard-token' } };

test('a bot accepts a token minted for its own deployment', async () => {
  const trust = registeredTrust();
  trust.introspect = async () => ({
    allowed: true,
    user: { id: '1' },
    audience: trust.deploymentId,
  });

  const decision = await trust.authorizeRequest(request);
  assert.equal(decision.user.id, '1');
});

test('a bot refuses a hub token that names no installation', async () => {
  const trust = registeredTrust();
  trust.introspect = async () => ({
    allowed: true,
    user: { id: '1' },
    audience: null,
  });

  await assert.rejects(trust.authorizeRequest(request), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.reason, 'session_audience');
    return true;
  });
});

test('a bot refuses a token minted for another installation', async () => {
  const trust = registeredTrust();
  trust.introspect = async () => ({
    allowed: true,
    user: { id: '1' },
    audience: `dep_${'c'.repeat(24)}`,
  });

  await assert.rejects(trust.authorizeRequest(request), (error) => {
    assert.equal(error.reason, 'session_audience');
    return true;
  });
});

test('a bot accepts only a correctly signed introspection answer', async () => {
  const trust = registeredTrust();
  const raw = JSON.stringify({
    allowed: true,
    audience: trust.deploymentId,
    user: { id: '1' },
  });
  trust.signedFetch = async () => ({
    ok: true,
    text: async () => raw,
    headers: { get: () => sign(trust.secret, raw) },
  });

  const decision = await trust.introspect('token');
  assert.equal(decision.allowed, true);
  assert.equal(decision.audience, trust.deploymentId);
});

test('a bot refuses an unsigned or forged introspection answer', async () => {
  const trust = registeredTrust();
  const raw = JSON.stringify({
    allowed: true,
    audience: trust.deploymentId,
    user: { id: '1' },
  });
  trust.signedFetch = async () => ({
    ok: true,
    text: async () => raw,
    headers: { get: () => sign('wrong-secret', raw) },
  });

  assert.equal(await trust.introspect('token'), null);
});
