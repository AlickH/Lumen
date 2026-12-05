# Lumen

飞牛 fnOS 原生应用：把 **Lucky** 的动态域名、Web 服务、SSL/TLS 证书与 FRP 穿透四块能力，做成一个独立的 fnOS 应用。

后端是 Node.js 常驻服务，通过飞牛统一网关（Unix Socket）对外提供面板；窗口外壳、200px 侧边栏与右侧圆角悬浮面板沿用 Momo 的飞牛原生外观。

| 概览 | 动态域名 |
| --- | --- |
| ![概览](docs/screenshots/overview-dark.png) | ![动态域名](docs/screenshots/ddns-dark.png) |

| Web 服务 | SSL 证书 |
| --- | --- |
| ![Web 服务](docs/screenshots/web-dark.png) | ![SSL 证书](docs/screenshots/certificates-dark.png) |

| FRP 穿透 | 移动端 |
| --- | --- |
| ![FRP](docs/screenshots/frp-dark.png) | ![移动端](docs/screenshots/mobile-overview.png) |

浅色主题：

| 概览 | Web 服务 |
| --- | --- |
| ![浅色概览](docs/screenshots/overview-light.png) | ![浅色 Web 服务](docs/screenshots/web-light.png) |

## 功能

### 动态域名（DDNS）

- 定时检测公网地址，并把记录同步到 DNS 服务商，默认每 300 秒一次。
- 支持 `A`、`AAAA` 与 `A+AAAA` 三种记录类型，一条任务可同时维护 v4 与 v6。
- DNS 服务商：Cloudflare（支持橙色云代理）、阿里云 DNS、腾讯云 DNSPod、dynv6、自定义回调。
- 自定义回调支持 `{ip} {domain} {type} {zone}` 变量、GET/POST/PUT、BasicAuth、自定义请求头与成功关键字。
- 公网地址检测按顺序尝试多个探测接口，失败自动切换；也可以指定网卡或固定 IPv4。
- 每条任务记录上次同步时间、当前解析、变更时间与最近 20 条同步结果。
- 可对单条任务立即同步，也可一键同步全部。

### SSL/TLS 证书

- ACME 自动签发：Let's Encrypt、ZeroSSL、Google Trust Services、Buypass，或自定义 Directory URL。
- 验证方式：
  - **DNS-01**（推荐）：通过 DNS 服务商 API 写入 `_acme-challenge` TXT 记录，支持泛域名，签发完成后自动清理 TXT 记录。
  - **HTTP-01**：应用临时监听 80 端口提供 `/.well-known/acme-challenge/`，端口可配置。
- 密钥类型 ECDSA P-256 或 RSA 2048。
- 到期前按设置的阈值（默认 30 天）自动续签，每 6 小时检查一次；可关闭自动续签。
- 另外支持手动上传 PEM、或引用 NAS 上的证书/私钥文件路径（路径证书可随时重新读取）。
- 证书列表显示签发机构、生效时间、到期时间与剩余天数；可下载证书与私钥（仅管理员）。
- 证书私钥写在数据目录下的 `certificates/*.key`，权限 `0600`，不写入 JSON 存储。

### Web 服务（反向代理）

- 两级结构：一条**监听规则** = 一个端口 + 一张证书；下面挂任意多条**子规则**（域名/路径 → 后端）。
  这与 Lucky 的「Web 服务规则 + 子规则」一一对应，便于整站迁移。
- 每个监听端口一个 `http` / `https` 服务器，命中时按「域名具体程度 + 路径长度」打分择优，可用兜底子规则接住未匹配请求。
- HTTPS 使用 SNI 选择证书：同一端口可为不同域名挂不同证书。
- 规则类型：反向代理、重定向、静态文件服务。
- 反向代理：可去掉路径前缀、保留原始 Host、忽略后端自签证书、追加 `X-Forwarded-*` / `X-Real-IP`、跨域、上游超时。
- HTTP 基础认证：支持多用户，`!!!` 前缀可排除指定路径。
- WebSocket 透传（默认开启）。
- 重定向支持 `{host} {port} {hostAndPort} {path} {PATH} {args} {Args} {ClientIP}` 变量，并可选择 301/302/307/308。
- 静态站点直接把本地目录映射到路径，做了目录穿越防护。
- 规则列表实时显示监听状态、监听错误、请求数与最近请求时间。

### FRP 内网穿透

- 托管 frpc 客户端（随包附带 0.72.0），只负责客户端，服务端需自备 frps。
- 两级结构：先添加一份**服务器连接**（地址/端口、Token、传输协议 TCP/KCP/QUIC/WebSocket/WSS、TLS、连接池、日志级别），
  再在这台服务器下挂任意多个**服务**；同一份连接配置被所有服务共用。
- 增删改服务走 frpc 热重载，不重启进程；只有连线参数变化才会重启。
- 代理类型：TCP、UDP、HTTP、HTTPS、TCPMux、STCP、XTCP、SUDP；支持自定义域名、子域名、路径、HTTP 认证、Host 头改写、SecretKey、允许用户、加密与压缩。
- 访问者（Visitor）：STCP / XTCP / SUDP，支持 P2P 与 QUIC/KCP 协议。
- 实例可启动、停止、重启、热重载；随应用自启动。
- 代理实时状态来自 frpc 管理接口（`running` / `waiting` / 错误信息），不是配置文件推断出来的。
- 可查看实际下发的 frpc TOML 配置与实例日志。

### 从 Lucky 迁移

- 在「设置 → 从 Lucky 迁移」填入 Lucky 地址与账号，先「预检」看清单，再「开始迁移」。
- 迁移范围：动态域名任务、SSL 证书（含证书与私钥本体）、Web 监听规则及其全部子规则、FRP 服务器连接。
- 凭据一并迁移（Lucky 3.x 的 `credential-sources` 是明文），DNS 服务商密钥无需重填。
- 证书直接取 Lucky 的下载包解出 PEM，不重新签发，到期时间原样保留。
- 迁移只读 Lucky，不改动它；确认新配置可用后再停用旧应用。

### 通用

- 面板需要 fnOS 管理员权限；写操作要求自定义请求头，防止 CSRF。
- 正在被 Web 服务规则引用的证书不允许删除，会提示具体被哪些规则占用。
- 支持导出/导入 JSON 备份（设置、DDNS、Web 规则、FRP；不含证书私钥）。
- 深色 / 浅色 / 跟随系统三种主题，可在侧边栏一键循环，或在「设置 → 外观」中选择。
- 中文 / English / 跟随系统三种界面语言，侧边栏与「设置 → 外观」均可切换。
- 键盘快捷键：`g` 加 `o d w c f l s` 切换页面，`?` 查看快捷键。

## 架构

```text
飞牛桌面 / 浏览器
      │  /app/lumen（统一网关，校验 NAS 登录态并转发 X-Trim-*）
      ▼
${TRIM_APPDEST}/app.sock（Unix Socket，660）
      │
Node.js 后端（Express）
      ├── 静态前端（React + Vite）
      ├── REST API
      ├── DDNS 调度器 ── DNS 服务商 API
      ├── 证书管理器 ── ACME（acme-client）── DNS/HTTP 验证
      ├── Web 服务 ── 监听端口 ── 反向代理 / 重定向 / 静态
      └── FRP 管理器 ── frpc 子进程 ── 127.0.0.1:<随机端口> 管理接口
```

- 应用包名：`lumen`
- 数据目录：`${TRIM_PKGVAR}`（通常 `/vol1/@appdata/lumen`）
- 管理入口：`/app/lumen`，仅管理员可见
- 运行身份：`root`（需要监听 80/443 等特权端口），`frpc` 子进程继承该身份

## 目录结构

```text
.
├── backend/                 Node.js 后端
│   └── src/
│       ├── index.js         进程入口、Socket 监听、优雅退出
│       ├── app.js           Express 路由与鉴权
│       ├── service.js       业务编排
│       ├── ddns/            动态域名：IP 检测、服务商适配
│       ├── certificates/    ACME 签发、证书存储、HTTP 验证服务
│       ├── proxy/           Web 服务监听与转发
│       └── frp/             frpc 托管与 TOML 生成
├── frontend/                React + Vite + Tailwind 前端
├── packaging/               fnOS 应用包模板
│   ├── manifest
│   ├── config/{privilege,resource}
│   ├── cmd/                 生命周期脚本
│   ├── app/ui/              桌面入口与图标
│   └── wizard/              安装/配置/升级/卸载向导
├── scripts/
│   ├── fetch-frp.mjs        下载并校验 frpc（x86 / ARM）
│   ├── build.mjs            构建前端并产出 x86/arm FPK
│   └── make-icons.py        生成应用图标
└── vendor/                  依赖二进制（不提交，按脚本下载）
```

## 构建

```bash
npm run install:all     # 安装前后端依赖
npm run fetch:frp       # 下载并校验 frp 0.72.0（linux amd64/arm64）
npm run build           # 构建前端 + 打包 x86 / arm FPK
```

只打一个架构：

```bash
node scripts/build.mjs --arch=x86
```

产物：

```text
dist/lumen_1.0.3_x86.fpk
dist/lumen_1.0.3_arm.fpk
dist/SHA256SUMS
```

签名发布前导入飞牛开发者证书：

```bash
fnpack cert import -key ./developer.key -crt ./developer.crt
node scripts/build.mjs --sign
```

## 安装

1. 打开飞牛「应用中心」→ 左下角手动安装 → 选择对应架构的 `.fpk`。
2. 依赖 `nodejs_v24`（manifest 中已声明，安装时自动处理）。
3. 安装完成后启动 Lumen，从桌面或应用中心打开（仅管理员可见）。

## 本地开发

```bash
# 终端 1：后端，监听 127.0.0.1:5002，允许无网关头访问
npm run dev:backend

# 终端 2：前端 Vite，监听 5174
npm run dev:frontend
```

打开 `http://localhost:5174/app/lumen/`。本地开发使用 `vendor/frp/darwin_*` 的 frpc 与 `dev-data/` 数据目录。

运行测试：

```bash
npm --prefix backend test
```

默认跳过的 4 个用例需要外部二进制（Pebble ACME 服务、challtestsrv、frpc/frps），
用法见下节。

默认跳过需要外部二进制的集成测试。需要真实跑通 ACME 与 frpc 时：

```bash
# ACME：下载 pebble 与 pebble-challtestsrv 后
PEBBLE_BIN=/path/to/pebble \
PEBBLE_CHALLTESTSRV_BIN=/path/to/pebble-challtestsrv \
NODE_TLS_REJECT_UNAUTHORIZED=0 \
node --test backend/test/acme-pebble.test.js

# FRP：需要 vendor/frp/<platform>/frps（fetch-frp 在 macOS 下会一起解出）
node --test backend/test/frp-integration.test.js
```

## API

所有接口位于 `/app/lumen/api`，需要网关管理员身份；非 GET 请求需要 `X-Lumen-Request: 1`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/status` | 运行状态、设置与各模块摘要 |
| GET/PATCH | `/settings` | 读取 / 更新全局设置 |
| GET | `/ip/detect?family=4\|6` | 检测公网地址 |
| GET/POST | `/ddns` `/ddns/providers` | 动态域名列表 / 新增 / 服务商清单 |
| PATCH/DELETE | `/ddns/:id` | 修改 / 删除任务 |
| POST | `/ddns/:id/sync` `/ddns/run` | 同步单条 / 全部 |
| GET/POST | `/certificates` | 证书列表 / 新增 |
| PATCH/DELETE | `/certificates/:id` | 修改 / 删除 |
| POST | `/certificates/:id/issue` | 立即签发或续签 |
| POST | `/certificates/check` | 按续签窗口检查全部 ACME 证书，临近过期即续签 |
| POST | `/certificates/:id/refresh` | 重新读取路径证书 |
| GET | `/certificates/:id/download?type=crt\|key` | 下载证书或私钥 |
| GET/POST | `/web` | Web 规则列表 / 新增 |
| PATCH/DELETE | `/web/:id` | 修改 / 删除监听规则 |
| POST | `/web/:id/subrules` | 添加子规则 |
| PATCH/DELETE | `/web/:id/subrules/:subId` | 修改 / 删除子规则 |
| GET/POST | `/frp` | FRP 实例列表（含 frpc 版本）/ 新增 |
| PATCH/DELETE | `/frp/:id` | 修改 / 删除服务器配置 |
| POST | `/frp/:id/proxies` | 在服务器下添加服务 |
| PATCH/DELETE | `/frp/:id/proxies/:proxyId` | 修改 / 删除服务（热重载） |
| POST | `/frp/:id/visitors` | 添加访问者 |
| PATCH/DELETE | `/frp/:id/visitors/:visitorId` | 修改 / 删除访问者 |
| POST | `/frp/:id/start` `stop` `restart` `reload` | 实例控制 |
| GET | `/frp/:id/config` `/frp/:id/logs` | 实际配置 / 实例日志 |
| POST | `/import/lucky` | 从 Lucky 预检或执行迁移（`dryRun`） |
| GET | `/backup` | 导出备份 |
| POST | `/restore` | 导入备份 |
| GET | `/logs` | 增量日志 |

## 已知限制

- 应用以 **root** 运行，因为 Web 服务需要绑定 80/443 之类的特权端口。请只在可信环境安装。
- Web 服务只处理 HTTP/HTTPS。RDP、FTP、SMB 等非 HTTP 协议请改用 FRP 的 TCP 代理。
- FRP 只托管客户端；需要自己的 frps 服务器。P2P（XTCP）能否穿透取决于双方 NAT 类型。
- HTTP-01 需要 80 端口对公网可达；被飞牛网关占用时请使用 DNS-01。
- Let's Encrypt 对同一域名有签发频率限制，调试时请在设置里打开测试环境。
- 未签名 FPK 只适合本地安装测试，正式分发需要飞牛开发者证书。
- `appcenter-cli install-fpk` 不会覆盖已安装的同名应用；本地反复测试新包需要先在应用中心卸载，或在 Web 界面走升级。

## 致谢

- [Lucky](https://github.com/gdy666/lucky)：功能与交互参考。
- [Momo](https://github.com/AlickH/Momo)：飞牛原生窗口外壳的参考实现。
- [acme-client](https://github.com/publishlab/node-acme-client)（MIT）：ACME 协议客户端。
- [frp](https://github.com/fatedier/frp)（Apache-2.0）：内网穿透内核。
- [飞牛 fnOS 开发者文档](https://developer.fnnas.com/)：Native 应用、统一网关与生命周期规范。

## License

Lumen 自身代码以 MIT 发布。随包分发的 frp 为 Apache-2.0，见发布包内 `frp/VERSION` 与上游许可。
