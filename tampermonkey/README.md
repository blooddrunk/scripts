# Tampermonkey 脚本集

个人油猴（Tampermonkey）脚本集，**每个脚本一个独立目录**，互不依赖。
本目录是 monorepo `scripts` 中浏览器脚本（依赖 Tampermonkey 插件运行）的统一子项目；
不依赖浏览器的独立 CLI 工具不放在这里（如 Raksmart 抢购的 Node 版本在
[`../vps-order/raksmart-api-sniper/`](../vps-order/raksmart-api-sniper/)）。

## 脚本索引

| 脚本 | 说明 |
|---|---|
| [网页体验自由 (Web UX Freedom)](web-ux-freedom/) | 解除网站前端体验限制：切屏/失焦检测、强制全屏、禁复制/禁右键、快捷键屏蔽、反反调试、诚信粘贴守卫、PrintScreen 拦截、键盘行为记录器等，全部功能可按站点开关 |
| [网大助手 (Wangda Helper)](wangda/) | 中国移动网大（网上人才发展中心）辅助：课程 / 课程专题自动连播（跨页面队列、断点续学、卡死自愈、自动点"继续学习"、已完成课件自动跳过且倍速/静音对已学完的课程同样生效）、考试 7 种题型一键复制、解除 DevTools 禁用与"停靠 DevTools 记切屏"、恢复右键/复制/选中；由 course-present.js 与 exam-present.js 合并而来 |
| [Raksmart VPS 自动下单助手](raksmart-auto-order/) | Raksmart 特价 VPS 定时抢购（**v2 API 直连**）：绕过页面 DOM 直接调 Medusa 后端完成报价校验与下单结账，页面卡顿不影响；按单次/每日场次调度、防重复下单锁、状态面板 |
| [Google One AI Student verificationId 提取器](google-one-ai-student/) | 从 one.google.com/ai-student 页面加载到的响应里提取 SheerID 学生验证链接上的 verificationId、完整链接与当前登录邮箱：链接藏在页面内嵌的 Wiz 数据脚本里（还被 JS 字面量转义），脚本扫 DOM 取出，另旁听同源 fetch / XHR 作旁路；多个邮箱时按 Wiz 全局数据字段认出当前账号；右下角悬浮按钮点开即见各项与复制按钮，完整链接可展开查看，没找到时给出原因说明 |

> Raksmart 抢购的独立 Node.js 版本（不依赖浏览器）已移至
> [`../vps-order/raksmart-api-sniper/`](../vps-order/raksmart-api-sniper/)，
> 含完整接口逆向文档。

## 目录约定

添加新脚本时，新建一个与脚本同名的目录，按以下布局放置（`demo/` 与
`references/` 按需可选）：

```
<脚本名>/
├── <脚本名>.user.js   # 脚本本体（Tampermonkey 直接安装）
├── README.md          # 该脚本的文档：安装、功能、原理、已知限制
├── demo/              # （可选）复刻目标行为的 demo 页 + Playwright 自动化验证
└── references/        # （可选，已 gitignore）逆向分析材料等本地文件
```

- 验证工具链（Playwright）由根目录 `package.json` 统一提供，
  `npm install` 一次即可供所有脚本的 `demo/verify.mjs` 使用
- `references/` 与 `.playwright-cli/` 在仓库根 `.gitignore` 中按目录名匹配
  （任意层级生效），各脚本目录下均会自动忽略

## 验证

```bash
npm install && npx playwright install chromium
node web-ux-freedom/demo/verify.mjs
node wangda/demo/verify.mjs        # S11/S13 需要本地的 references/ 与同级 web-ux-freedom/，否则自动跳过
node google-one-ai-student/demo/verify.mjs   # 可加 --response <保存的 ai-student 响应> 追加真实响应场景，否则跳过 S8
```
