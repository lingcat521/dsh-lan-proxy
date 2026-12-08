import { networkInterfaces } from "node:os";
import { startLanProxy } from "./proxy-server.mjs";

export const name = "dsh-lan-proxy";
export const inject = ["webServer"];

function defaultLanIp() {
  for (const [ifname, addrs] of Object.entries(networkInterfaces())) {
    if (ifname.startsWith("docker") || ifname.startsWith("rmnet") || ifname.startsWith("tun")) continue;
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254")) return a.address;
    }
  }
  return undefined;
}

export function apply(ctx, config = {}) {
  const log = (...a) => { try { ctx.logger("lan-proxy").info(...a); } catch { console.log("[lan-proxy]", ...a); } };

  const bindHost = config.host ?? defaultLanIp();
  const bindPort = Number(config.port ?? 4146);
  if (!bindHost) { log("no LAN IPv4 interface found; plugin stays idle"); return; }

  let stopped = false;
  let server = null;

  const boot = async () => {
    if (server || stopped) return true;
    const upstreamHost = ctx.webServer?.host;
    const upstreamPort = ctx.webServer?.port;
    if (!upstreamHost || !upstreamPort) return false;
    try {
      server = await startLanProxy({
        bindHost, bindPort, upstreamHost, upstreamPort,
        onLog: (m) => log(m),
      });
    } catch (e) {
      log(`LAN proxy failed: ${e.message}`);
      server = null;
      return false;
    }
    return true;
  };

  // Retry until it sticks: the port may be held briefly (e.g. a leftover
  // proxy from the previous session) and frees a moment later.
  let timer = null;
  (async () => {
    if (await boot()) return;
    timer = setInterval(async () => { if (await boot()) { clearInterval(timer); timer = null; } }, 1000);
  })();
  ctx.effect(() => () => { stopped = true; if (timer) clearInterval(timer); server?.close().catch(() => {}); });
}
