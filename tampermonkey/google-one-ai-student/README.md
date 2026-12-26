# Google One AI Student verificationId 提取器

一个 Tampermonkey 脚本：从 [Google One 的 AI Student 页面](https://one.google.com/u/0/ai-student)
加载到的响应里，提取 SheerID 学生验证链接上的 `verificationId`、完整链接本身和当前登录邮箱，各给出复制按钮。

页面上的「Verify student status → Continue」按钮会跳到：

```
https://services.sheerid.com/verify/<programId>/?verificationId=<24 位十六进制>&redirectUrl=…
```

这条链接不在可见 DOM 的任何属性里，而是藏在页面内嵌的数据脚本中（还被转义成
`\u003d` / `\u0026`），在 DevTools 里翻起来很费劲——脚本把它找出来，一键复制。

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)
2. Tampermonkey → 管理面板 → 「+」新建脚本，粘贴
   `google-one-ai-student.user.js` 全部内容并保存（Ctrl+S）
3. 打开 `https://one.google.com/u/0/ai-student`（任何以 `/ai-student` 结尾的
   Google One 地址都行），右下角出现「提取 verificationId」胶囊按钮

脚本匹配整个 `one.google.com/*`，但悬浮按钮只在 `/ai-student` 页面出现；
其余页面只静默装着接口钩子（见「原理」），不显示任何东西。

## 使用

| 状态 | 表现 |
|---|---|
| 页面加载完 | 胶囊按钮右上角亮起绿点 = 已在页面数据里检测到 verificationId |
| 点按钮 | 展开卡片「提取结果」：verificationId 与当前登录邮箱各一行（等宽字体、可选中），各带「复制」按钮，下方标注来源 |
| 点「查看完整链接 · N」 | 展开（再点收起）这个 verificationId 名下的全部完整链接——页面上每个 offer 一条，彼此只差 `redirectUrl`；每条占满一行自动折行，各带「复制」按钮。复制的是还原 `\u003d` / `\u0026` 之后能直接打开的地址 |
| 点「复制」 | 按钮变绿显示「已复制」（1.8 秒后复原）；所有复制途径都失败时显示红色「复制失败」 |
| 没找到 verificationId | 卡片改为「未找到 verificationId」：说明 + 可能原因 + 诊断行，附「重试」；邮箱若能找到仍会列出 |
| 页面里没有邮箱 | verificationId 照常列出，下方加一行「未在页面里找到登录邮箱」 |
| 再点按钮 / Esc / × | 收起卡片 |

- 页面里出现多个不同的 ID 时逐个列出，各带复制按钮与来源标注
- 怎么认「当前登录邮箱」见下一节；认不出来时不硬猜，把候选邮箱全部列出并标注「未能确定当前账号」
- 卡片跟随系统深色模式，窄屏下复制按钮自动换到值的下一行
- 复制依次尝试 `navigator.clipboard.writeText` → `GM_setClipboard` → `execCommand('copy')`

## 原理

**数据在哪。** 对 2026-12-26 另存的一份 `ai-student` 文档响应（1.16 MB HTML）做静态分析：

- verificationId 在 Wiz 框架的数据脚本节点里：

  ```html
  <script class="ds:0" nonce="…">AF_initDataCallback({key: 'ds:0', …, data: […]});</script>
  ```

  字符串按 JS 字面量转义（`=` → `\u003d`、`&` → `\u0026`）；同一页面上同一个 ID 出现多次
  （每个 offer × Continue / Cancel，那份里是 6 处）。这个节点解析后一直留在 DOM 里。
  其中完整链接有 3 条（每个 offer 一条，各出现 2 次），彼此只差 `redirectUrl` 末尾的 `sc` 参数。
- 当前登录邮箱在那份响应里出现 12 处，全是同一个地址，也是整份文档里唯一的邮箱：

  ```js
  window.WIZ_global_data = {…, "oPEP7c": "<email>", …}   // <script data-id="_gd">，键名是混淆过的
  "You're currently signed in as <email>. We'll redirect you to SheerID …"   // 学生优惠弹窗文案，6 处
  ```

  其余在 `_ij` 账号信息脚本、Google 账号卡片的 markup 里。

**怎么取。**

1. **主路——扫 DOM。** 点按钮时读一遍 `document.documentElement.outerHTML`，先统一还原
   几层转义（`\u003d`、batchexecute 式的双重转义 `\\u003d`、`\/`、属性里的 `&amp;`），
   再用一条正则截出整条 URL，交给 `URL` 解析取 `verificationId`——不假设参数顺序，也不写死 programId；
   截出来的整条 URL 原样留着，按 verificationId 归组，供查看与复制。
   邮箱用一条通用的邮箱正则收集。`DOMContentLoaded` / `load` 时各预扫一次（用来点亮绿点），
   结果取并集累加，数据节点之后被页面清掉也不丢。
2. **认当前邮箱。** 页面里只有一个邮箱就直接算；有多个时看两个强信号——`window.WIZ_global_data`
   里值恰好是邮箱的字段恰好一个就用它（与界面语言无关），其次弹窗文案「signed in as」恰好一个；
   都定不下来就不硬猜，候选全部列出。认出来的那一行会注明依据（如「Wiz 全局数据字段 oPEP7c」），
   页面里还有别的邮箱时只提一句数量。
3. **旁路——旁听接口。** 若是从站内客户端路由跳进 `ai-student`、或链接改由 RPC 下发，数据只出现在
   页面自己收到的 `fetch` / XHR 响应里。脚本在 `document-start` 时于页面主世界挂钩
   `fetch` 与 `XMLHttpRequest.prototype.send`，原样透传，只读同源的文本类响应，读完即弃、只留结果；
   读取有字节数（4 MB）与耗时（15 s）双上限，长连接流和超大响应自己放手。钩子装不上不影响主路
   （「未找到」的诊断行会显示接口钩子是否生效）。
4. **不重新请求页面。** `verificationId` 形如 Mongo ObjectId，前 4 字节是生成时间戳（样例对应保存前
   十几分钟），推测每次加载页面都会新生成一个——重新请求拿到的未必是页面上这个，所以只读页面已有的数据。

**对页面的写入**仅限上述两个透明钩子和一个 Shadow DOM 悬浮层；不改页面数据、不发任何请求、不用
`innerHTML`（`one.google.com` 强制 `require-trusted-types-for 'script'`，脚本全部走 `createElement`）。
站点 CSP 目前没有 `style-src`，内联 `<style>` 可用；脚本仍备了 CSSOM（构造样式表）兜底，
将来收紧也不至于裸奔。

## 验证

```bash
npm install && npx playwright install chromium
node demo/verify.mjs                                           # 仿真场景 S0–S7、S9–S12
node demo/verify.mjs --response <保存的 ai-student 响应 html>    # 追加 S8：对真实响应做端到端提取
node demo/verify.mjs --shots <目录>                            # 顺带输出各状态截图
```

`demo/verify.mjs` 起一个本地 HTTP 服务复刻 Google One 的关键环境——Wiz 数据脚本与全局数据
（`demo/ai-student.html`，programId / verificationId / 邮箱全是合成假数据）、与真实站点一致的响应头
（Trusted Types 强制 + nonce CSP）、`fetch` / XHR 下发数据（`demo/fixtures/`）——注入 userscript +
GM shim 后逐场景断言，任一失败则退出码非 0：

| 场景 | 覆盖 |
|---|---|
| S0 | 对照组：不注入脚本时没有悬浮按钮 |
| S1 | 整页加载：预扫描点亮绿点、点开列出正确的 ID 与当前登录邮箱（各带来源说明）、两者都能复制到剪贴板；完整链接默认收起、入口显示条数，展开是 3 条已还原转义的地址、可整条复制、可再收起；收起卡片 / Esc |
| S2 | 接口下发：`fetch`（单层转义）与 XHR（batchexecute 双重转义）里的 ID 与完整链接都能取到；页面邮箱 + 接口邮箱并存时按 Wiz 全局数据字段认出当前账号；钩子不影响页面（5 MB 响应、`responseType=json`、原生 `Response`） |
| S3 | 没找到 verificationId：说明、诊断行，邮箱照样可复制；数据晚到后「重试」能取到（含属性里的 `&amp;` 与不同参数顺序），完整链接各自挂在对应 ID 下 |
| S4 | 站内客户端路由：从 `/home` 跳进 `/ai-student` 后按钮出现、接口下发的 ID 与邮箱能取到，离开后隐藏 |
| S5 | 严格 CSP（`style-src 'self'`）：样式经 CSSOM 兜底生效 |
| S6 | 复制降级：Clipboard API 被拒时走 `GM_setClipboard` |
| S7 | 深色与窄屏布局；窄屏下展开的完整链接自动折行、不横向溢出 |
| S8 | 真实响应：ID、匹配数、邮箱、完整链接都与独立正则直接从响应文本里数出的一致（邮箱与链接只比对，不在输出里回显） |
| S9 | 页面里没有邮箱：只列 ID，并提示未找到登录邮箱 |
| S10 | 有多个邮箱但认不出当前账号：候选全部列出并标注，照样可复制 |
| S11 | 多邮箱且全局数据字段为空：退而靠弹窗文案「signed in as」认出当前账号 |
| S12 | 页面里有多个邮箱：靠 Wiz 全局数据字段认出当前账号，其余只提示数量 |

S8 默认读取 `references/ai-student-response.html`（该目录已 gitignore，放一份另存的响应即可），
也可用 `--response` 指定路径；两者都没有时自动跳过。

## 已知限制（诚实声明）

- **未在登录态的真实浏览器里实测。** 依据是一份响应的静态分析 + 在这份响应上的端到端自动化验证；
  Tampermonkey 的各沙箱模式下接口钩子是否生效未能实测（钩子只是旁路，失效不影响主路）。
- 「当前登录邮箱」的认定依赖页面结构：全局数据里的邮箱字段键名是混淆过的（样例里是 `oPEP7c`），
  脚本不认键名、只认「值恰好是邮箱」，但 Google 若不再把邮箱放进 `WIZ_global_data`，就只剩
  「页面中唯一的邮箱」和仅英文界面才有的「signed in as」两条依据；都没有时会把候选全部列出让使用者自己挑。
- Google 若调整数据结构（链接换了位置、改由跨域接口下发等），需要相应更新正则或钩子。
- 一个 verificationId 名下的完整链接最多列出 10 条，超出只提示数量；复制出来的是还原转义后的地址，
  页面里存的 `\u003d` / `\u0026` 形态本身不是合法 URL，没有保留。
- 接口钩子只读**同源**的文本类响应；跨域接口下发的数据读不到。
- 悬浮按钮固定在右下角；若与页面自身元素重叠，改 `UI_CSS` 里 `#wrap` 的 `right` / `bottom` 即可。
- 提取到的是页面当前数据里的 ID；它是否随时间失效、是否每次加载都变化，取决于 Google / SheerID 侧。
