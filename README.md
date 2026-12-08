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

## 许可证

MIT
