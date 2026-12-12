import { readFile } from "node:fs/promises";

function header(headers, name) {
  if (headers === undefined || headers === null) return undefined;
  const value = headers[name] ?? headers[name.toLowerCase()];
  return typeof value === "string" ? value : undefined;
}

function parseAuthority(authority) {
  try {
    return new URL(`http://${authority}`);
  } catch {
    return undefined;
  }
}

function isLoopbackHostname(hostname) {
  if (hostname === "localhost" || hostname === "[::1]") return true;
  const parts = hostname.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function isTrustedApiRequest(headers) {
  const host = header(headers, "host");
  if (host === undefined) return false;
  const hostUrl = parseAuthority(host);
  if (hostUrl === undefined || !isLoopbackHostname(hostUrl.hostname)) return false;
  if (header(headers, "sec-fetch-site") === "cross-site") return false;
  const origin = header(headers, "origin");
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

function writeJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function writeFail(res, message, status = 500, code = "internal") {
  writeJson(res, status, { ok: false, error: { code, message } });
}

export function createSessionGuardHandler({ getState, readPanel }) {
  return async function sessionGuardHandler(req, res) {
    try {
      if (!isTrustedApiRequest(req.headers)) {
        writeFail(res, "forbidden", 403, "forbidden");
        return;
      }
      if (req.method !== "GET") {
        writeFail(res, "method not allowed", 405, "method-error");
        return;
      }
      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (url.pathname === "/sessionguard/api/state") {
        writeJson(res, 200, { ok: true, value: getState() });
        return;
      }
      if (url.pathname === "/sessionguard" || url.pathname === "/sessionguard/") {
        const html = await readPanel();
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      writeFail(res, `unknown sessionguard route "${url.pathname}"`, 404, "not-found");
    } catch (error) {
      writeFail(res, error instanceof Error ? error.message : String(error), 500, "internal");
    }
  };
}

export function registerSessionGuardRoutes(webServer, { getState, readPanel = () => readFile(new URL("./panel.html", import.meta.url), "utf8") }) {
  if (webServer === undefined || webServer === null || typeof webServer.register !== "function") {
    return () => {};
  }
  const handler = createSessionGuardHandler({ getState, readPanel });
  const disposer = webServer.register({ kind: "prefix", path: "/sessionguard", handler });
  return typeof disposer === "function" ? disposer : () => {};
}
