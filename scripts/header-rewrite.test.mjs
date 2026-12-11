// Header-rewrite regression: the proxy must present loopback Host/Origin/Referer
// upstream (the engine and plugin fences compare them) and must not invent an
// Origin/Referer that the client never sent.
//
//   node scripts/header-rewrite.test.mjs
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { startLanProxy } from "../lib/proxy-server.mjs";

const BIND_HOST = "127.0.0.1";
const BIND_PORT = 4148;
const UPSTREAM_PORT = 4149;

const seen = [];
const echo = createServer((req, res) => {
  seen.push({ host: req.headers.host, origin: req.headers.origin, referer: req.headers.referer, cookie: req.headers.cookie });
  res.writeHead(200, { "content-type": "application/json" });
  res.end("{}");
});
await new Promise((r) => echo.listen(UPSTREAM_PORT, BIND_HOST, r));

const server = await startLanProxy({
  bindHost: BIND_HOST,
  bindPort: BIND_PORT,
  upstreamHost: BIND_HOST,
  upstreamPort: UPSTREAM_PORT,
  onLog: () => {},
});

async function hit(headers) {
  await new Promise((resolve, reject) => {
    const r = request({ host: BIND_HOST, port: BIND_PORT, path: "/api/x", headers: { cookie: "k=v", ...headers } }, (res) => {
      res.resume();
      res.on("end", resolve);
    });
    r.on("error", reject);
    r.end();
  });
  return seen.at(-1);
}

try {
  const upstreamAuth = `${BIND_HOST}:${UPSTREAM_PORT}`;
  const upstreamOrigin = `http://${upstreamAuth}`;
  const proxyOrigin = `http://${BIND_HOST}:${BIND_PORT}`;

  let h = await hit({ origin: proxyOrigin });
  assert.equal(h.host, upstreamAuth, "Host must be rewritten");
  assert.equal(h.origin, upstreamOrigin, "Origin must be rewritten, not dropped");

  h = await hit({ referer: `${proxyOrigin}/settings/plugins?x=1#h` });
  assert.equal(h.referer, `${upstreamOrigin}/settings/plugins?x=1#h`, "Referer must keep path/query/hash and point at loopback");

  h = await hit({ origin: proxyOrigin, referer: `${proxyOrigin}/a/b` });
  assert.equal(h.origin, upstreamOrigin);
  assert.equal(h.referer, `${upstreamOrigin}/a/b`);

  h = await hit({});
  assert.equal(h.origin, undefined, "no synthetic Origin when the client sent none");
  assert.equal(h.referer, undefined, "no synthetic Referer when the client sent none");
  assert.equal(h.cookie, "k=v", "cookies pass through untouched");

  console.log("header-rewrite: all assertions passed");
} finally {
  server.close();
  echo.close();
}
