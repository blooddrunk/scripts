# scripts

个人实用工具脚本 monorepo：收录独立 CLI、浏览器油猴脚本等个人效率工具。

> **2026-12 拆分说明**：原 `homelab/` 目录（OpenWrt、Headscale、daed、PVE、Sub-Store、VPS 代理等 7 个子项目）已通过 `git subtree split` 完整保留历史独立拆出至 [`blooddrunk/homelab`](https://github.com/blooddrunk/homelab)；拆仓前快照已打 tag `pre-homelab-split`。

## 目录结构

```text
scripts/
├── vps-order/          # VPS 抢购/下单命令行工具（独立 CLI，不依赖浏览器）
│   ├── lightlayer/
│   └── raksmart-api-sniper/
├── tampermonkey/       # 油猴脚本集（依赖 Tampermonkey 浏览器插件运行）
│   ├── web-ux-freedom/
│   ├── wangda/
│   └── raksmart-auto-order/
└── wsl-dev-setup/      # [Legacy] Ubuntu/WSL2 开发环境一键安装（现已由 win-dev-workstation 替代）
```

## 项目索引

| 项目 | 用途 | 运行环境 | 入口 |
|---|---|---|---|
| [vps-order/lightlayer](vps-order/lightlayer/) | LightLayer 特价 VPS 下单/守候 CLI（试算、下单、并发守候、防超订） | 本地终端，Python 3 纯标准库 | `lightlayer.py` |
| [vps-order/raksmart-api-sniper](vps-order/raksmart-api-sniper/) | Raksmart 特价 VPS 抢购 CLI（OAuth 四跳登录、时钟校准、并行下单），含完整接口逆向文档 | 任意 Node ≥ 18 机器（建议低延迟 VPS），零依赖 | `raksmart-api-sniper.mjs` |
| [tampermonkey/web-ux-freedom](tampermonkey/web-ux-freedom/) | 解除网站前端体验限制（切屏检测、强制全屏、禁复制、反反调试等），按站点可开关 | 浏览器 + Tampermonkey | `web-ux-freedom.user.js` |
| [tampermonkey/wangda](tampermonkey/wangda/) | 浏览器油猴脚本 | 浏览器 + Tampermonkey | `tampermonkey/wangda/` |
| [tampermonkey/raksmart-auto-order](tampermonkey/raksmart-auto-order/) | Raksmart 特价 VPS 定时抢购（v2 API 直连，不操作 DOM） | 浏览器 + Tampermonkey | `raksmart-auto-order.user.js` |
| [wsl-dev-setup](wsl-dev-setup/) | [Legacy] Ubuntu/WSL2 开发环境一键安装（zsh + OMZ + P10k、nvm、pnpm、gh、CLI 工具集） | Ubuntu on WSL2 | `install.sh` |

## 私密文件约定

真实凭据与部署实例文件**绝不入库**，由根 [.gitignore](.gitignore) 统一排除，各目录只保留 `*.example.*` 模板：

- `vps-order/lightlayer/.env`（商家账号）
- `vps-order/raksmart-api-sniper/config.json`（下单参数与运行状态）

## 许可证

[MIT](LICENSE)
