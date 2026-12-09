/**
 * Fable Connect trust client.
 *
 * A self-hosted bot is a *deployment*: Fable Connect issues its id and secret,
 * this module keeps them in `bot/data/deployment.json` and signs every call to
 * the hub. Nothing here decides access on its own; the hub does. This module
 * only executes what the hub decided and reports what Discord tells it.
 *
 * Wire format (must match `Fable Connect/server/trust.js`):
 *   FABLE1\n<METHOD>\n<PATH>\n<timestamp>\n<nonce>\n<sha256-hex(body)>
 *   register proof: fable-register-v1\n<nonce>
 *   policy: fable-policy-v1.<base64url(json)>.<hmac-hex>
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIGN_IN_REQUIRED } from '../shared/messages.js';
import {
  deploymentIdIsInvalid,
  deploymentSecretIsInvalid,
  fableConnectDidNotConfirmThisSession,
  fableConnectDoesNotAllowThisSession,
  fableConnectHeartbeatCouldNotBeVerified,
  fableConnectIsUnreachableTheDashboardIs,
  fableConnectURLIsInvalid,
  reconnectProofIsInvalid,
  reconnectProofIsMissingOrExpired,
  reconnectProofWasAlreadyUsed,
  setupCodeIsMissingOrWrongEnter,
  thisDashboardSessionIsNotValid,
  thisDeploymentIdBelongsToAnotherInstallation,
  thisInstallationIsAlreadyConnected,
  thisInstallationIsAlreadyConnectedUseIts,
  thisInstallationIsLockedByFableConnect,
  thisInstallationIsNotConnectedToFable,
} from './messages.js';

// src/lib/core -> the bot root, so the runtime data stays in bot/data.
const BOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DATA_DIR = path.join(BOT_ROOT, 'data');
const DEPLOYMENT_FILE = path.join(DATA_DIR, 'deployment.json');
const POLICY_FILE = path.join(DATA_DIR, 'connect-policy.json');

/** How often the installation reports in. Short enough to notice a missing endpoint. */
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

/**
 * A dashboard session check is cached this long. It stays short because the hub
 * is the only authority: a revoked session or a ban must take effect quickly.
 */
const INTROSPECT_TTL_MS = 30 * 1000;

const REQUEST_TIMEOUT_MS = 8000;

function hmacHex(secret, value) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8');
  const b = Buffer.from(String(right ?? ''), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** A setup code is shown once in the bot log and proves a first registration. */
function randomSetupCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  const code = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** An error the dashboard API turns into a 403 with a reason. */
export class TrustLockedError extends Error {
  constructor(status, message, reason) {
    super(message);
    this.status = status;
    this.reason = reason ?? null;
  }
}

export class ConnectTrust {
  constructor({ client = null, botId = 'bot', logger = console } = {}) {
    this.client = client;
    this.botId = botId;
    this.logger = logger;

    this.connectUrl = '';
    this.deploymentId = '';
    this.secret = '';
    this.registeredAt = 0;
    this.version = '';
    /** Only set while the installation has never been connected. */
    this.setupCode = '';

    /** Last policy the hub signed, also kept on disk so a restart is not blind. */
    this.policy = null;
    /** Set from the heartbeat answer when the hub refuses this installation. */
    this.lockReason = null;
    this.lastSyncAt = 0;
    this.lastSyncError = '';
    this.failures = 0;

    this.timer = null;
    this.running = false;
    this.introspectCache = new Map();
    /** One-time nonces for reconnect proofs, so a captured proof cannot replay. */
    this.reconnectNonces = new Map();
  }

  get registered() {
    return Boolean(this.connectUrl && this.deploymentId && this.secret);
  }

  async load() {
    try {
      const raw = JSON.parse(await readFile(DEPLOYMENT_FILE, 'utf8'));
      this.connectUrl = String(raw.connectUrl ?? '').replace(/\/+$/, '');
      this.deploymentId = String(raw.deploymentId ?? '');
      this.secret = String(raw.secret ?? '');
      this.registeredAt = Number(raw.registeredAt) || 0;
    } catch {
      // Not connected yet: the dashboard shows the "connect this installation" step.
    }

    try {
      const cached = JSON.parse(await readFile(POLICY_FILE, 'utf8'));
      if (cached && Array.isArray(cached.guilds)) this.policy = cached;
    } catch {
      // No cached policy: everything is allowed until the first heartbeat.
    }

    try {
      const pkg = JSON.parse(await readFile(path.join(BOT_ROOT, 'package.json'), 'utf8'));
      this.version = String(pkg.version ?? '');
    } catch {
      this.version = '';
    }

    if (!this.registered) {
      this.setupCode = randomSetupCode();
      this.logger.log(
        `[connect] Setup code: ${this.setupCode} — enter it in Fable Connect to connect this installation.`,
      );
    }

    return this;
  }

  /** Called once the Discord client is ready. */
  async start() {
    if (this.running) return this;
    this.running = true;
    if (!this.registered) {
      this.logger.log(
        '[connect] This installation is not connected to Fable Connect yet. Open the dashboard and connect it.',
      );
      return this;
    }
    await this.reportSnapshot();
    await this.sync();
    this.scheduleNext();
    return this;
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  scheduleNext() {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.sync().finally(() => this.scheduleNext());
    }, HEARTBEAT_INTERVAL_MS);
    // Do not keep the process alive just for the heartbeat.
    this.timer.unref?.();
  }

  /* ------------------------------------------------------------- registration */

  /**
   * Stores the id and secret Fable Connect issued, and proves acceptance by
   * signing its nonce. A reconnect needs either the current secret or a
   * request signed with it, so a random caller can neither take an installation
   * over nor make it sign an arbitrary nonce.
   */
  async register({ connectUrl, deploymentId, secret, nonce, setupCode, proof = null }) {
    const url = String(connectUrl ?? '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(url)) throw new TrustLockedError(400, fableConnectURLIsInvalid);
    if (!/^dep_[a-z0-9]{20,48}$/.test(String(deploymentId ?? ''))) {
      throw new TrustLockedError(400, deploymentIdIsInvalid);
    }
    if (secret && !/^[A-Za-z0-9_-]{40,80}$/.test(String(secret))) {
      throw new TrustLockedError(400, deploymentSecretIsInvalid);
    }

    const alreadyRegistered = this.registered;
    if (alreadyRegistered) {
      // A reconnect may omit the secret entirely: Fable Connect proves the
      // exchange with a nonce signature, so the key never travels again. A
      // provided secret must still match, and the hub address and deployment
      // id may never be swapped underneath an existing installation.
      if (url !== this.connectUrl) {
        throw new TrustLockedError(
          409,
          thisInstallationIsAlreadyConnected,
        );
      }
      if (String(deploymentId) !== this.deploymentId) {
        throw new TrustLockedError(409, thisDeploymentIdBelongsToAnotherInstallation);
      }
      if (secret) {
        if (!safeEqualHex(this.secret, String(secret))) {
          throw new TrustLockedError(
            409,
            thisInstallationIsAlreadyConnectedUseIts,
          );
        }
      } else {
        // No key is sent on reconnect. The hub must prove it still holds the key,
        // otherwise anybody who can reach this port could reset the connection
        // and use the register response as a signing oracle.
        const timestamp = String(proof?.timestamp ?? '');
        const signature = String(proof?.signature ?? '');
        const age = Math.abs(Date.now() - Number(timestamp));
        if (!signature || !Number.isFinite(age) || age > 5 * 60_000) {
          throw new TrustLockedError(401, reconnectProofIsMissingOrExpired);
        }
        const expected = hmacHex(
          this.secret,
          `fable-reconnect-v1\n${url}\n${String(deploymentId)}\n${timestamp}\n${String(nonce ?? '')}`,
        );
        if (!safeEqualHex(signature, expected)) {
          throw new TrustLockedError(401, reconnectProofIsInvalid);
        }
        const used = String(nonce ?? '');
        if (!used || this.reconnectNonces.has(used)) {
          throw new TrustLockedError(401, reconnectProofWasAlreadyUsed);
        }
        this.reconnectNonces.set(used, Date.now() + 5 * 60_000);
        for (const [value, expiresAt] of this.reconnectNonces) {
          if (expiresAt <= Date.now()) this.reconnectNonces.delete(value);
        }
      }
    } else {
      if (!/^[A-Za-z0-9_-]{40,80}$/.test(String(secret ?? ''))) {
        throw new TrustLockedError(400, deploymentSecretIsInvalid);
      }
      if (!this.setupCode || !safeEqualHex(this.setupCode, String(setupCode ?? ''))) {
        throw new TrustLockedError(
          403,
          setupCodeIsMissingOrWrongEnter,
        );
      }
    }

    this.connectUrl = url;
    this.deploymentId = String(deploymentId);
    if (!alreadyRegistered) this.secret = String(secret);
    this.registeredAt = Date.now();
    this.lockReason = null;
    this.setupCode = '';
    await this.saveDeployment();

    const signature = hmacHex(this.secret, `fable-register-v1\n${String(nonce ?? '')}`);

    if (!this.running) {
      this.running = true;
      await this.reportSnapshot();
      await this.sync();
      this.scheduleNext();
    }

    return { signature, deploymentId: this.deploymentId };
  }

  /** Signs one small public answer, e.g. a team-link lookup, with this deployment. */
  signResponse(domain, data) {
    if (!this.registered) return '';
    return hmacHex(this.secret, `${domain}\n${JSON.stringify(data)}`);
  }

  async saveDeployment() {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(
      DEPLOYMENT_FILE,
      `${JSON.stringify(
        {
          connectUrl: this.connectUrl,
          deploymentId: this.deploymentId,
          secret: this.secret,
          registeredAt: this.registeredAt,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
    await chmod(DEPLOYMENT_FILE, 0o600).catch(() => {});
  }

  /* ------------------------------------------------------------------- policy */

  isGuildBlocked(guildId) {
    const id = String(guildId ?? '');
    return Boolean(id && this.policy?.guilds?.includes(id));
  }

  isUserBlocked(userId) {
    const id = String(userId ?? '');
    return Boolean(id && this.policy?.users?.includes(id));
  }

  policyExpired() {
    return !this.policy || Number(this.policy.expiresAt ?? 0) <= Date.now();
  }

  /** Stores a snapshot only when the signature from the hub verifies. */
  applyPolicy(policy, signature, secret) {
    if (!policy || !signature) return false;
    const parts = String(signature).split('.');
    if (parts.length !== 3 || parts[0] !== 'fable-policy-v1') return false;
    const expected = hmacHex(secret, `fable-policy-v1.${parts[1]}`);
    if (!safeEqualHex(parts[2], expected)) {
      this.logger.warn('[connect] Ignored a policy snapshot with an invalid signature.');
      return false;
    }
    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return false;
    }
    if (!decoded || !Array.isArray(decoded.guilds)) return false;

    const changed = (this.policy?.version ?? -1) !== (decoded.version ?? 0);
    this.policy = decoded;
    void this.savePolicy();
    if (changed) void this.reconcileGuilds();
    return true;
  }

  async savePolicy() {
    if (!this.policy) return;
    try {
      await mkdir(DATA_DIR, { recursive: true });
      await writeFile(POLICY_FILE, `${JSON.stringify(this.policy, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      this.logger.warn('[connect] Could not cache the policy:', error.message);
    }
  }

  /** Leaves servers that the operator blocked while the bot was already in them. */
  async reconcileGuilds() {
    const client = this.client;
    if (!client?.guilds?.cache) return;
    for (const guild of client.guilds.cache.values()) {
      if (!this.isGuildBlocked(guild.id)) continue;
      try {
        await guild.leave();
        this.logger.warn(`[connect] Left blocked server ${guild.id}.`);
      } catch (error) {
        this.logger.warn(`[connect] Could not leave blocked server ${guild.id}:`, error.message);
      }
    }
  }

  /* ------------------------------------------------------------------- sync */

  async signedFetch(pathname, bodyString) {
    const timestamp = Date.now();
    const nonce = randomBytes(12).toString('base64url');
    const canonical = [
      'FABLE1',
      'POST',
      pathname,
      String(timestamp),
      nonce,
      sha256Hex(bodyString),
    ].join('\n');

    return fetch(`${this.connectUrl}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Fable-Deployment': this.deploymentId,
        'X-Fable-Timestamp': String(timestamp),
        'X-Fable-Nonce': nonce,
        'X-Fable-Signature': hmacHex(this.secret, canonical),
      },
      body: bodyString,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async sync() {
    if (!this.registered) return;
    const body = JSON.stringify({
      policyVersion: this.policy?.version ?? 0,
      bots: [this.botId],
      build: this.version,
      guildCount: this.client?.guilds?.cache?.size ?? 0,
    });

    try {
      const response = await this.signedFetch('/api/deployments/heartbeat', body);
      if (!response.ok) {
        throw new Error(`Fable Connect answered ${response.status}.`);
      }
      const raw = await response.text();
      const signature = response.headers.get('x-fable-response-signature') ?? '';
      const expected = hmacHex(this.secret, `fable-heartbeat-v1\n${raw}`);
      if (!signature || !safeEqualHex(signature, expected)) {
        throw new Error(fableConnectHeartbeatCouldNotBeVerified);
      }
      const data = JSON.parse(raw);
      if (data.signature) this.applyPolicy(data.policy, data.signature, this.secret);

      const gate = data.gate ?? {};
      this.lockReason = gate.allowed === false ? String(gate.reason ?? '') : null;
      this.lastSyncAt = Date.now();
      this.lastSyncError = '';
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      this.lastSyncError = error.message;
      // Log once per outage instead of every five minutes.
      if (this.failures === 1) {
        this.logger.warn('[connect] Could not reach Fable Connect:', error.message);
      }
    }
  }

  async reportSnapshot() {
    if (!this.registered) return;
    const guilds = [...(this.client?.guilds?.cache?.values?.() ?? [])].map((guild) => ({
      id: String(guild.id),
      name: String(guild.name ?? '').slice(0, 100),
    }));
    await this.report({ event: 'snapshot', guilds });
  }

  async report(body) {
    if (!this.registered) return;
    try {
      const response = await this.signedFetch('/api/deployments/guilds', JSON.stringify(body));
      if (!response.ok) {
        this.logger.warn('[connect] Could not report a server event:', response.status);
      }
    } catch (error) {
      this.logger.warn('[connect] Could not report a server event:', error.message);
    }
  }

  /* -------------------------------------------------------------- guild hooks */

  /** A blocked server is left immediately, then the join is reported. */
  async onGuildJoin(guild) {
    if (!guild?.id) return;
    if (this.isGuildBlocked(guild.id)) {
      try {
        await guild.leave();
        this.logger.warn(`[connect] Left blocked server ${guild.id}.`);
        return;
      } catch (error) {
        this.logger.warn(`[connect] Could not leave blocked server ${guild.id}:`, error.message);
      }
    }
    await this.report({
      event: 'join',
      guildId: String(guild.id),
      name: String(guild.name ?? '').slice(0, 100),
    });
  }

  async onGuildLeave(guild) {
    if (!guild?.id) return;
    await this.report({ event: 'leave', guildId: String(guild.id) });
  }

  /* ------------------------------------------------------------ introspection */

  /**
   * Asks the hub whether a dashboard session may be used. Returns null when the
   * hub is unreachable, so the caller can fall back to the signed token it
   * already verified locally.
   */
  async introspect(token) {
    const key = sha256Hex(token);
    const cached = this.introspectCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.decision;

    let decision = null;
    try {
      const response = await this.signedFetch(
        '/api/session/introspect',
        // The hub enforces the audience for Fable specifically; other bot
        // packages can keep their compatibility mode while they migrate.
        JSON.stringify({ token, botId: this.botId }),
      );
      if (response.ok) {
        const raw = await response.text();
        const signature = response.headers.get('x-fable-response-signature') ?? '';
        const expected = hmacHex(this.secret, `fable-introspect-v1\n${raw}`);
        // The request is signed, but the answer must be too: an installation
        // reached over plain HTTP must not trust a forged "allowed" answer.
        if (!signature || !safeEqualHex(signature, expected)) {
          decision = null;
        } else {
          const data = JSON.parse(raw);
          decision = {
            allowed: Boolean(data.allowed),
            reason: data.reason ?? null,
            message: data.message ?? null,
            user: data.user ?? null,
            guilds: Array.isArray(data.guilds) ? data.guilds.map(String) : [],
            guildDetails: Array.isArray(data.guildDetails) ? data.guildDetails : [],
            // The installation this token was minted for, or null for a hub
            // session that was never scoped to a bot.
            audience: data.audience ? String(data.audience) : null,
          };
        }
      }
    } catch {
      decision = null;
    }

    if (this.introspectCache.size > 500) this.introspectCache.clear();
    this.introspectCache.set(key, {
      decision,
      expiresAt: Date.now() + INTROSPECT_TTL_MS,
    });
    return decision;
  }

  /**
   * Called by the dashboard API for every request that needs a session.
   *
   * Fable Connect is the only authority: the bot forwards the token and uses the
   * signed answer (user, guilds) instead of trusting the token itself. When the
   * hub cannot answer, the request is refused; there is no offline fallback.
   */
  async authorizeRequest(req) {
    if (this.lockReason) {
      throw new TrustLockedError(
        403,
        thisInstallationIsLockedByFableConnect,
        this.lockReason,
      );
    }
    if (!this.registered) {
      throw new TrustLockedError(503, thisInstallationIsNotConnectedToFable);
    }

    const header = req?.headers?.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) throw new TrustLockedError(401, SIGN_IN_REQUIRED);

    const decision = await this.introspect(token);
    if (!decision) {
      throw new TrustLockedError(
        503,
        fableConnectIsUnreachableTheDashboardIs,
      );
    }
    if (!decision.allowed) {
      throw new TrustLockedError(
        403,
        decision.message || fableConnectDoesNotAllowThisSession,
        decision.reason,
      );
    }
    if (!decision.user?.id) {
      throw new TrustLockedError(401, fableConnectDidNotConfirmThisSession);
    }
    // The hub token is shared with the whole dashboard. Only a token that names
    // this exact installation may change this bot, so a token captured by a
    // different (possibly hostile) installation cannot be replayed here.
    if (decision.audience !== this.deploymentId) {
      throw new TrustLockedError(
        403,
        thisDashboardSessionIsNotValid,
        'session_audience',
      );
    }
    return decision;
  }

  /* ------------------------------------------------------------------ status */

  status() {
    return {
      registered: this.registered,
      setupRequired: !this.registered,
      connectUrl: this.connectUrl || null,
      deploymentId: this.deploymentId || null,
      botId: this.botId,
      version: this.version,
      policyVersion: this.policy?.version ?? 0,
      policyExpiresAt: this.policy?.expiresAt ?? 0,
      policyFresh: !this.policyExpired(),
      blockedGuilds: this.policy?.guilds?.length ?? 0,
      blockedUsers: this.policy?.users?.length ?? 0,
      locked: Boolean(this.lockReason),
      lockReason: this.lockReason,
      lastSyncAt: this.lastSyncAt,
      lastSyncError: this.lastSyncError,
      reportedGuilds: this.client?.guilds?.cache?.size ?? 0,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Singleton                                                                  */
/* -------------------------------------------------------------------------- */

let instance = null;

export function initConnectTrust(options) {
  instance = new ConnectTrust(options);
  return instance;
}

export function getConnectTrust() {
  return instance;
}
