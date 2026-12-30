import assert from "node:assert/strict";
import {afterEach, test} from "node:test";
import {readFile} from "node:fs/promises";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const {default: worker} = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const originalFetch = globalThis.fetch;
const env = {
  GITHUB_TOKEN: "test-token",
  ADMIN_KEY: "test-admin",
  GITHUB_OWNER: "test-owner",
  GITHUB_REPO: "test-repo",
  GITHUB_BRANCH: "main",
  DATA_PATH: "data/stock-data.json"
};
const githubUrl = "https://api.github.com/repos/test-owner/test-repo/contents/data/stock-data.json";
const data = {version:3,items:[{id:"item-1",name:"Test bag"}],categories:["Bags"]};

afterEach(() => { globalThis.fetch = originalFetch });

test("GET reads cloud data and returns its SHA without an admin key", async () => {
  const file = Buffer.from(JSON.stringify(data)).toString("base64");
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `${githubUrl}?ref=main`);
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return Response.json({sha:"sha-current",content:file});
  };

  const response = await worker.fetch(new Request("https://worker.test"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {data,sha:"sha-current"});
});

test("PUT updates with the expected SHA and reports the confirmed commit", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({url,options});
    if (options.method === "PUT") return Response.json({commit:{sha:"commit-new"},content:{sha:"sha-new"}});
    return Response.json({sha:"sha-old"});
  };
  const request = new Request("https://worker.test", {
    method:"PUT",
    headers:{"X-Admin-Key":"test-admin","Content-Type":"application/json"},
    body:JSON.stringify({data,expectedSha:"sha-old"})
  });

  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {ok:true,commit:"commit-new",sha:"sha-new"});
  const write = calls.find(call => call.options.method === "PUT");
  assert.ok(write);
  const body = JSON.parse(write.options.body);
  assert.equal(body.sha, "sha-old");
  assert.deepEqual(JSON.parse(Buffer.from(body.content,"base64").toString("utf8")), data);
});

test("PUT rejects a stale SHA without writing to GitHub", async () => {
  let writeCount = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === "PUT") writeCount++;
    return Response.json({sha:"sha-newer"});
  };
  const request = new Request("https://worker.test", {
    method:"PUT",
    headers:{"X-Admin-Key":"test-admin","Content-Type":"application/json"},
    body:JSON.stringify({data,expectedSha:"sha-old"})
  });

  const response = await worker.fetch(request, env);
  assert.equal(response.status, 409);
  assert.equal(writeCount, 0);
  assert.equal((await response.json()).retryable, false);
});

test("PUT requires the admin key and a confirmed GitHub commit", async () => {
  globalThis.fetch = async () => Response.json({sha:"sha-old"});
  const unauthorized = await worker.fetch(new Request("https://worker.test", {
    method:"PUT",
    headers:{"X-Admin-Key":"wrong","Content-Type":"application/json"},
    body:JSON.stringify({data,expectedSha:"sha-old"})
  }), env);
  assert.equal(unauthorized.status, 401);

  globalThis.fetch = async (url, options = {}) => options.method === "PUT"
    ? Response.json({content:{sha:"sha-new"}})
    : Response.json({sha:"sha-old"});
  const missingCommit = await worker.fetch(new Request("https://worker.test", {
    method:"PUT",
    headers:{"X-Admin-Key":"test-admin","Content-Type":"application/json"},
    body:JSON.stringify({data,expectedSha:"sha-old"})
  }), env);
  assert.equal(missingCommit.status, 502);
  assert.equal((await missingCommit.json()).retryable, false);
});
