// LAN reverse proxy for the DSH Web GUI, run in-process by @local/dsh-lan-proxy.
//
// The shell engine binds 127.0.0.1:<port> and its Host/Origin fence plus the
// auth cookie are bound to that loopback authority. This proxy rewrites Host
// and Origin back to the loopback authority so the fence keeps working, while
// remote clients (e.g. an iOS device on the same LAN) reach the engine through
// <bindHost>:<bindPort>.
//
// GET /lan reads the engine's own startup log line and redirects to the
// current `?token=...` URL, so one bookmark works across engine restarts.

import { createServer, request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export function startLanProxy({ bindHost, bindPort, upstreamHost, upstreamPort, onLog = () => {} }) {
  const UPSTREAM_AUTH = `${upstreamHost}:${upstreamPort}`;
  const UPSTREAM_ORIGIN = `http://${UPSTREAM_AUTH}`;
  const PROXY_AUTH = `${bindHost}:${bindPort}`;
  const PROXY_ORIGIN = `http://${PROXY_AUTH}`;

  // The shell writes its "dsh web: http://127.0.0.1:<port>/?token=..." line to
  // <files>/engine.log, which sits next to the engine's home directory.
  const ENGINE_LOG = join(dirname(homedir()), "engine.log");

  function currentToken() {
    try {
      const text = readFileSync(ENGINE_LOG, "utf8");
      const re = new RegExp(`http://127\\.0\\.0\\.1:${upstreamPort}/\\?token=([A-Za-z0-9_-]+)`, "g");
      let m, last = undefined;
      while ((m = re.exec(text)) !== null) last = m[1];
      return last;
    } catch { return undefined; }
  }

  const HOP_BY_HOP = new Set([
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
  ]);

  // Rewrite any URL that points at this proxy's authority back to the engine's
  // loopback origin, keeping path/query/hash. Accepts bare origins and full URLs.
  function rewriteProxyUrlToUpstream(value) {
    if (typeof value !== "string" || value === "") return value;
    try {
      const u = new URL(value);
      if (u.host === PROXY_AUTH || u.host === bindHost) {
        u.protocol = "http:";
        u.host = UPSTREAM_AUTH;
        return u.toString();
      }
      return value;
    } catch {
      return value.split(PROXY_ORIGIN).join(UPSTREAM_ORIGIN).split(PROXY_AUTH).join(UPSTREAM_AUTH);
    }
  }

  function rewriteRequestHeaders(headers, isUpgrade = false) {
    const out = {};
    for (const [key, value] of Object.entries(headers)) {
      if (HOP_BY_HOP.has(key.toLowerCase())) continue;
      out[key] = value;
    }
    out["host"] = UPSTREAM_AUTH;
    // The engine's fence requires a browser Origin to be its own loopback
    // authority; rewrite like Host instead of dropping it.
    if (out["origin"] !== undefined || isUpgrade) out["origin"] = UPSTREAM_ORIGIN;
    // Browsers omit Origin on same-origin GET/HEAD but still send Referer.
    // Plugin HTTP fences compare Origin-or-Referer with Host, so a leaked
    // <bindHost>:<bindPort> Referer is rejected as cross-origin
    // (403 "只接受本机同源请求") and settings panels cannot load.
    const referer = out["referer"];
    if (typeof referer === "string") out["referer"] = rewriteProxyUrlToUpstream(referer);
    if (isUpgrade) {
      out["upgrade"] = "websocket";
      out["connection"] = "Upgrade";
    }
    return out;
  }

  function rewriteResponseHeaders(headers) {
    const out = { ...headers };
    for (const key of Object.keys(out)) {
      if (key.toLowerCase() === "location" && typeof out[key] === "string") {
        out[key] = out[key].split(UPSTREAM_ORIGIN).join(PROXY_ORIGIN).split(UPSTREAM_AUTH).join(PROXY_AUTH);
      }
    }
    return out;
  }

  function rewriteText(text) {
    let s = text, changed = false;
    if (s.includes(UPSTREAM_ORIGIN)) { s = s.split(UPSTREAM_ORIGIN).join(PROXY_ORIGIN); changed = true; }
    if (s.includes(UPSTREAM_AUTH)) { s = s.split(UPSTREAM_AUTH).join(PROXY_AUTH); changed = true; }
    return changed ? s : null;
  }

  const server = createServer((clientReq, clientRes) => {
    // Convenience bookmark: redirect to the current tokenized URL.
    if (clientReq.url === "/lan" || clientReq.url === "/lan/") {
      const token = currentToken();
      if (token) {
        clientRes.writeHead(302, { location: `/?token=${token}`, "cache-control": "no-store" });
        clientRes.end();
      } else {
        clientRes.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        clientRes.end("尚未在 engine.log 中找到本机引擎的 token，稍后刷新本页。");
      }
      return;
    }

    const upstreamReq = httpRequest({
      host: upstreamHost, port: upstreamPort,
      method: clientReq.method, path: clientReq.url,
      headers: rewriteRequestHeaders(clientReq.headers),
    }, (upstreamRes) => {
      const contentType = String(upstreamRes.headers["content-type"] ?? "");
      const isTextual = contentType.includes("text/") || contentType.includes("javascript") || contentType.includes("json") || contentType.includes("xml");
      if (upstreamRes.statusCode === 304 || !isTextual) {
        clientRes.writeHead(upstreamRes.statusCode ?? 200, rewriteResponseHeaders(upstreamRes.headers));
        upstreamRes.pipe(clientRes);
        return;
      }
      const chunks = [];
      upstreamRes.on("data", (c) => chunks.push(c));
      upstreamRes.on("end", () => {
        let body = Buffer.concat(chunks);
        const rewritten = rewriteText(body.toString("utf8"));
        const headers = rewriteResponseHeaders(upstreamRes.headers);
        if (rewritten !== null) {
          body = Buffer.from(rewritten, "utf8");
          delete headers["content-length"];
        }
        clientRes.writeHead(upstreamRes.statusCode ?? 200, headers);
        clientRes.end(body);
      });
      upstreamRes.on("error", () => clientRes.destroy());
    });
    upstreamReq.on("error", (e) => {
      if (!clientRes.headersSent) clientRes.writeHead(502, { "content-type": "text/plain" });
      clientRes.end(`proxy upstream error: ${e.message}`);
    });
    // Socket-level errors (client aborts, RST) must never bubble up unhandled.
    clientReq.on("error", () => { try { clientRes.destroy(); } catch {} });
    clientReq.on("aborted", () => { try { upstreamReq.destroy(); } catch {} });
    clientRes.on("error", () => {});
    clientReq.pipe(upstreamReq);
  });

  server.on("upgrade", (clientReq, clientSocket, clientHead) => {
    const kill = () => { clientSocket.destroy(); };
    clientSocket.on("error", kill);
    clientReq.on("error", kill);
    const upstreamReq = httpRequest({
      host: upstreamHost, port: upstreamPort,
      method: "GET", path: clientReq.url,
      headers: rewriteRequestHeaders(clientReq.headers, true),
    });
    upstreamReq.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
      const drop = () => { clientSocket.destroy(); upstreamSocket.destroy(); };
      upstreamSocket.on("error", drop);
      const lines = Object.entries(upstreamRes.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n");
      clientSocket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines}\r\n\r\n`);
      if (upstreamHead.length) clientSocket.write(upstreamHead);
      if (clientHead.length) upstreamSocket.write(clientHead);
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
      clientSocket.on("close", drop); upstreamSocket.on("close", drop);
    });
    upstreamReq.on("error", () => clientSocket.destroy());
    upstreamReq.end();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(bindPort, bindHost, () => {
      server.removeListener("error", reject);
      server.on("error", (e) => onLog(`proxy server error: ${e.message}`));
      onLog(`dsh LAN proxy: http://${bindHost}:${bindPort} -> http://${UPSTREAM_AUTH}`);
      resolve(server);
    });
  });
}
