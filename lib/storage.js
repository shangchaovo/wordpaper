'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID, createHash } = require('crypto');
const learningActivity = require('../js/learning-activity');
const stateMerge = require('../js/state-merge');
const reviewPolicyStore = require('./review-policy-store');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch {
  throw new Error('当前 Node.js 不支持 node:sqlite；请使用 Node 22.23.2+ 或 Node 24。');
}

const STATE_NAMESPACES = new Set([
  'settings',
  'uiTheme',
  'customWords',
  'knownWords',
  'reminders',
  'engine',
  'review',
  'seeded',
  'moduleLayout',
  'hiddenModules',
  'petMemoryCursor',
  'petSyncCursor',
  'dragHint',
  'dailyPlan',
  'learningActivity',
]);

const BASELESS_MERGE_NAMESPACES = new Set([
  'review', 'learningActivity', 'knownWords', 'dailyPlan', 'engine',
  'petMemoryCursor', 'petSyncCursor', 'uiTheme', 'moduleLayout',
  'hiddenModules', 'seeded', 'dragHint',
]);
const NOISE_CONFLICT_NAMESPACES = new Set([
  'petMemoryCursor', 'petSyncCursor', 'engine', 'uiTheme',
  'moduleLayout', 'hiddenModules', 'dragHint', 'seeded',
]);
const MERGEABLE_CONFLICT_NAMESPACES = new Set([
  'review', 'dailyPlan', 'knownWords', 'learningActivity',
]);

function openSqlite(dataDir) {
  const databasePath = path.join(dataDir, 'wordpaper.sqlite');
  const db = new DatabaseSync(databasePath);

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -16000;
    PRAGMA temp_store = MEMORY;
    PRAGMA wal_autocheckpoint = 1000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      allow_legacy_import INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS password_credentials (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_state (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      namespace TEXT NOT NULL,
      value_json TEXT NOT NULL CHECK(json_valid(value_json)),
      revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, namespace)
    );

    CREATE TABLE IF NOT EXISTS mini_learning_events (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL, fingerprint TEXT NOT NULL, result_json TEXT, owner_token TEXT, lease_until INTEGER,
      PRIMARY KEY(user_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS user_speech (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      base_url TEXT NOT NULL, model TEXT NOT NULL, voice TEXT NOT NULL,
      key_cipher TEXT NOT NULL, updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_models (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      base_url TEXT NOT NULL,
      protocol TEXT NOT NULL,
      model TEXT NOT NULL,
      key_cipher TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_identities (
      provider TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT,
      email_verified INTEGER NOT NULL DEFAULT 0,
      display_name TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (provider, provider_subject)
    );

    CREATE INDEX IF NOT EXISTS auth_identities_user_id ON auth_identities(user_id);

    CREATE TABLE IF NOT EXISTS email_verifications (
      email_key TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS email_verifications_expires_at ON email_verifications(expires_at);

    CREATE TABLE IF NOT EXISTS oauth_flows (
      state_hash TEXT PRIMARY KEY,
      binding_hash TEXT NOT NULL,
      provider TEXT NOT NULL,
      code_verifier TEXT,
      initiating_session_hash TEXT,
      redirect_uri TEXT NOT NULL,
      next_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS oauth_flows_expires_at ON oauth_flows(expires_at);

    CREATE TABLE IF NOT EXISTS device_flows (
      device_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      challenge TEXT NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const userColumns = db.prepare('PRAGMA table_info(users)').all().map(row => row.name);
  if (!userColumns.includes('role')) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  }
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map(row => row.name);
  if (!sessionColumns.includes('allow_legacy_import')) {
    db.exec('ALTER TABLE sessions ADD COLUMN allow_legacy_import INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionColumns.includes('authenticated_at')) {
    db.exec('ALTER TABLE sessions ADD COLUMN authenticated_at INTEGER NOT NULL DEFAULT 0');
  }
  const oauthFlowColumns = db.prepare('PRAGMA table_info(oauth_flows)').all().map(row => row.name);
  if (!oauthFlowColumns.includes('redirect_uri')) {
    db.exec("ALTER TABLE oauth_flows ADD COLUMN redirect_uri TEXT NOT NULL DEFAULT ''");
  }
  if (!oauthFlowColumns.includes('initiating_session_hash')) {
    db.exec('ALTER TABLE oauth_flows ADD COLUMN initiating_session_hash TEXT');
  }
  if (!oauthFlowColumns.includes('purpose')) {
    db.exec("ALTER TABLE oauth_flows ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'");
  }
  if (!oauthFlowColumns.includes('expected_subject')) {
    db.exec("ALTER TABLE oauth_flows ADD COLUMN expected_subject TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS auth_identity_per_user ON auth_identities(user_id, provider)');
  db.exec(`
    INSERT OR IGNORE INTO password_credentials (user_id, password_hash, created_at, updated_at)
    SELECT id, password_hash, created_at, created_at FROM users
    WHERE password_hash LIKE 'scrypt$%'
  `);

  try { fs.chmodSync(databasePath, 0o600); } catch {}
  return { db, databasePath };
}

function openStorage(dataDir, { databaseUrl = '', modelKey } = {}) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const { db, databasePath } = databaseUrl
    ? { db: require('./postgres-storage').openPostgres(databaseUrl), databasePath: 'supabase-postgres' }
    : openSqlite(dataDir);

  const statements = {
    createUser: db.prepare('INSERT INTO users (username, username_key, password_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id'),
    passwordInsert: db.prepare('INSERT INTO password_credentials (user_id, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'),
    userByKey: db.prepare(`
      SELECT u.id, u.username, u.role, p.password_hash, u.created_at
      FROM users u LEFT JOIN password_credentials p ON p.user_id = u.id
      WHERE u.username_key = ?
    `),
    userById: db.prepare('SELECT id, username, role, created_at FROM users WHERE id = ?'),
    listUsers: db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id'),
    setUserRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
    setUserPassword: db.prepare(`
      INSERT INTO password_credentials (user_id, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at
    `),
    deleteAllUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    setUserPasswordLegacy: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
    identityBySubject: db.prepare(`
      SELECT i.provider, i.provider_subject, i.email, i.email_verified, i.display_name,
             u.id AS user_id, u.username
      FROM auth_identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = ? AND i.provider_subject = ?
    `),
    identityInsert: db.prepare(`
      INSERT INTO auth_identities
        (provider, provider_subject, user_id, email, email_verified, display_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    emailVerificationByEmail: db.prepare(`
      SELECT email_key, code_hash, attempts, created_at, expires_at
      FROM email_verifications WHERE email_key = ?
    `),
    emailVerificationUpsert: db.prepare(`
      INSERT INTO email_verifications
        (email_key, code_hash, attempts, created_at, expires_at)
      VALUES (?, ?, 0, ?, ?)
      ON CONFLICT(email_key) DO UPDATE SET
        code_hash = excluded.code_hash,
        attempts = 0,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
    `),
    emailVerificationIncrement: db.prepare(`
      UPDATE email_verifications SET attempts = attempts + 1 WHERE email_key = ?
    `),
    emailVerificationDelete: db.prepare('DELETE FROM email_verifications WHERE email_key = ?'),
    emailVerificationDeleteClaim: db.prepare('DELETE FROM email_verifications WHERE email_key = ? AND code_hash = ?'),
    emailVerificationsDeleteExpired: db.prepare('DELETE FROM email_verifications WHERE expires_at <= ?'),
    oauthFlowInsert: db.prepare(`
      INSERT INTO oauth_flows
        (state_hash, binding_hash, provider, code_verifier, initiating_session_hash, redirect_uri, next_path, created_at, expires_at, purpose, expected_subject)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    oauthFlowByState: db.prepare(`
      SELECT state_hash, binding_hash, provider, code_verifier, initiating_session_hash, redirect_uri, next_path, expires_at, purpose, expected_subject
      FROM oauth_flows WHERE state_hash = ?
    `),
    oauthFlowDelete: db.prepare('DELETE FROM oauth_flows WHERE state_hash = ?'),
    oauthFlowsDeleteExpired: db.prepare('DELETE FROM oauth_flows WHERE expires_at <= ?'),
    sessionInsert: db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, allow_legacy_import, created_at, expires_at, authenticated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    sessionByHash: db.prepare(`
      SELECT s.token_hash, s.csrf_token, s.allow_legacy_import, s.expires_at, s.authenticated_at, u.id AS user_id, u.username
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `),
    sessionDelete: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    sessionsDeleteExpired: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    stateAll: db.prepare('SELECT namespace, value_json, revision, updated_at FROM user_state WHERE user_id = ?'),
    miniVersions: db.prepare(`SELECT namespace, revision, updated_at FROM user_state WHERE user_id = ? AND
      namespace IN ('review','learningActivity','dailyPlan','customWords','knownWords','settings','uiTheme') ORDER BY namespace`),
    miniPresentation: db.prepare(databaseUrl
      ? `SELECT CASE WHEN namespace='settings' THEN value_json::json ->> 'library' END AS library,
          CASE WHEN namespace='settings' THEN value_json::json ->> 'uiTheme' END AS theme,
          CASE WHEN namespace='uiTheme' THEN value_json END AS standalone FROM user_state WHERE user_id=? AND namespace IN ('settings','uiTheme')`
      : `SELECT CASE WHEN namespace='settings' THEN json_extract(value_json,'$.library') END AS library,
          CASE WHEN namespace='settings' THEN json_extract(value_json,'$.uiTheme') END AS theme,
          CASE WHEN namespace='uiTheme' THEN value_json END AS standalone FROM user_state WHERE user_id=? AND namespace IN ('settings','uiTheme')`),
    stateOne: db.prepare('SELECT value_json, revision, updated_at FROM user_state WHERE user_id = ? AND namespace = ?'),
    stateInsert: db.prepare('INSERT INTO user_state (user_id, namespace, value_json, revision, updated_at) VALUES (?, ?, ?, 1, ?)'),
    stateUpdate: db.prepare('UPDATE user_state SET value_json = ?, revision = ?, updated_at = ? WHERE user_id = ? AND namespace = ?'),
    metaGet: db.prepare('SELECT value FROM app_meta WHERE key = ?'),
    metaInsert: db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING'),
    metaSet: db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    metaDelete: db.prepare('DELETE FROM app_meta WHERE key = ?'),
    stateReplace: db.prepare(`
      INSERT INTO user_state (user_id, namespace, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, namespace) DO UPDATE SET value_json = excluded.value_json,
        revision = excluded.revision, updated_at = CASE WHEN user_state.updated_at >= excluded.updated_at
          THEN user_state.updated_at + 1 ELSE excluded.updated_at END
    `),
  };

  function assertNamespace(namespace) {
    if (!STATE_NAMESPACES.has(namespace)) {
      const error = new Error('unknown state namespace');
      error.code = 'INVALID_NAMESPACE';
      throw error;
    }
  }

  function createUser(username, usernameKey, passwordHash) {
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      // Keep the legacy users.password_hash copy during the compatibility
      // migration, while password_credentials is the authoritative capability.
      const userId = statements.createUser.get(username, usernameKey, passwordHash, now).id;
      statements.passwordInsert.run(userId, passwordHash, now, now);
      db.exec('COMMIT');
      return { id: userId, username };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function findUserByKey(usernameKey) {
    return statements.userByKey.get(usernameKey) || null;
  }

  function findUserById(id) {
    return statements.userById.get(Number(id)) || null;
  }

  function listUsers() {
    return statements.listUsers.all();
  }

  function setUserRole(id, role) {
    statements.setUserRole.run(String(role), Number(id));
    return findUserById(id);
  }

  /* 密码同时写 users 与 password_credentials:登录走后者(LEFT JOIN 优先),
   * 但旧数据/迁移路径仍可能读 users.password_hash,两处必须一致。 */
  function setUserPassword(id, passwordHash) {
    const now = Date.now();
    const userId = Number(id);
    db.exec('BEGIN IMMEDIATE');
    try {
      statements.setUserPassword.run(userId, passwordHash, now, now);
      statements.setUserPasswordLegacy.run(passwordHash, userId);
      statements.deleteAllUserSessions.run(userId);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    return true;
  }

  function getMeta(key) {
    const row = statements.metaGet.get(String(key));
    return row ? row.value : null;
  }

  function setMeta(key, value) {
    statements.metaSet.run(String(key), String(value));
  }

  function cleanIdentityText(value, maxLength) {
    return String(value || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength);
  }

  function findFederatedUser(provider, subject) {
    const identity = statements.identityBySubject.get(provider, subject);
    return identity ? { id: Number(identity.user_id), username: identity.username } : null;
  }

  function findOrCreateFederatedUser(provider, providerSubject, profile) {
    const normalizedProvider = cleanIdentityText(provider, 24).toLowerCase();
    const subject = cleanIdentityText(providerSubject, 255);
    if (!['google', 'github', 'wechat'].includes(normalizedProvider) || !subject) {
      throw new Error('invalid federated identity');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = statements.identityBySubject.get(normalizedProvider, subject);
      if (existing) {
        db.exec('COMMIT');
        return {
          user: { id: Number(existing.user_id), username: existing.username },
          created: false,
        };
      }

      const fallback = { google: 'Google 用户', github: 'GitHub 用户', wechat: '微信用户' }[normalizedProvider];
      const base = cleanIdentityText(profile && profile.displayName, 28) || fallback;
      const username = base.slice(0, 32);
      // Provider-controlled display names must never reserve an email or
      // legacy username. Keep the login key in a separate internal namespace.
      // A detached identity may register again; the old user's login key must
      // not reserve that identity forever after a replacement or unlink.
      const usernameKey = `federated:${normalizedProvider}:${randomUUID()}`;

      const now = Date.now();
      // The legacy column remains NOT NULL for in-place migration, but the
      // absence of password_credentials is what makes this provider-only.
      const userId = statements.createUser.get(username, usernameKey, '', now).id;
      const email = cleanIdentityText(profile && profile.email, 320) || null;
      const displayName = cleanIdentityText(profile && profile.displayName, 120) || null;
      statements.identityInsert.run(
        normalizedProvider, subject, userId, email,
        profile && profile.emailVerified ? 1 : 0,
        displayName, now, now,
      );
      db.exec('COMMIT');
      return { user: { id: userId, username }, created: true };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function accountCredentials(userId) {
    return {
      passwordHash: db.prepare('SELECT password_hash FROM password_credentials WHERE user_id = ?').get(userId)?.password_hash || '',
      identities: db.prepare('SELECT provider, provider_subject, email, display_name FROM auth_identities WHERE user_id = ? ORDER BY provider').all(userId),
    };
  }

  function identityError(code) {
    const error = new Error(code);
    error.code = code;
    error.status = 409;
    return error;
  }

  function bindIdentity(userId, provider, subject, profile, expectedSubject, sessionHash) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const credentials = accountCredentials(userId);
      const current = credentials.identities.find(row => row.provider === provider);
      if ((current?.provider_subject || '') !== expectedSubject) throw identityError('binding_changed');
      const owner = statements.identityBySubject.get(provider, subject);
      if (owner && Number(owner.user_id) !== userId) throw identityError('identity_in_use');
      db.prepare('DELETE FROM auth_identities WHERE user_id = ? AND provider = ?').run(userId, provider);
      const now = Date.now();
      statements.identityInsert.run(provider, subject, userId,
        cleanIdentityText(profile.email, 320) || null, profile.emailVerified ? 1 : 0,
        cleanIdentityText(profile.displayName, 120) || null, now, now);
      if (current && current.provider_subject !== subject) revokeOtherSessions(userId, sessionHash);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function unlinkIdentity(userId, provider, sessionHash, enabledProviders) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const credentials = accountCredentials(userId);
      if (!credentials.identities.some(row => row.provider === provider)) throw identityError('binding_changed');
      const hasAlternative = credentials.passwordHash || credentials.identities.some(row => row.provider !== provider && enabledProviders.includes(row.provider));
      if (!hasAlternative) throw identityError('last_login_method');
      db.prepare('DELETE FROM auth_identities WHERE user_id = ? AND provider = ?').run(userId, provider);
      revokeOtherSessions(userId, sessionHash);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function revokeOtherSessions(userId, keepHash) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepHash);
  }

  function markSessionAuthenticated(sessionHash) {
    db.prepare('UPDATE sessions SET authenticated_at = ? WHERE token_hash = ?').run(Date.now(), sessionHash);
  }

  function createDeviceFlow(deviceHash, userCode, challenge, expiresAt) {
    db.prepare('DELETE FROM device_flows WHERE expires_at <= ?').run(Date.now());
    db.prepare('INSERT INTO device_flows (device_hash, user_code, challenge, expires_at) VALUES (?, ?, ?, ?)').run(deviceHash, userCode, challenge, expiresAt);
  }

  function approveDeviceFlow(userCode, userId) {
    return db.prepare('UPDATE device_flows SET user_id = ? WHERE user_code = ? AND user_id IS NULL AND expires_at > ?').run(userId, userCode, Date.now()).changes === 1;
  }

  function consumeDeviceFlow(deviceHash, challenge, session) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT * FROM device_flows WHERE device_hash = ? AND challenge = ? AND expires_at > ?').get(deviceHash, challenge, Date.now());
      if (row?.user_id) {
        // A failed session write must leave the approved device grant claimable.
        createSession(session.tokenHash, row.user_id, session.csrfToken, session.expiresAt, false);
        db.prepare('DELETE FROM device_flows WHERE device_hash = ?').run(deviceHash);
      }
      db.exec('COMMIT');
      return row ? { userId: row.user_id ? Number(row.user_id) : null } : null;
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  function claimEmailVerification(emailKey, codeHash, expiresAt, cooldownMs) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = Date.now();
      const row = statements.emailVerificationByEmail.get(emailKey);
      const active = row && Number(row.expires_at) > now;
      // Five wrong guesses lock this email until the code expires. Keep the
      // row as a tombstone so requesting a new code cannot reset the counter.
      const cooldown = active && Number(row.attempts) >= 5
        ? Number(row.expires_at) - now
        : active
          ? Math.max(0, Number(cooldownMs) - (now - Number(row.created_at)))
          : 0;
      if (cooldown > 0) {
        db.exec('COMMIT');
        return { claimed: false, retryAfterMs: cooldown };
      }
      statements.emailVerificationUpsert.run(emailKey, codeHash, now, expiresAt);
      db.exec('COMMIT');
      return { claimed: true, retryAfterMs: 0 };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function releaseEmailVerification(emailKey, codeHash) {
    statements.emailVerificationDeleteClaim.run(emailKey, codeHash);
  }

  function consumeEmailVerification(emailKey, codeHash) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = statements.emailVerificationByEmail.get(emailKey);
      if (!row || Number(row.expires_at) <= Date.now()) {
        if (row) statements.emailVerificationDelete.run(emailKey);
        db.exec('COMMIT');
        return false;
      }
      if (Number(row.attempts) >= 5) {
        db.exec('COMMIT');
        return false;
      }
      if (row.code_hash !== codeHash) {
        statements.emailVerificationIncrement.run(emailKey);
        db.exec('COMMIT');
        return false;
      }
      statements.emailVerificationDelete.run(emailKey);
      db.exec('COMMIT');
      return true;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function deleteExpiredEmailVerifications() {
    statements.emailVerificationsDeleteExpired.run(Date.now());
  }

  function createOAuthFlow(stateHash, bindingHash, provider, codeVerifier, initiatingSessionHash, redirectUri, nextPath, expiresAt, purpose = 'login', expectedSubject = '') {
    const now = Date.now();
    statements.oauthFlowInsert.run(
      stateHash, bindingHash, provider, codeVerifier || null, initiatingSessionHash || null,
      redirectUri, nextPath, now, expiresAt, purpose, expectedSubject,
    );
  }

  function consumeOAuthFlow(stateHash, bindingHash, provider, redirectUri) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = statements.oauthFlowByState.get(stateHash);
      const matches = row && row.binding_hash === bindingHash && row.provider === provider && row.redirect_uri === redirectUri;
      if (row && (matches || Number(row.expires_at) <= Date.now())) {
        statements.oauthFlowDelete.run(stateHash);
      }
      db.exec('COMMIT');
      if (!matches || Number(row.expires_at) <= Date.now()) return null;
      return {
        provider: row.provider,
        codeVerifier: row.code_verifier || '',
        initiatingSessionHash: row.initiating_session_hash || '',
        redirectUri: row.redirect_uri,
        nextPath: row.next_path,
        purpose: row.purpose,
        expectedSubject: row.expected_subject,
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function deleteExpiredOAuthFlows() {
    statements.oauthFlowsDeleteExpired.run(Date.now());
  }

  function createSession(tokenHash, userId, csrfToken, expiresAt, allowLegacyImport) {
    const now = Date.now();
    statements.sessionInsert.run(tokenHash, userId, csrfToken, allowLegacyImport ? 1 : 0, now, expiresAt, now);
  }

  function findSession(tokenHash) {
    const row = statements.sessionByHash.get(tokenHash);
    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      statements.sessionDelete.run(tokenHash);
      return null;
    }
    return {
      tokenHash: row.token_hash,
      csrfToken: row.csrf_token,
      allowLegacyImport: Boolean(row.allow_legacy_import),
      expiresAt: Number(row.expires_at),
      authenticatedAt: Number(row.authenticated_at),
      user: { id: Number(row.user_id), username: row.username },
    };
  }

  function deleteSession(tokenHash) {
    statements.sessionDelete.run(tokenHash);
  }

  function deleteExpiredSessions() {
    statements.sessionsDeleteExpired.run(Date.now());
    if (databaseUrl) db.prepare('DELETE FROM auth_rate_limits WHERE expires_at <= statement_timestamp()').run();
  }

  // Each API replica increments the same row using the database clock.
  const authAttempt = databaseUrl && db.prepare(`
    INSERT INTO auth_rate_limits (client_hash, attempts, expires_at)
    VALUES (?, 1, statement_timestamp() + ? * interval '1 millisecond')
    ON CONFLICT(client_hash) DO UPDATE SET
      attempts = CASE WHEN auth_rate_limits.expires_at <= statement_timestamp()
        THEN 1 ELSE LEAST(auth_rate_limits.attempts + 1, ?) END,
      expires_at = CASE WHEN auth_rate_limits.expires_at <= statement_timestamp()
        THEN excluded.expires_at ELSE auth_rate_limits.expires_at END
    RETURNING attempts`);


  function getRevisions(userId) {
    const rows = db.prepare('SELECT namespace, revision FROM user_state WHERE user_id = ?').all(userId);
    return Object.fromEntries(rows.map(row => [row.namespace, Number(row.revision)]));
  }

  // Keep large unchanged values out of both the database result and the HTTP response.
  function getState(userId, knownRevisions = null, { knownUpdatedAt, passive, keys } = {}) {
    const keyList = Array.isArray(keys) ? Array.from(new Set(keys.filter(ns => STATE_NAMESPACES.has(ns)))) : null;
    const keySet = keyList ? new Set(keyList) : null;
    if (!passive && (!keySet || keySet.has('review'))) reviewPolicyStore.reconcile(db, userId);
    const state = {};
    const revisions = {};
    const updatedAt = {};
    if (keyList && !keyList.length) return { state, revisions, updatedAt };
    const known = Object.entries(knownRevisions || {}).filter(([ns, rev]) =>
      STATE_NAMESPACES.has(ns) && (!keySet || keySet.has(ns)) && Number.isSafeInteger(rev) && rev >= 0);
    // A mirror can settle a provisional write at the same revision with a
    // different value. Verify its last local row stamp in addition to revision.
    const skip = knownUpdatedAt ? known.filter(([ns]) => Number.isSafeInteger(knownUpdatedAt[ns]))
      .map(([ns, rev]) => [ns, rev, knownUpdatedAt[ns]]) : known;
    const condition = knownUpdatedAt ? '(namespace = ? AND revision = ? AND updated_at = ?)' : '(namespace = ? AND revision = ?)';
    let rows;
    if (keyList) {
      if (skip.length) {
        const inClause = ' AND namespace IN (' + keyList.map(() => '?').join(',') + ')';
        rows = db.prepare('SELECT namespace, revision, updated_at, CASE WHEN ' +
          skip.map(() => condition).join(' OR ') +
          ' THEN NULL ELSE value_json END AS value_json FROM user_state WHERE user_id = ?' + inClause)
          .all(...skip.flat(), userId, ...keyList);
      } else if (keyList.length === 1) {
        const row = statements.stateOne.get(userId, keyList[0]);
        rows = row ? [{ namespace: keyList[0], ...row }] : [];
      } else {
        const inClause = ' AND namespace IN (' + keyList.map(() => '?').join(',') + ')';
        rows = db.prepare('SELECT namespace, revision, updated_at, value_json FROM user_state WHERE user_id = ?' + inClause)
          .all(userId, ...keyList);
      }
    } else {
      rows = skip.length
        ? db.prepare('SELECT namespace, revision, updated_at, CASE WHEN ' +
            skip.map(() => condition).join(' OR ') +
            ' THEN NULL ELSE value_json END AS value_json FROM user_state WHERE user_id = ?').all(...skip.flat(), userId)
        : statements.stateAll.all(userId);
    }
    const seen = new Set();
    for (const row of rows) {
      seen.add(row.namespace);
      if (row.value_json === null || !STATE_NAMESPACES.has(row.namespace)) continue;
      state[row.namespace] = JSON.parse(row.value_json);
      revisions[row.namespace] = Number(row.revision);
      updatedAt[row.namespace] = Number(row.updated_at);
    }
    const missing = known.filter(([ns, rev]) => rev > 0 && !seen.has(ns)).map(([ns]) => ns);
    return { state, revisions, updatedAt, ...(missing.length ? { missing } : {}) };
  }

  function getStateRow(userId, namespace) {
    assertNamespace(namespace);
    const row = statements.stateOne.get(userId, namespace);
    return row ? { raw: row.value_json, revision: Number(row.revision), updatedAt: Number(row.updated_at) } : null;
  }

  function writeState(userId, namespace, value, expectedRevision, queueForUpstream = false, includeRaw = false) {
    assertNamespace(namespace);
    let serialized = JSON.stringify(value);
    if (serialized === undefined) {
      const error = new Error('state value must be JSON serializable');
      error.code = 'INVALID_STATE';
      throw error;
    }

    if (db.beginUserState) db.beginUserState(userId);
    else db.exec('BEGIN IMMEDIATE');
    try {
      const current = statements.stateOne.get(userId, namespace);
      const currentRevision = current ? Number(current.revision) : 0;
      if (namespace === 'learningActivity') {
        value = learningActivity.merge(current ? JSON.parse(current.value_json) : null, value);
        serialized = JSON.stringify(value);
      } else if (currentRevision !== expectedRevision) {
        const accepted = current ? JSON.parse(current.value_json) : null;
        const canceled = namespace === 'review' && require('./mini-learning').rejectedNotebookEvents(value, accepted);
        if (canceled) {
          miniLearningTransaction(userId, tx => {
            const previous = tx.get('learningActivity', {});
            const merged = learningActivity.merge(previous, canceled);
            if (JSON.stringify(previous) !== JSON.stringify(merged)) tx.put('learningActivity', merged, Date.now());
          });
          db.exec('COMMIT');
        } else db.exec('ROLLBACK');
        return { conflict: true, revision: currentRevision, updatedAt: current ? Number(current.updated_at) : 0, value: accepted };
      }

      const now = Date.now();
      const revision = currentRevision + 1;
      if (current) statements.stateUpdate.run(serialized, revision, now, userId, namespace);
      else statements.stateInsert.run(userId, namespace, serialized, now);
      if (queueForUpstream) {
        const queue = JSON.parse(metaGet('upstream_queue') || '{}');
        const entry = queue[namespace] || { baseRevision: expectedRevision, baseValue: current ? JSON.parse(current.value_json) : null };
        queue[namespace] = { ...entry, value, savedAt: now };
        metaSet('upstream_queue', JSON.stringify(queue));
      }
      db.exec('COMMIT');
      return { conflict: false, revision, updatedAt: now, ...(namespace === 'learningActivity' ? { value } : {}), ...(includeRaw ? { raw: serialized } : {}) };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function putState(userId, namespace, value, expectedRevision, queueForUpstream = false) {
    return writeState(userId, namespace, value, expectedRevision, queueForUpstream, false);
  }

  function queueState(userId, namespace, value, expectedRevision) {
    return writeState(userId, namespace, value, expectedRevision, true, true);
  }

  // Mobile actions change the desktop's review, activity and plan together. The
  // same account lock backs putState, including the first write to a namespace.
  function miniLearningTransaction(userId, work) {
    const nested = db.isTransaction === true;
    if (nested) {
      db.exec('SAVEPOINT mini_learning');
      if (databaseUrl) db.prepare('SELECT id FROM users WHERE id=? FOR UPDATE').get(userId);
    } else if (db.beginUserState) db.beginUserState(userId);
    else db.exec('BEGIN IMMEDIATE');
    try {
      const tx = {
        get(namespace, fallback) {
          assertNamespace(namespace);
          const row = statements.stateOne.get(userId, namespace);
          return row ? JSON.parse(row.value_json) : fallback;
        },
        put(namespace, value, at) {
          assertNamespace(namespace);
          db.prepare(`INSERT INTO user_state(user_id,namespace,value_json,revision,updated_at)
            VALUES(?,?,?,1,?) ON CONFLICT(user_id,namespace) DO UPDATE SET
            value_json=excluded.value_json, revision=user_state.revision+1, updated_at=excluded.updated_at`)
            .run(userId, namespace, JSON.stringify(value), at);
        },
        receipt(id) {
          return db.prepare('SELECT fingerprint, result_json, owner_token, lease_until FROM mini_learning_events WHERE user_id=? AND event_id=?')
            .get(userId, id);
        },
        claim(id, fingerprint, owner, expiresAt) {
          db.prepare(`INSERT INTO mini_learning_events(user_id,event_id,fingerprint,owner_token,lease_until) VALUES(?,?,?,?,?)
            ON CONFLICT(user_id,event_id) DO UPDATE SET owner_token=excluded.owner_token, lease_until=excluded.lease_until`)
            .run(userId, id, fingerprint, owner, expiresAt);
        },
        finish(id, owner, result) {
          return db.prepare('UPDATE mini_learning_events SET result_json=?,owner_token=NULL,lease_until=NULL WHERE user_id=? AND event_id=? AND owner_token=?')
            .run(JSON.stringify(result), userId, id, owner).changes === 1;
        },
        release(id, owner) {
          db.prepare('DELETE FROM mini_learning_events WHERE user_id=? AND event_id=? AND owner_token=?').run(userId, id, owner);
        },
        remember(id, fingerprint, result = null) {
          db.prepare('INSERT INTO mini_learning_events(user_id,event_id,fingerprint,result_json) VALUES(?,?,?,?)')
            .run(userId, id, fingerprint, result === null ? null : JSON.stringify(result));
        },
      };
      const result = work(tx);
      db.exec(nested ? 'RELEASE mini_learning' : 'COMMIT');
      return result;
    } catch (error) {
      try { db.exec(nested ? 'ROLLBACK TO mini_learning; RELEASE mini_learning' : 'ROLLBACK'); } catch {}
      throw error;
    }
  }

  function reconcileReviews(skipAccount) {
    for (const row of db.prepare("SELECT user_id FROM user_state WHERE namespace='review'").all()) {
      if (!skipAccount?.(row.user_id)) reviewPolicyStore.reconcile(db, row.user_id);
    }
  }

  function claimCompanionOwner(userId) {
    const key = 'companion_owner_user_id';
    statements.metaInsert.run(key, String(userId));
    const row = statements.metaGet.get(key);
    return Boolean(row && row.value === String(userId));
  }

  // 主账号镜像(卫星模式)使用的通用元数据读写。
  function metaGet(key) {
    const row = statements.metaGet.get(key);
    return row ? row.value : null;
  }
  function metaSet(key, value) { statements.metaSet.run(key, String(value)); }
  function metaDelete(key) { statements.metaDelete.run(key); }

  // 镜像写入:以上游 revision 为准整体覆盖,不走 optimistic concurrency。
  function replaceState(userId, namespace, value, revision) {
    assertNamespace(namespace);
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error('state value must be JSON serializable');
    statements.stateReplace.run(userId, namespace, serialized, Math.max(0, Number(revision) || 0), Date.now());
  }

  // The companion is another SQLite writer. Queue checks and acknowledgement
  // must share a transaction with state writes so native answers cannot vanish
  // between a cloud response and a local cache replacement.
  function settleQueuedState(userId, namespace, sent, result) {
    let archived = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const queue = JSON.parse(metaGet('upstream_queue') || '{}');
      if (namespace === 'learningActivity') {
        const current = statements.stateOne.get(userId, namespace);
        const received = result.value || sent.value;
        const merged = learningActivity.merge(received, queue[namespace]?.value || (current && JSON.parse(current.value_json)));
        replaceState(userId, namespace, merged, result.revision);
        if (result.conflict || JSON.stringify(merged) !== JSON.stringify(received)) queue[namespace] = { value: merged, baseRevision: result.revision };
        else delete queue[namespace];
      } else if (result.conflict && JSON.stringify(result.value) !== JSON.stringify(sent.value)) {
        // Keep each genuine conflict for this account. A PUT whose reply was
        // lost can also yield 409; an identical cloud value acknowledges it.
        const latest = queue[namespace];
        const canMerge = Boolean(latest) && (Object.hasOwn(latest, 'baseValue') || BASELESS_MERGE_NAMESPACES.has(namespace));
        const meta = {
          localUpdatedAt: Number(latest?.savedAt) || Date.now(),
          remoteUpdatedAt: Number(result.updatedAt) || 0,
        };
        const merged = canMerge
          ? stateMerge.merge(namespace, Object.hasOwn(latest, 'baseValue') ? latest.baseValue : null, latest.value, result.value, meta)
          : { conflict: true };
        if (merged.conflict) {
          archived = true;
          if (latest) metaSet(conflictPrefix(userId) + randomUUID(), JSON.stringify({
            namespace, value: latest.value, savedAt: Date.now(), serverRevision: result.revision,
          }));
          replaceState(userId, namespace, result.value, result.revision);
          delete queue[namespace];
        } else if (JSON.stringify(merged.value) === JSON.stringify(result.value)) {
          // Upstream already holds the winning merged value; settle locally without a redundant PUT.
          replaceState(userId, namespace, result.value, result.revision);
          delete queue[namespace];
        } else {
          // Keep the merged edit durable until the conditional PUT succeeds.
          replaceState(userId, namespace, merged.value, result.revision + 1);
          queue[namespace] = {
            baseRevision: result.revision,
            baseValue: result.value,
            value: merged.value,
            savedAt: Number(latest.savedAt) || Date.now(),
          };
        }
      } else if (queue[namespace]?.baseRevision === sent.baseRevision && JSON.stringify(queue[namespace].value) === JSON.stringify(sent.value)) {
        replaceState(userId, namespace, sent.value, result.revision);
        delete queue[namespace];
      } else if (queue[namespace]) {
        queue[namespace].baseRevision = result.revision;
        queue[namespace].baseValue = sent.value;
      }
      if (Object.keys(queue).length) metaSet('upstream_queue', JSON.stringify(queue));
      else metaDelete('upstream_queue');
      db.exec('COMMIT');
      return archived ? 'conflict' : queue[namespace] ? 'retry' : 'synced';
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  function replaceUnqueuedState(userId, namespace, value, revision) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const queue = JSON.parse(metaGet('upstream_queue') || '{}');
      const current = statements.stateOne.get(userId, namespace);
      if (!queue[namespace] && (!current || Number(current.revision) < revision)) replaceState(userId, namespace, value, revision);
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  // Check and change the pairing in the same write transaction used by the
  // companion. An answer arriving from another process cannot cross accounts.
  function changePairing(previous, next, initialState) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const stored = JSON.parse(metaGet('upstream_pairing') || 'null');
      if (JSON.stringify(stored) !== JSON.stringify(previous)) {
        throw Object.assign(new Error('连接已更改，请刷新后重试'), { status: 409 });
      }
      const switching = !next || !previous || previous.localUserId !== next.localUserId;
      if (switching && Object.keys(JSON.parse(metaGet('upstream_queue') || '{}')).length) {
        throw Object.assign(new Error('还有待同步的改动，请联网同步后再断开或更换账号'), { status: 409 });
      }
      if (next) {
        if (initialState) {
          const queue = JSON.parse(metaGet('upstream_queue') || '{}');
          const revisions = getRevisions(next.localUserId);
          if (Object.entries(revisions).some(([ns, rev]) => !queue[ns] && !(initialState.revisions[ns] >= rev))) {
            throw Object.assign(new Error('云端与本机版本不一致，请核对账号迁移结果后重试'), { status: 409 });
          }
          for (const [ns, value] of Object.entries(initialState.state)) {
            if (STATE_NAMESPACES.has(ns) && !queue[ns]) replaceState(next.localUserId, ns, value, initialState.revisions[ns]);
          }
        }
        metaSet('upstream_pairing', JSON.stringify(next));
      } else if (previous) {
        if (accountCredentials(previous.localUserId).passwordHash.startsWith('mirror$')) deleteUser(previous.localUserId);
        metaDelete('upstream_pairing');
        metaDelete('upstream_queue');
      }
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  function conflictPrefix(userId) {
    const pair = JSON.parse(metaGet('upstream_pairing') || 'null');
    if (!pair || pair.localUserId !== userId) throw new Error('账号已更改');
    const owner = createHash('sha256').update(JSON.stringify([pair.url, pair.user.id])).digest('hex');
    return 'mirror_conflict:' + owner + ':';
  }

  function mirrorConflicts(userId, countOnly = false) {
    const prefix = conflictPrefix(userId);
    // substr uses a literal prefix, including its underscore.
    const condition = ' WHERE substr(key,1,?) = ?';
    if (countOnly) return Number(db.prepare('SELECT COUNT(*) AS count FROM app_meta' + condition).get(prefix.length, prefix).count);
    return db.prepare('SELECT key, value FROM app_meta' + condition).all(prefix.length, prefix)
      .map(row => ({ id: row.key.slice(prefix.length), ...JSON.parse(row.value) })).sort((a, b) => a.savedAt - b.savedAt);
  }

  function dismissMirrorConflict(userId, id) {
    if (/^[0-9a-f-]{36}$/.test(id)) metaDelete(conflictPrefix(userId) + id);
  }

  function dismissAllMirrorConflicts(userId) {
    const prefix = conflictPrefix(userId);
    db.prepare('DELETE FROM app_meta WHERE substr(key,1,?) = ?').run(prefix.length, prefix);
  }

  function reconcileMirrorConflicts(userId) {
    let prefix;
    try { prefix = conflictPrefix(userId); } catch { return { cleared: 0, merged: 0 }; }
    let cleared = 0;
    let mergedCount = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = db.prepare('SELECT key, value FROM app_meta WHERE substr(key,1,?) = ?').all(prefix.length, prefix);
      if (!rows.length) {
        db.exec('COMMIT');
        return { cleared: 0, merged: 0 };
      }
      const copies = rows.map(row => {
        let parsed = null;
        try { parsed = JSON.parse(row.value); } catch {}
        return { key: row.key, copy: parsed };
      }).sort((a, b) => (Number(a.copy?.savedAt) || 0) - (Number(b.copy?.savedAt) || 0));

      const queue = JSON.parse(metaGet('upstream_queue') || '{}');
      let queueChanged = false;

      for (const { key, copy } of copies) {
        const ns = copy?.namespace;
        if (!ns || !STATE_NAMESPACES.has(ns)) continue;
        if (NOISE_CONFLICT_NAMESPACES.has(ns)) {
          metaDelete(key);
          cleared++;
          continue;
        }
        if (!MERGEABLE_CONFLICT_NAMESPACES.has(ns)) continue;

        const row = statements.stateOne.get(userId, ns);
        const currentVal = row ? JSON.parse(row.value_json) : null;
        const currentRev = row ? Number(row.revision) : 0;
        const currentUpdatedAt = row ? Number(row.updated_at) : 0;
        const meta = {
          localUpdatedAt: Number(copy.savedAt) || 0,
          remoteUpdatedAt: currentUpdatedAt,
        };

        let merged;
        if (ns === 'learningActivity') {
          merged = { value: learningActivity.merge(currentVal, copy.value) };
        } else if (currentVal == null) {
          merged = { value: copy.value };
        } else {
          merged = stateMerge.merge(ns, null, copy.value, currentVal, meta);
        }

        if (merged && !merged.conflict) {
          const nextSerialized = JSON.stringify(merged.value);
          if (!row || nextSerialized !== row.value_json) {
            const now = Date.now();
            const nextRev = currentRev + 1;
            if (row) statements.stateUpdate.run(nextSerialized, nextRev, now, userId, ns);
            else statements.stateInsert.run(userId, ns, nextSerialized, now);
            const existingEntry = queue[ns] || { baseRevision: currentRev, baseValue: currentVal };
            queue[ns] = { ...existingEntry, value: merged.value, savedAt: now };
            queueChanged = true;
            mergedCount++;
          }
          metaDelete(key);
          cleared++;
        }
      }

      if (queueChanged) metaSet('upstream_queue', JSON.stringify(queue));
      db.exec('COMMIT');
      return { cleared, merged: mergedCount };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  // 断开主账号时用:整棵删除本机影子账号及其全部数据(上游不受影响)。
  function deleteUser(userId) {
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }

  function companionAvailableForUser(userId) {
    const row = statements.metaGet.get('companion_owner_user_id');
    return !row || row.value === String(userId);
  }

  function close() {
    if (!databaseUrl) {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    }
    db.close();
  }

  return {
    databasePath,
    miniLearningTransaction,
    getMiniLearningVersions: userId => statements.miniVersions.all(userId),
    getMiniPresentation(userId) {
      const rows = statements.miniPresentation.all(userId);
      const settings = rows.find(row => row.library != null || row.theme != null);
      const standalone = rows.find(row => row.standalone != null);
      return { library: settings?.library, theme: standalone ? JSON.parse(standalone.standalone) : settings?.theme };
    },
    createMiniExamples: complete => require('./word-examples').createExampleService({ db, complete }),
    createWechatMini: options => require('./wechat-mini').createWechatMini({ ...options, db, postgres: Boolean(databaseUrl) }),
    desktopCloudStore: origin => require('./desktop-cloud').openDesktopCloud(db, dataDir, origin),
    speech: require('./speech-provider').createSpeechStore(db, dataDir, modelKey),
    models: require('./ai-model').createModelStore(db, dataDir, modelKey),
    claimAuthAttempt: authAttempt ? (hash, windowMs, limit) => authAttempt.get(hash, windowMs, limit + 1).attempts <= limit : null,
    check: () => databaseUrl ? db.prepare(`
      SELECT v.version FROM wordpaper.api_schema v
      LEFT JOIN wordpaper.users u ON FALSE
      LEFT JOIN wordpaper.sessions s ON FALSE
      LEFT JOIN wordpaper.auth_identities i ON FALSE
      LEFT JOIN wordpaper.auth_rate_limits rates ON FALSE
      LEFT JOIN wordpaper.user_state st ON FALSE`).get() : db.prepare('SELECT 1').get(),
    reconcileReviews,
    createUser,
    findUserByKey,
    findUserById,
    listUsers,
    setUserRole,
    setUserPassword,
    getMeta,
    setMeta,
    findFederatedUser,
    findOrCreateFederatedUser,
    accountCredentials,
    bindIdentity,
    unlinkIdentity,
    markSessionAuthenticated,
    createDeviceFlow,
    approveDeviceFlow,
    consumeDeviceFlow,
    claimEmailVerification,
    releaseEmailVerification,
    consumeEmailVerification,
    deleteExpiredEmailVerifications,
    createOAuthFlow,
    consumeOAuthFlow,
    deleteExpiredOAuthFlows,
    createSession,
    findSession,
    deleteSession,
    deleteExpiredSessions,
    getState,
    getStateRow,
    getRevisions,
    getSettingsRow(userId) {
      const row = statements.stateOne.get(userId, 'settings');
      return row ? { value: JSON.parse(row.value_json), revision: Number(row.revision), updatedAt: Number(row.updated_at) } : null;
    },
    changePairing,
    mirrorConflicts,
    dismissMirrorConflict,
    dismissAllMirrorConflicts,
    reconcileMirrorConflicts,
    supportsNamespace: ns => STATE_NAMESPACES.has(ns),
    putState,
    queueState,
    replaceState,
    replaceUnqueuedState,
    settleQueuedState,
    deleteUser,
    metaGet,
    metaSet,
    metaDelete,
    claimCompanionOwner,
    companionAvailableForUser,
    close,
  };
}

module.exports = { openStorage, STATE_NAMESPACES };
