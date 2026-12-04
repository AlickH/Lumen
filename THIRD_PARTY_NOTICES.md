# 第三方组件

Lumen 只随包分发下列第三方组件，自身代码见仓库根目录。

## frp（frpc）

- 版本：0.72.0
- 上游：https://github.com/fatedier/frp
- 许可：Apache License 2.0
- 用途：FRP 内网穿透客户端。构建时由 `scripts/fetch-frp.mjs` 下载官方发布包，用官方 `frp_sha256_checksums.txt` 校验后只取出 `frpc` 放入 `app/frp/frpc`。
- 发布包内 `frp/VERSION` 记录实际版本号。

## Node.js 后端依赖

以下依赖随 `backend/node_modules` 一起打包：

| 包 | 许可 | 用途 |
| --- | --- | --- |
| express | MIT | HTTP 服务与静态资源 |
| acme-client | MIT | ACME（RFC 8555）证书签发 |
| axios | MIT | acme-client 的 HTTP 客户端 |
| @peculiar/x509 | MIT | CSR 生成与解析 |
| asn1js | BSD-2-Clause | ASN.1 编解码 |
| pvutils / pvtsutils / tslib | MIT | @peculiar/x509 的运行时依赖 |

完整依赖清单与许可见 `backend/node_modules/*/package.json`。

## 前端依赖

| 包 | 许可 | 用途 |
| --- | --- | --- |
| react / react-dom | MIT | 界面框架 |
| react-router-dom | MIT | 路由 |
| lucide-react | ISC | 图标 |
| @trimjs/web-app | MIT | 飞牛 fnOS 窗口宿主接口 |
| vite / tailwindcss | MIT | 构建与样式 |

`vite`、`tailwindcss` 等仅用于构建，不进入 FPK。

## 参考实现

- [Lucky](https://github.com/gdy666/lucky)：本应用实现的功能范围与交互参考。Lumen 与 Lucky 没有代码复用。
- [Momo](https://github.com/AlickH/Momo)：飞牛原生窗口外壳（侧边栏 + 圆角悬浮面板）与统一网关接入方式的参考。
