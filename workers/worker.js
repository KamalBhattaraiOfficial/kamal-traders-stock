const SESSION_COOKIE = "__Host-kamal_stock_session";
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 10;
const MAX_STATE_BYTES = 2 * 1024 * 1024;
const PASSWORD_ITERATIONS = 310000;
const MIN_PASSWORD_LENGTH = 10;
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...headers
    }
  });
}

function dbReady(env) {
  return !!env.STOCK_DB;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64(value) {
  const base64 = value.replace(/-/g,"+").replace(/_/g,"/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)), character => character.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyPassword(password, encodedHash) {
  const [scheme, iterationText, saltText, expectedText] = String(encodedHash || "").split("$");
  const iterations = Number(iterationText);
  if (scheme !== "pbkdf2_sha256" || !Number.isInteger(iterations) ||
      iterations < 100000 || iterations > 1000000 || !saltText || !expectedText) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt: fromBase64(saltText),
    iterations
  }, key, 256);
  return constantTimeEqual(base64Url(new Uint8Array(bits)), expectedText);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt,
    iterations: PASSWORD_ITERATIONS
  }, key, 256);
  return `pbkdf2_sha256$${PASSWORD_ITERATIONS}$${base64Url(salt)}$${base64Url(new Uint8Array(bits))}`;
}

async function configuredPasswordHash(env) {
  const stored = await env.STOCK_DB.prepare(
    "SELECT password_hash FROM password_credentials WHERE id = 1"
  ).first();
  return stored?.password_hash || env.AUTH_PASSWORD_HASH || "";
}

function cookieValue(request) {
  const cookies = request.headers.get("Cookie") || "";
  const match = cookies.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]+)`));
  return match ? match[1] : "";
}

function setSessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_IDLE_MS / 1000}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function sameOrigin(request) {
  return request.headers.get("Origin") === new URL(request.url).origin;
}

async function readJson(request, maxBytes = 32 * 1024) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > maxBytes) return {error:json({error:"Request is too large."},413)};
  let text;
  try { text = await request.text() }
  catch { return {error:json({error:"Could not read the request body."},400)} }
  if (encoder.encode(text).length > maxBytes) return {error:json({error:"Request is too large."},413)};
  try { return {value:JSON.parse(text)} }
  catch { return {error:json({error:"Request body must be valid JSON."},400)} }
}

function validStockData(data) {
  return !!data && typeof data === "object" &&
    Array.isArray(data.items) && Array.isArray(data.categories) &&
    (data.supplierRates === undefined || Array.isArray(data.supplierRates));
}

async function authenticate(request, env) {
  const token = cookieValue(request);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const now = Date.now();
  const session = await env.STOCK_DB.prepare(
    "SELECT username, expires_at FROM sessions WHERE token_hash = ?"
  ).bind(tokenHash).first();
  if (!session || session.expires_at <= now) {
    await env.STOCK_DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  const expiresAt = now + SESSION_IDLE_MS;
  const update = await env.STOCK_DB.prepare(
    "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ? AND expires_at > ?"
  ).bind(now, expiresAt, tokenHash, now).run();
  if (update.meta?.changes !== 1) return null;
  return {username:session.username,tokenHash};
}

async function loadState(env) {
  return env.STOCK_DB.prepare(
    "SELECT data_json, revision, updated_at FROM stock_state WHERE id = 1"
  ).first();
}

function stateResponse(row) {
  return json({data:JSON.parse(row.data_json),revision:row.revision,updatedAt:row.updated_at});
}

async function login(request, env) {
  if (!sameOrigin(request)) return json({error:"Request origin is not allowed."},403);
  if (!dbReady(env)) return json({error:"Database is not configured."},503);
  const passwordHash = await configuredPasswordHash(env);
  if (!env.AUTH_USERNAME || !passwordHash) return json({error:"Sign-in is not configured."},503);
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;
  if (!body || typeof body.username !== "string" || typeof body.password !== "string" ||
      body.username.length > 100 || body.password.length > 1024)
    return json({error:"Enter a valid username and password."},400);

  const now = Date.now();
  const sourceHash = await sha256(request.headers.get("CF-Connecting-IP") || "unknown");
  await env.STOCK_DB.prepare("DELETE FROM login_attempts WHERE attempted_at < ?")
    .bind(now - LOGIN_WINDOW_MS).run();
  const count = await env.STOCK_DB.prepare(
    "SELECT COUNT(*) AS count FROM login_attempts WHERE source_hash = ? AND attempted_at > ?"
  ).bind(sourceHash, now - LOGIN_WINDOW_MS).first("count");
  if (count >= LOGIN_ATTEMPT_LIMIT) return json({error:"Too many sign-in attempts. Try again later."},429);

  let valid = false;
  if (constantTimeEqual(body.username, env.AUTH_USERNAME)) {
    try { valid = await verifyPassword(body.password, passwordHash) }
    catch { valid = false }
  }
  if (!valid) {
    await env.STOCK_DB.prepare("INSERT INTO login_attempts (source_hash, attempted_at) VALUES (?, ?)")
      .bind(sourceHash, now).run();
    return json({error:"Username or password is incorrect."},401);
  }

  const random = crypto.getRandomValues(new Uint8Array(32));
  const token = base64Url(random);
  const tokenHash = await sha256(token);
  const expiresAt = now + SESSION_IDLE_MS;
  await env.STOCK_DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run();
  await env.STOCK_DB.prepare(
    "INSERT INTO sessions (token_hash, username, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(tokenHash, env.AUTH_USERNAME, now, now, expiresAt).run();
  await env.STOCK_DB.prepare("DELETE FROM login_attempts WHERE source_hash = ?").bind(sourceHash).run();
  return json({authenticated:true,username:env.AUTH_USERNAME},200,{"Set-Cookie":setSessionCookie(token)});
}

async function changePassword(request, env, session) {
  if (!sameOrigin(request)) return json({error:"Request origin is not allowed."},403);
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const {currentPassword,newPassword} = parsed.value || {};
  if (typeof currentPassword !== "string" || typeof newPassword !== "string" ||
      currentPassword.length > 1024 || newPassword.length > 1024 ||
      [...newPassword].length < MIN_PASSWORD_LENGTH)
    return json({error:"Enter your current password and a new password of at least 10 characters."},400);
  if (currentPassword === newPassword)
    return json({error:"Choose a new password different from your current password."},400);

  const currentHash = await configuredPasswordHash(env);
  let valid = false;
  if (currentHash) {
    try { valid = await verifyPassword(currentPassword, currentHash) }
    catch { valid = false }
  }
  if (!valid) return json({error:"Current password is incorrect."},401);

  const passwordHash = await hashPassword(newPassword);
  await env.STOCK_DB.prepare(
    "INSERT INTO password_credentials (id, password_hash, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at"
  ).bind(passwordHash, new Date().toISOString()).run();
  await env.STOCK_DB.prepare(
    "DELETE FROM sessions WHERE token_hash != ?"
  ).bind(session.tokenHash).run();
  return json({changed:true});
}

async function migrate(request, env) {
  if (!dbReady(env)) return json({error:"Database is not configured."},503);
  if (!env.MIGRATION_KEY) return json({error:"One-time migration is disabled."},404);
  const supplied = request.headers.get("X-Migration-Key") || "";
  if (!constantTimeEqual(supplied, env.MIGRATION_KEY)) return json({error:"Unauthorized."},401);
  const parsed = await readJson(request, MAX_STATE_BYTES);
  if (parsed.error) return parsed.error;
  const data = parsed.value?.data;
  if (!validStockData(data) || data.items.length < 308 || data.categories.length < 1)
    return json({error:"Migration payload is invalid or older than the verified source inventory."},400);
  const now = new Date().toISOString();
  const inserted = await env.STOCK_DB.prepare(
    "INSERT INTO stock_state (id, data_json, revision, created_at, updated_at) VALUES (1, ?, 1, ?, ?) ON CONFLICT(id) DO NOTHING"
  ).bind(JSON.stringify(data), now, now).run();
  if (inserted.meta?.changes !== 1)
    return json({error:"D1 already contains inventory. No records were changed."},409);
  return json({initialized:true,revision:1,items:data.items.length,categories:data.categories.length});
}

async function handleApi(request, env) {
  const {pathname} = new URL(request.url);
  if (pathname === "/api/login" && request.method === "POST") return login(request, env);
  if (pathname === "/api/migrate" && request.method === "POST") return migrate(request, env);
  if (!dbReady(env)) return json({error:"Database is not configured."},503);

  if (pathname === "/api/logout" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"Request origin is not allowed."},403);
    const token = cookieValue(request);
    if (token) await env.STOCK_DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({loggedOut:true},200,{"Set-Cookie":clearSessionCookie()});
  }

  const session = await authenticate(request, env);
  if (!session) return json({error:"Sign in to continue."},401);
  if (pathname === "/api/password" && request.method === "POST")
    return changePassword(request, env, session);
  if (pathname === "/api/session" && request.method === "GET")
    return json({authenticated:true,username:session.username});

  if (pathname === "/api/state" && request.method === "GET") {
    const row = await loadState(env);
    if (!row) return json({error:"Inventory migration has not been completed."},503);
    return stateResponse(row);
  }

  if (pathname === "/api/state/revision" && request.method === "GET") {
    const row = await loadState(env);
    if (!row) return json({error:"Inventory migration has not been completed."},503);
    return json({revision:row.revision,updatedAt:row.updated_at});
  }

  if (pathname === "/api/state" && request.method === "PUT") {
    if (!sameOrigin(request)) return json({error:"Request origin is not allowed."},403);
    const parsed = await readJson(request, MAX_STATE_BYTES);
    if (parsed.error) return parsed.error;
    const {data,expectedRevision} = parsed.value || {};
    if (!validStockData(data) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
      return json({error:"Inventory payload or expected revision is invalid."},400);
    const now = new Date().toISOString();
    const updated = await env.STOCK_DB.prepare(
      "UPDATE stock_state SET data_json = ?, revision = revision + 1, updated_at = ? WHERE id = 1 AND revision = ?"
    ).bind(JSON.stringify(data), now, expectedRevision).run();
    if (updated.meta?.changes !== 1) {
      const current = await loadState(env);
      return json({error:"Inventory changed on another device. Keep your local backup and reload the latest cloud data.",revision:current?.revision ?? null},409);
    }
    return json({saved:true,revision:expectedRevision + 1,updatedAt:now});
  }

  return json({error:"API route not found."},404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      if (!env.ASSETS) return json({error:"Website assets are not configured."},503);
      const response = await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      if (url.pathname === "/" || url.pathname.endsWith(".html")) headers.set("Cache-Control","no-store");
      headers.set("X-Content-Type-Options","nosniff");
      headers.set("Referrer-Policy","strict-origin-when-cross-origin");
      headers.set("X-Frame-Options","DENY");
      return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
    }
    if (!dbReady(env) && url.pathname !== "/api/migrate" && url.pathname !== "/api/login")
      return json({error:"Database is not configured."},503);
    if (request.method === "OPTIONS") return json({error:"Cross-origin requests are not supported."},405);
    try { return await handleApi(request,env) }
    catch (error) {
      console.error("Stock application request failed:",error?.message || "unknown error");
      return json({error:"The request could not be completed. Try again shortly."},500);
    }
  }
};
