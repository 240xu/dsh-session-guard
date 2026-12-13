import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isTrustedApiRequest, createSessionGuardHandler } from "../lib/routes.js";

test("trust gate rejects public Host and cross-site requests", () => {
  assert.equal(isTrustedApiRequest({ host: "dsh.sepic.space" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080" }), true);
  assert.equal(isTrustedApiRequest({ host: "localhost:3080", "sec-fetch-site": "cross-site" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080", origin: "https://dsh.sepic.space" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080", origin: "http://127.0.0.1:3080" }), true);
});

function fakeRes() {
  return {
    status: 0, body: "", headers: {},
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; },
    end(body = "") { this.body += body; }
  };
}

test("handler serves state JSON only for trusted loopback GET", async () => {
  const handler = createSessionGuardHandler({
    getState: () => ({ host: { oldSpaceBytes: 1 }, sessions: [], warnings: [] }),
    readPanel: async () => "<html>panel</html>"
  });
  const res = fakeRes();
  await handler({ method: "GET", url: "/sessionguard/api/state", headers: { host: "127.0.0.1:3080" } }, res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).ok, true);
  assert.equal(res.body.includes("SECRET"), false);
});

test("handler rejects cross-site, POST, and unknown routes", async () => {
  const handler = createSessionGuardHandler({ getState: () => ({}), readPanel: async () => "x" });
  for (const [headers, method, url, status] of [
    [{ host: "dsh.sepic.space" }, "GET", "/sessionguard", 403],
    [{ host: "127.0.0.1:3080", "sec-fetch-site": "cross-site" }, "GET", "/sessionguard", 403],
    [{ host: "127.0.0.1:3080" }, "POST", "/sessionguard/api/state", 405],
    [{ host: "127.0.0.1:3080" }, "GET", "/sessionguard/nope", 404]
  ]) {
    const res = fakeRes();
    await handler({ method, url, headers }, res);
    assert.equal(res.status, status);
  }
});

test("panel does not interpolate dynamic session fields into innerHTML", async () => {
  const html = await readFile(new URL("../lib/panel.html", import.meta.url), "utf8");
  assert.equal(html.includes("${row.cwd}"), false);
  assert.equal(html.includes("${row.id}"), false);
  assert.equal(html.includes("${row.reason}"), false);
  assert.match(html, /textContent/);
});
