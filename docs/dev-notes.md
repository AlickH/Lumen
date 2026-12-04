# 开发笔记

## 与 Lucky 的对应关系

Lumen 只实现 Lucky 四块网络能力，其余模块（端口转发、STUN、WOL、WebDAV、SMB、FTP、Docker 管理等）不在范围内。

| Lucky 功能 | Lumen 实现 |
| --- | --- |
| 动态域名 | `backend/src/ddns/`，服务商适配在 `providers/` |
| SSL 证书 | `backend/src/certificates/`，ACME 在 `acme.js`，HTTP-01 服务在 `http-challenge.js` |
| Web 服务 | `backend/src/proxy/manager.js`，一个监听端口一个 `http`/`https` server，按域名 + 路径前缀派发 |
| FRP | `backend/src/frp/`，生成 TOML 后托管 frpc 子进程 |

## 为什么使用 root

Web 服务要能绑定 80 / 443，fnOS 允许 `run-as: root`。mihomo 那类会长期对外暴露的服务应当降权，但这里 frpc 和代理服务本身就需要绑定特权端口，降权反而要额外 setcap，收益不大。

## 证书存储

私钥不写进 JSON 存储，而是写到 `${TRIM_PKGVAR}/certificates/<id>.key`（`0600`），`certificates.json` 里只记录 `storedAt` 时间戳。启动时会扫描目录回填 `storedAt`，这样即使 JSON 与目录不同步也能识别已存在的证书文件。

## 证书与 Web 规则

删除证书时会检查是否还有 Web 规则在引用，返回 409 并列出规则名，避免删掉证书后 HTTPS 规则静默失效。

## HTTP-01 的端口问题

fnOS 统一网关会占用 80 端口。默认推荐 DNS-01；确实要用 HTTP-01 时，在证书里填一个未被占用的端口，应用会临时监听该端口提供 challenge，acme-client 的自检也会指向同一端口。

## FRP 状态

代理状态来自 frpc 的本地管理接口 `http://127.0.0.1:<adminPort>/api/status`（Basic 认证）。`adminPort` 在首次启动时随机分配并写回存储。不要根据 TOML 推断状态，`running` / `waiting` 只有 frpc 自己知道。

## 已知行为

- `appcenter-cli install-fpk` 对已安装的同名应用不会覆盖文件，只在应用中心 Web 界面走升级流程时才会替换。本地反复测新包需要先卸载。
- `wizard/upgrade` 只放 `tips` 会被 fnpack 判为格式不合法，去掉即可。
