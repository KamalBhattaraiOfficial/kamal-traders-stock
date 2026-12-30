import assert from "node:assert/strict";
import {afterEach, test} from "node:test";
import {webcrypto} from "node:crypto";
import {readFile} from "node:fs/promises";

globalThis.crypto ||= webcrypto;
const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const {default: worker} = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const password = "correct horse battery staple";
const validData = {version:3,items:[{id:"item-1",name:"Test bag"}],categories:["Bags"],supplierRates:[]};

async function passwordHash(value) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await webcrypto.subtle.importKey("raw",new TextEncoder().encode(value),"PBKDF2",false,["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:100000},key,256);
  const encode = bytes => Buffer.from(bytes).toString("base64url");
  return `pbkdf2_sha256$100000$${encode(salt)}$${encode(new Uint8Array(bits))}`;
}

async function createEnvironment(options = {}) {
  return {
    STOCK_DB:new MemoryD1(),
    AUTH_USERNAME:"kamal",
    AUTH_PASSWORD_HASH:await passwordHash(password),
    MIGRATION_KEY:"test-migration-key",
    ...options
  };
}

function request(path, {method="GET",body,headers={}} = {}) {
  const requestHeaders = new Headers(headers);
  if (method !== "GET") requestHeaders.set("Origin","https://stock.test");
  if (body !== undefined) requestHeaders.set("Content-Type","application/json");
  return new Request(`https://stock.test${path}`,{
    method,headers:requestHeaders,body:body===undefined?undefined:JSON.stringify(body)
  });
}

class MemoryD1 {
  constructor() {
    this.sessions = new Map();
    this.loginAttempts = [];
    this.stock = null;
    this.passwordHash = null;
  }
  prepare(query) {
    let args = [];
    return {
      bind(...values) { args = values; return this },
      first: async column => {
        if (query.includes("SELECT username, expires_at FROM sessions")) {
          const row = this.sessions.get(args[0]);
          return row ? {...row} : null;
        }
        if (query.includes("SELECT password_hash FROM password_credentials")) {
          return this.passwordHash ? {password_hash:this.passwordHash} : null;
        }
        if (query.includes("COUNT(*) AS count FROM login_attempts")) {
          const count = this.loginAttempts.filter(row => row.sourceHash === args[0] && row.attemptedAt > args[1]).length;
          return column ? count : {count};
        }
        if (query.includes("SELECT data_json, revision, updated_at FROM stock_state")) {
          return this.stock ? {...this.stock} : null;
        }
        throw new Error(`Unexpected first query: ${query}`);
      },
      run: async () => {
        let changes = 0;
        if (query.startsWith("DELETE FROM login_attempts WHERE attempted_at <")) {
          const oldLength = this.loginAttempts.length;
          this.loginAttempts = this.loginAttempts.filter(row => row.attemptedAt >= args[0]);
          changes = oldLength - this.loginAttempts.length;
        } else if (query.startsWith("INSERT INTO login_attempts")) {
          this.loginAttempts.push({sourceHash:args[0],attemptedAt:args[1]}); changes = 1;
        } else if (query.startsWith("DELETE FROM login_attempts WHERE source_hash")) {
          const oldLength = this.loginAttempts.length;
          this.loginAttempts = this.loginAttempts.filter(row => row.sourceHash !== args[0]);
          changes = oldLength - this.loginAttempts.length;
        } else if (query.startsWith("DELETE FROM sessions WHERE expires_at")) {
          for (const [hash,row] of this.sessions) if (row.expires_at <= args[0]) this.sessions.delete(hash);
          changes = 1;
        } else if (query.startsWith("INSERT INTO sessions")) {
          this.sessions.set(args[0],{username:args[1],expires_at:args[4]}); changes = 1;
        } else if (query.startsWith("UPDATE sessions SET last_seen_at")) {
          const row = this.sessions.get(args[2]);
          if (row && row.expires_at > args[3]) {
            row.expires_at=args[1]; changes=1;
          }
        } else if (query.startsWith("DELETE FROM sessions WHERE token_hash !=")) {
          for (const hash of this.sessions.keys()) {
            if (hash !== args[0]) { this.sessions.delete(hash); changes++ }
          }
        } else if (query.startsWith("DELETE FROM sessions WHERE token_hash")) {
          changes = this.sessions.delete(args[0]) ? 1 : 0;
        } else if (query.startsWith("INSERT INTO password_credentials")) {
          this.passwordHash=args[0];changes=1;
        } else if (query.startsWith("INSERT INTO stock_state")) {
          if (!this.stock) {
            this.stock={data_json:args[0],revision:1,created_at:args[1],updated_at:args[2]}; changes=1;
          }
        } else if (query.startsWith("UPDATE stock_state SET data_json")) {
          if (this.stock && this.stock.revision === args[2]) {
            this.stock={...this.stock,data_json:args[0],revision:this.stock.revision+1,updated_at:args[1]};changes=1;
          }
        } else throw new Error(`Unexpected run query: ${query}`);
        return {meta:{changes}};
      }
    };
  }
}

const env = await createEnvironment();

async function signIn(currentEnv = env, signInPassword = password) {
  const response = await worker.fetch(request("/api/login",{
    method:"POST",body:{username:"kamal",password:signInPassword}
  }),currentEnv);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  return {response,cookie};
}

afterEach(() => {
  env.STOCK_DB = new MemoryD1();
});

test("login creates a secure session and protects inventory routes", async () => {
  const {response,cookie} = await signIn();
  assert.equal(response.status,200);
  assert.match(response.headers.get("Set-Cookie"),/HttpOnly; Secure; SameSite=Strict/);
  assert.ok(cookie);

  const session = await worker.fetch(request("/api/session",{headers:{Cookie:cookie}}),env);
  assert.equal(session.status,200);
  assert.deepEqual(await session.json(),{authenticated:true,username:"kamal"});
  const denied = await worker.fetch(request("/api/state"),env);
  assert.equal(denied.status,401);
});

test("bad credentials and cross-origin login are rejected", async () => {
  const bad = await worker.fetch(request("/api/login",{
    method:"POST",body:{username:"kamal",password:"wrong"}
  }),env);
  assert.equal(bad.status,401);
  assert.match((await bad.json()).error,/incorrect/);

  const crossOrigin = new Request("https://stock.test/api/login",{
    method:"POST",headers:{Origin:"https://attacker.test","Content-Type":"application/json"},
    body:JSON.stringify({username:"kamal",password})
  });
  assert.equal((await worker.fetch(crossOrigin,env)).status,403);
});

test("authenticated users can change password; old password stops working", async () => {
  const {cookie}=await signIn();
  const wrongCurrent=await worker.fetch(request("/api/password",{
    method:"POST",headers:{Cookie:cookie},body:{currentPassword:"wrong",newPassword:"a new password 10"}
  }),env);
  assert.equal(wrongCurrent.status,401);

  const changed=await worker.fetch(request("/api/password",{
    method:"POST",headers:{Cookie:cookie},body:{currentPassword:password,newPassword:"new-pass-123"}
  }),env);
  assert.equal(changed.status,200);
  assert.deepEqual(await changed.json(),{changed:true});

  const oldLogin=await signIn(env,password);
  assert.equal(oldLogin.response.status,401);
  const newLogin=await signIn(env,"new-pass-123");
  assert.equal(newLogin.response.status,200);
  assert.ok(env.STOCK_DB.passwordHash.startsWith("pbkdf2_sha256$310000$"));
});

test("password changes require at least 10 characters", async () => {
  const {cookie}=await signIn();
  const response=await worker.fetch(request("/api/password",{
    method:"POST",headers:{Cookie:cookie},body:{currentPassword:password,newPassword:"short123"}
  }),env);
  assert.equal(response.status,400);
});

test("authenticated state writes use revision compare-and-swap", async () => {
  env.STOCK_DB.stock={data_json:JSON.stringify(validData),revision:1,updated_at:"now"};
  const {cookie}=await signIn();
  const savedData={...validData,items:[{id:"item-1",name:"Updated bag"}]};
  const save=await worker.fetch(request("/api/state",{
    method:"PUT",headers:{Cookie:cookie},body:{data:savedData,expectedRevision:1}
  }),env);
  assert.equal(save.status,200);
  assert.deepEqual(await save.json(),{saved:true,revision:2,updatedAt:env.STOCK_DB.stock.updated_at});
  assert.deepEqual(JSON.parse(env.STOCK_DB.stock.data_json),savedData);

  const stale=await worker.fetch(request("/api/state",{
    method:"PUT",headers:{Cookie:cookie},body:{data:validData,expectedRevision:1}
  }),env);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).revision,2);
  assert.deepEqual(JSON.parse(env.STOCK_DB.stock.data_json),savedData);
});

test("migration initializes an empty database once and never overwrites it", async () => {
  const data={version:3,items:Array.from({length:308},(_,index)=>({id:`item-${index}`})),categories:["Bags"],supplierRates:[]};
  const first=await worker.fetch(request("/api/migrate",{
    method:"POST",headers:{"X-Migration-Key":"test-migration-key"},body:{data}
  }),env);
  assert.equal(first.status,200);
  assert.equal((await first.json()).items,308);
  const before=env.STOCK_DB.stock.data_json;

  const second=await worker.fetch(request("/api/migrate",{
    method:"POST",headers:{"X-Migration-Key":"test-migration-key"},body:{data}
  }),env);
  assert.equal(second.status,409);
  assert.equal(env.STOCK_DB.stock.data_json,before);
});

test("missing D1 setup returns an explicit service error", async () => {
  const noDatabase=await createEnvironment({STOCK_DB:null});
  const response=await worker.fetch(request("/api/login",{
    method:"POST",body:{username:"kamal",password}
  }),noDatabase);
  assert.equal(response.status,503);
});

test("logout revokes the session and expires the cookie", async () => {
  const {cookie}=await signIn();
  const response=await worker.fetch(request("/api/logout",{
    method:"POST",headers:{Cookie:cookie}
  }),env);
  assert.equal(response.status,200);
  assert.match(response.headers.get("Set-Cookie"),/Max-Age=0/);
  const session=await worker.fetch(request("/api/session",{headers:{Cookie:cookie}}),env);
  assert.equal(session.status,401);
});
