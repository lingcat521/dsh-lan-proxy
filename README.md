# dsh-lan-proxy

把 DeepSeek Harness 的 Web GUI 暴露到局域网，用**浏览器链接**直接访问——不需要手机 App，不需要扫码。

适用于 DSH 只监听 `127.0.0.1`（`dsh web` 的默认行为，且拒绝 `0.0.0.0` 通配绑定）的场景：局域网内的 iPhone / 平板 / 另一台电脑只要打开一个链接就能用同一个 GUI、同一个会话。

## 原理

DSH 的引擎绑在 `127.0.0.1:<port>`，而它的安全栅栏（Host/Origin 校验 + 认证 cookie 的 authority）全都绑定在**这个 loopback authority** 上。所以不能简单地把端口暴露出去。

本插件在 DSH 引擎进程内起一个 HTTP 服务器，监听一个**具体的局域网 IP**，做三件事：

1. **改写 Host / Origin** 为 `127.0.0.1:<port>`，让引擎的栅栏认为请求来自本机；
2. **修整响应**：把 `Location` 重定向、页面里的 `http://127.0.0.1:<port>` 绝对地址改写回局域网地址；
3. **透传 WebSocket（含 `/api/remote.mux` 数据流）**，并重写升级头的 `Host` / `Origin` / `Connection`。

另外提供 `/lan` 书签路由：从引擎日志里读当前进程的 token 并 302 跳转，所以引擎重启换 token 后书签依然有效。

## 安装

本插件是「本地插件」形式的 DSH profile 插件（不发布到 npm）：

```bash
# 1. 放进 web profile 的 node_modules
mkdir -p ~/.dsh/profiles/web/node_modules/@local
cp -r dsh-lan-proxy ~/.dsh/profiles/web/node_modules/@local/

# 2. 在 profile 补丁里注册（~/.dsh/profiles/web/cordis.patch.yml 末尾追加）
```

```yaml
- insert:
    - id: lan-proxy
      name: "@local/dsh-lan-proxy"
      config:
        port: 4146          # 局域网监听的端口
        # host: 192.168.1.167   # 可选：写死局域网 IP；省略则自动探测第一个非 loopback IPv4
```

重启 DSH 引擎（或 App）后生效。日志里会出现：

```
dsh LAN proxy: http://192.168.1.167:4146 -> http://127.0.0.1:4145
```

## 使用

- **书签地址**（推荐，自动带最新 token）：`http://<你的局域网IP>:<port>/lan`
- 直开地址：`http://<你的局域网IP>:<port>/?token=<引擎启动时打印的 token>`

iOS Safari 打开即可，界面与桌面端同源同会话。

## 配置

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `host` | string | 自动探测 | 监听的具体 IPv4（必须是本机接口地址） |
| `port` | number | `4146` | 监听端口 |

端口被占用时会每秒重试，直到绑定成功。

## 安全须知

- 这是**明文 HTTP**，且暴露的界面等于整机的 agent 控制权（RCE 级）。**只在可信局域网内使用**，不要在公共 Wi-Fi 上开启。
- 默认防火墙/系统层面不会帮你拦；需要更安全请自行叠加 TLS 或仅通过热点/内网使用。
- 引擎的认证 token 是唯一门槛，token 会出现在引擎日志里，请勿分享日志。

## 兼容性

- 在 Android 版 DSH（Termux/Bionic，引擎由 App 拉起）上开发验证；
- 依赖 DSH 的 web profile（`dsh-web-app` / `dsh-host-webserver` / `dsh-client-connection` 的行为）。

### 一个 Android 上的坑

在 Android 版 DSH 里，`process.execPath` 不是 node，而是 `/apex/com.android.runtime/bin/linker64`。因此**不要**用 `spawn(process.execPath, ...)` 去跑子进程（会得到 `bad ELF magic`）。本插件把代理服务器**跑在引擎进程内**，规避了这个问题。

## 故障排查

### 症状：远端浏览器白屏 / Safari「服务器已停止响应」，且引擎侧看不到任何请求

先分清「请求到没到服务器」，这决定了问题在网络还是在页面。用一个最简端口验证：在主机上起任意纯文本服务（或本插件的 `/lan`），从远端设备打开。

- **完全没有请求到达** → 网络层被拦，与本插件无关。按下面顺序查：
  1. 主机上是否有 **VPN / 代理类 App** 处于开启状态（`ifconfig` 里出现 `tun0` 等虚拟网卡）。不少 VPN 会拦入站局域网连接——关掉后通常立即恢复。
  2. 路由器是否开了 **AP 隔离 / 客户端隔离 / 无线设备隔离**，或远端设备连的是**访客网络**。某些固件会做 proxy-ARP，表现为「主机能 ping 通远端设备，但远端连不上主机」——单向可达即是此特征。
  3. 2.4G 与 5G 拆成两个 SSID 时，让两台设备连同一个。
  4. 仍不通就用主机开热点直连，绕开路由器。
- **请求到达但页面白屏** → 属于客户端启动失败，查引擎日志里 `source=console-error` / `source=page-stall` 的 `dsh-boot-diag` 记录。

### 症状：界面出来了，但某个插件面板报「只接受本机同源请求」

代理必须同时改写 `Host`、`Origin` 和 `Referer`——插件侧的 HTTP 栅栏用 `origin || referer` 与 Host 比对，漏改任何一个都会被判成跨站。`lib/proxy-server.mjs` 里已有对应处理，`scripts/header-rewrite.test.mjs` 是这部分的回归用例（`node scripts/header-rewrite.test.mjs`）。

## 许可证

MIT
