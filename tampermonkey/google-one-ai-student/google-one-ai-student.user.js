// ==UserScript==
// @name         Google One AI Student verificationId 提取器
// @namespace    https://github.com/jelinenaro/tampermonkey
// @version      1.2.0
// @description  从 one.google.com/ai-student 页面加载到的响应里提取 SheerID 验证链接（services.sheerid.com/verify/…?verificationId=…）上的 verificationId、完整链接和当前登录邮箱：右下角悬浮按钮，点开即见各项与复制按钮；没找到时给出原因说明。
// @author       jelinenaro
// @match        https://one.google.com/*
// @run-at       document-start
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @sandbox      JavaScript
// @noframes
// @license      MIT
// ==/UserScript==

/*
 * 设计说明
 *
 * 依据：2026-12-26 另存到本地的 https://one.google.com/u/0/ai-student 文档响应（1.16 MB HTML）及其真实响应头，
 * 做静态分析得出；尚未在登录态下逐项实测。Google 改版后需重新核对。
 *
 * 数据在哪
 *   学生优惠弹窗（数据里的名字是 "GoogleOne.AiStudentDialog"）的 Continue / Cancel 按钮上挂着 SheerID 验证链接：
 *     https://services.sheerid.com/verify/<programId>/?verificationId=<24 位十六进制>&redirectUrl=…
 *   链接不在可见 DOM 的属性里，而在页面内嵌的数据脚本中：
 *     <script class="ds:0" nonce="…">AF_initDataCallback({key: 'ds:0', hash: '1', data: […], sideChannel: {}});</script>
 *   字符串按 JS 字面量转义（= → \u003d、& → \u0026）；同一页面上同一个 ID 出现多次（每个 offer × Continue/Cancel，
 *   分析的那份里是 6 处）。这个节点解析后一直留在 DOM 里，读 document.documentElement.outerHTML 就能拿到。
 *   完整链接也一并留下：同一个 ID 对应多条只差 redirectUrl 的链接（每个 offer 一条，那份里是 3 条），卡片里
 *   默认收起，点「查看完整链接」展开，每条都能复制。还原成 = / & 之后才是能直接打开的地址。
 *
 * 邮箱在哪
 *   当前登录邮箱在那份响应里出现 12 处，全是同一个地址，也是整份文档里唯一的邮箱：
 *     window.WIZ_global_data = {…, "oPEP7c": "<email>", …}        ← <script data-id="_gd">，键名是混淆过的
 *     "You're currently signed in as <email>. We'll redirect you…"  ← 学生优惠弹窗文案，6 处，随界面语言变
 *     其余在 _ij 账号信息脚本、Google 账号卡片的 markup 里
 *   怎么认"当前"：页面里只有一个邮箱就直接算；有多个时看两个强信号——Wiz 全局数据里值恰好是邮箱的字段
 *   （与界面语言无关），其次弹窗文案「signed in as」；都定不下来就不硬猜，全部列出并说明。
 *
 * 怎么取
 *   1. 主路：点按钮时扫一遍 outerHTML。不重新请求页面——verificationId 形如 Mongo ObjectId，前 4 字节是生成
 *      时间戳（那份样例对应保存前十几分钟），推测每次加载页面都会新生成一个，重新请求拿到的未必是页面上这个。
 *   2. 旁路：若是从站内客户端路由跳进 ai-student、或链接改由 RPC 下发，数据只出现在页面自己的 fetch / XHR
 *      响应里。document-start 时在页面主世界旁听同源文本响应，读完即弃，只留提取结果；装不上不影响主路。
 *   3. 取法：先把 \u003d / \\u003d / \/ / &amp; 这几层转义统一还原，再用一条正则截出整个 URL，交给 URL 解析取
 *      verificationId——不假设参数顺序，也不写死 programId；截出来的整条 URL 原样留着供查看与复制。
 *
 * 对页面的写入：只挂钩 fetch / XMLHttpRequest.prototype.send（原样透传）和右下角一个 Shadow DOM 悬浮层，
 * 不改页面数据、不发任何请求。
 *
 * 站点约束（来自真实响应头）：one.google.com 强制 require-trusted-types-for 'script'——innerHTML / eval 一律不用，
 * 全部走 createElement；CSP 没有 style-src，内联 <style> 可用，但仍备了 CSSOM 兜底。
 */

(function () {
  'use strict';

  /* ================= 0. 环境 ================= */

  const VERSION = '1.2.0';
  // 悬浮按钮只在这类路径上出现（/ai-student、/u/0/ai-student …）。脚本匹配整个 one.google.com：
  // 其余页面只装接口钩子，这样从站内客户端路由跳进 ai-student 时脚本已经在场
  const TARGET_PATH_RE = /\/ai-student\/?$/i;
  const HOST_ID = 'g1-ai-student-vid';
  const CARD_ID = 'g1-ai-student-vid-card';
  const TITLE_ID = 'g1-ai-student-vid-title';
  const LINKS_ID = 'g1-ai-student-vid-links';
  const MAX_LINKS_SHOWN = 10;                    // 完整链接条数上限，再多只提示数量
  const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;   // 接口响应超过这个大小就不读了
  const MAX_RESPONSE_MS = 15000;                // 读太久（长连接流）就放手

  // 页面主世界：fetch / XHR 的钩子只有装在这里才看得到页面自己发的请求（沙箱 window 上改了页面也不经过）
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const DOC = document;
  try { if (W.top !== W.self) return; } catch (e) { return; }

  const onTargetPage = () => TARGET_PATH_RE.test(location.pathname);

  /* ================= 1. 提取：一段文本 → verificationId 列表 + 完整链接 + 邮箱列表 ================= */

  // 链接在页面里从来不是裸 URL：内嵌数据是 JS 字符串字面量（= 与 & 写成 \u003d / \u0026）；
  // batchexecute 这类"JSON 里套 JSON"的响应会再多转义一层（\\u003d、\/）；进了 outerHTML 属性则成了 &amp;。
  // 所以先统一还原这几层转义，再用一条简单的正则截出整个 URL，交给 URL 解析取参数——不假设参数顺序、不写死 programId。
  const VERIFY_URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*sheerid\.com\/verify\/[^/?#"'<>\s\\]+\/\?[^"'<>\s\\]*/gi;
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  // 两个强信号，用来在页面出现多个邮箱时认出"当前登录账号"：
  //   gd     —— Wiz 全局数据里值恰好是邮箱的字段，形如 window.WIZ_global_data = {"oPEP7c":"<email>", …}
  //   signin —— 学生优惠弹窗的文案 "You're currently signed in as <email>"（只有英文界面才有）
  const WIZ_GD_RE = /window\.WIZ_global_data\s*=\s*(\{[\s\S]*?\})\s*;/g;
  const GD_EMAIL_RE = /"([A-Za-z0-9_]{1,32})":"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})"/g;
  const SIGNIN_RE = /signed in as\s+\(?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;
  const SKIP_TYPE_RE = /^(?:image|audio|video|font|model)\/|octet-stream|event-stream/i;

  function flatten(text) {
    return text
      .replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\+\//g, '/')
      .replace(/&(?:amp|#38|#x26);/gi, '&');
  }

  // 返回 {
  //   ids:    Map<verificationId, 次数>,
  //   urls:   Map<完整链接, { url, count, id }>,     按首次出现的顺序
  //   emails: Map<小写邮箱, { email, count, gd, gdKey, signin }>,
  // }
  function extractAll(text) {
    const out = { ids: new Map(), urls: new Map(), emails: new Map() };
    if (!text || (!/sheerid/i.test(text) && !/@|\\u0040/i.test(text))) return out;
    const flat = flatten(text);
    for (const m of flat.matchAll(VERIFY_URL_RE)) {
      const full = m[0].startsWith('http') ? m[0] : `https://${m[0]}`;   // 没截到 scheme 的按 https 补上
      let id = null;
      try { id = new URL(full).searchParams.get('verificationId'); } catch (e) { /* 截出来的不是合法 URL */ }
      if (!id || id.length > 256) continue;
      out.ids.set(id, (out.ids.get(id) || 0) + 1);
      const row = out.urls.get(full) || { url: full, count: 0, id };
      row.count += 1;
      out.urls.set(full, row);
    }
    for (const m of flat.matchAll(EMAIL_RE)) {
      const key = m[0].toLowerCase();
      const row = out.emails.get(key) || { email: m[0], count: 0, gd: false, gdKey: '', signin: false };
      row.count += 1;
      out.emails.set(key, row);
    }
    for (const gd of flat.matchAll(WIZ_GD_RE)) {
      for (const m of gd[1].matchAll(GD_EMAIL_RE)) {
        const row = out.emails.get(m[2].toLowerCase());
        if (row) { row.gd = true; row.gdKey = m[1]; }
      }
    }
    for (const m of flat.matchAll(SIGNIN_RE)) {
      const row = out.emails.get(m[1].toLowerCase());
      if (row) row.signin = true;
    }
    return out;
  }

  /* ================= 2. 数据来源：页面 DOM + 接口响应 ================= */

  const state = {
    domIds: new Map(),        // 页面 DOM 里扫到的 verificationId → 次数，逐次取并集累加
    domUrls: new Map(),       // 页面 DOM 里扫到的完整链接 → { url, count, id }
    domEmails: new Map(),     // 页面 DOM 里扫到的邮箱 → { email, count, gd, gdKey, signin }
    domBytes: 0,
    netIds: new Map(),        // 接口响应里累计到的结果（响应体读完即弃，只留结果）
    netUrls: new Map(),
    netEmails: new Map(),
    netSeen: 0,               // 捕获到并检查过的文本响应数
    hook: { fetch: false, xhr: false },
  };

  // DOM 每次重扫都是同一份页面的快照：与已存结果取并集，次数取大者——数据节点若在页面启动后被清掉，之前扫到的也还在
  function mergeDom({ ids, urls, emails }) {
    mergeHits(state.domIds, ids, Math.max);
    mergeHits(state.domUrls, urls, Math.max);
    mergeEmails(state.domEmails, emails, (a, b) => Math.max(a, b));
  }

  // 接口响应是逐条到达的：与已存结果取并集，次数相加
  function mergeNet({ ids, urls, emails }) {
    mergeHits(state.netIds, ids, (a, b) => a + b);
    mergeHits(state.netUrls, urls, (a, b) => a + b);
    mergeEmails(state.netEmails, emails, (a, b) => a + b);
  }

  // 通用并集：from 是 <key, 次数> 或 <key, { count, … }>，并入同形的 into，首次见到时原样收下
  function mergeHits(into, from, tally) {
    for (const [key, info] of from) {
      if (typeof info === 'number') into.set(key, tally(into.get(key) || 0, info));
      else into.set(key, { ...info, count: tally((into.get(key) || info).count, info.count) });
    }
  }

  function mergeEmails(into, from, tally) {
    for (const [key, info] of from) {
      const row = into.get(key) || { email: info.email, count: 0, gd: false, gdKey: '', signin: false };
      row.count = tally(row.count, info.count);
      row.gd = row.gd || info.gd;
      row.signin = row.signin || info.signin;
      if (!row.gdKey) row.gdKey = info.gdKey;
      into.set(key, row);
    }
  }

  // 合并两个来源 → {
  //   ids:    [{ id, count, fromDom, fromNet }],
  //   urls:   [{ url, count, id, fromDom, fromNet }],
  //   emails: { current, basis, others },
  // }
  function collect() {
    const ids = new Map();
    const urls = new Map();
    const emails = new Map();
    const take = (hitIds, hitUrls, hitEmails, key) => {
      for (const [id, n] of hitIds) {
        const row = ids.get(id) || { id, count: 0, fromDom: 0, fromNet: 0 };
        row[key] = n;
        row.count += n;
        ids.set(id, row);
      }
      for (const [url, info] of hitUrls) {
        const row = urls.get(url) || { url, id: info.id, count: 0, fromDom: 0, fromNet: 0 };
        row[key] = info.count;
        row.count += info.count;
        urls.set(url, row);
      }
      for (const [k, info] of hitEmails) {
        const row = emails.get(k) || { email: info.email, count: 0, fromDom: 0, fromNet: 0, gd: false, gdKey: '', signin: false };
        row[key] = info.count;
        row.count += info.count;
        row.gd = row.gd || info.gd;
        row.signin = row.signin || info.signin;
        if (!row.gdKey) row.gdKey = info.gdKey;
        emails.set(k, row);
      }
    };
    take(state.domIds, state.domUrls, state.domEmails, 'fromDom');
    take(state.netIds, state.netUrls, state.netEmails, 'fromNet');
    return { ids: [...ids.values()], urls: [...urls.values()], emails: pickCurrentEmail(emails) };
  }

  // 页面里出现多个邮箱时怎么认"当前登录账号"：唯一的那个直接算；否则看强信号——Wiz 全局数据里的邮箱字段
  // 恰好一个就用它（与界面语言无关），其次弹窗文案「signed in as」恰好一个；都定不下来就不硬猜，交给调用方全部列出
  function pickCurrentEmail(all) {
    const list = [...all.values()];
    const sole = (flag) => { const hits = list.filter((e) => e[flag]); return hits.length === 1 ? hits[0] : null; };
    let current = null;
    let basis = '';
    if (list.length === 1) {
      current = list[0];
      basis = '页面中唯一的邮箱';
    } else if (sole('gd')) {
      current = sole('gd');
      basis = `Wiz 全局数据字段 ${current.gdKey}`;
    } else if (sole('signin')) {
      current = sole('signin');
      basis = '弹窗文案「signed in as」';
    }
    return { current, basis, others: list.filter((e) => e !== current) };
  }

  // 主路：数据脚本解析后留在 DOM 里，读一遍 outerHTML 就有
  function scanDom() {
    const html = DOC.documentElement ? DOC.documentElement.outerHTML : '';
    state.domBytes = html.length;
    mergeDom(extractAll(html));
    return collect();
  }

  /* ================= 3. 旁路：旁听页面的 fetch / XHR（可选增强） ================= */

  // 从站内客户端路由跳进 ai-student、或链接改由 RPC 下发时，数据可能只出现在页面自己收到的响应里。
  // document-start 时在主世界挂钩，原样透传，只读同源的文本类响应；装不上也不影响主路。
  function hookNetwork() {
    try { state.hook.fetch = hookFetch(); } catch (e) { /* ignore */ }
    try { state.hook.xhr = hookXhr(); } catch (e) { /* ignore */ }
  }

  function isSameOrigin(url) {
    try { return new URL(url, location.href).origin === location.origin; } catch (e) { return false; }
  }

  function hookFetch() {
    const orig = W.fetch;
    if (typeof orig !== 'function') return false;
    const hooked = function fetch() {
      const promise = orig.apply(this, arguments);
      if (promise && typeof promise.then === 'function') {
        // 旁听挂在派生 promise 上，原 promise 原样返回；自己的失败自己吞，页面无感
        promise.then((res) => { try { inspectFetchResponse(res); } catch (e) { /* ignore */ } }, () => {});
      }
      return promise;
    };
    W.fetch = hooked;
    return W.fetch === hooked;
  }

  function inspectFetchResponse(res) {
    if (!res || !res.ok || !isSameOrigin(res.url)) return;
    const type = res.headers.get('content-type') || '';
    if (SKIP_TYPE_RE.test(type)) return;
    if (Number(res.headers.get('content-length')) > MAX_RESPONSE_BYTES) return;
    readBounded(res.clone()).then(onNetworkText, () => {});
  }

  // 有上限地读完整 body：clone 出来的分支没人消费时浏览器会一直替它缓冲，
  // 长连接流 / 超大响应不设限会把内存吃光，所以按字节数和耗时双保险，超限就取消
  async function readBounded(res) {
    if (!res.body) return res.text();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const started = Date.now();
    let out = '';
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) { reader.cancel().catch(() => {}); return ''; }
        out += decoder.decode(value, { stream: true });
        if (Date.now() - started > MAX_RESPONSE_MS) { reader.cancel().catch(() => {}); return out; }
      }
      return out + decoder.decode();
    } finally {
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
    }
  }

  function hookXhr() {
    const proto = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (!proto || typeof proto.send !== 'function') return false;
    const origSend = proto.send;
    const watched = new WeakSet();
    const hooked = function send() {
      try {
        // 每个实例只挂一次 load 监听（XHR 常被复用：open → send 多轮）
        if (!watched.has(this)) {
          watched.add(this);
          this.addEventListener('load', () => { try { inspectXhr(this); } catch (e) { /* ignore */ } });
        }
      } catch (e) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
    proto.send = hooked;
    return proto.send === hooked;
  }

  function inspectXhr(xhr) {
    const type = xhr.responseType;
    if (type !== '' && type !== 'text') return;     // blob / arraybuffer / json 上读 responseText 会抛
    if (!isSameOrigin(xhr.responseURL)) return;
    onNetworkText(xhr.responseText);
  }

  // 返回是否有新东西入账（verificationId、完整链接或邮箱多了一个）：有则要更新角标，卡片开着时还要重绘
  function onNetworkText(text) {
    if (typeof text !== 'string' || !text) return false;
    state.netSeen += 1;
    const before = state.netIds.size + state.netUrls.size + state.netEmails.size;
    mergeNet(extractAll(text));
    const fresh = state.netIds.size + state.netUrls.size + state.netEmails.size !== before;
    if (fresh) {
      updateDot();
      if (open) render(collect());
    }
    return fresh;
  }

  /* ================= 4. 剪贴板 ================= */

  // 按可靠程度依次尝试：① navigator.clipboard.writeText（文档有焦点时有明确回执）
  // ② GM_setClipboard（油猴自己的实现，没有回执）③ execCommand('copy')
  // 返回 true = ①或③明确成功；'gm' = 只走了②，无法确认；false = 都没成
  async function copyText(text) {
    const focused = () => { try { return DOC.hasFocus(); } catch (e) { return false; } };
    if (focused()) {
      try {
        const wrote = W.navigator.clipboard.writeText(text).then(() => true, () => false);
        if (await Promise.race([wrote, new Promise((r) => setTimeout(() => r(false), 1500))])) return true;
      } catch (e) { /* 落到② */ }
    }
    let viaGm = false;
    try { if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); viaGm = true; } } catch (e) { /* ignore */ }
    if (focused()) {
      const ta = DOC.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;user-select:text;-webkit-user-select:text';
      (DOC.body || DOC.documentElement).appendChild(ta);
      let ok = false;
      try { ta.select(); ok = DOC.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
      if (ok) return true;
    }
    return viaGm ? 'gm' : false;
  }

  /* ================= 5. 悬浮 UI（Shadow DOM） ================= */

  // 贴着 Google 自家的 Material 风格走：胶囊按钮 + 圆角卡片，Google Blue 点缀
  const UI_CSS = `
    *, *::before, *::after { box-sizing: border-box; }
    #wrap {
      position: fixed; right: 24px; bottom: 24px; z-index: 2147483647;
      display: flex; flex-direction: column; align-items: flex-end; gap: 12px;
      max-width: calc(100vw - 48px); pointer-events: auto; direction: ltr;
      font-family: "Google Sans", Roboto, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
      font-size: 14px; line-height: 1.5; color: #1f1f1f; -webkit-font-smoothing: antialiased;
    }
    [hidden] { display: none !important; }
    button { font: inherit; cursor: pointer; margin: 0; }
    button:focus-visible { outline: 2px solid #1a73e8; outline-offset: 2px; }
    svg { width: 20px; height: 20px; fill: currentColor; flex: none; }

    /* 悬浮按钮；右上角绿点 = 已经在页面里检测到 verificationId */
    #launcher {
      position: relative; display: inline-flex; align-items: center; gap: 9px;
      height: 44px; padding: 0 20px 0 14px; border: 1px solid #dadce0; border-radius: 999px;
      background: #fff; color: #1f1f1f; font-size: 14px; font-weight: 500; line-height: 1; white-space: nowrap;
      box-shadow: 0 1px 2px rgba(60, 64, 67, .3), 0 2px 6px 2px rgba(60, 64, 67, .15);
      transition: box-shadow .16s ease, background-color .16s ease, transform .1s ease;
    }
    #launcher svg { color: #1a73e8; }
    #launcher:hover { background: #f8fafd; box-shadow: 0 1px 3px rgba(60, 64, 67, .3), 0 6px 16px 4px rgba(60, 64, 67, .2); }
    #launcher:active { transform: scale(.97); }
    #dot { position: absolute; top: 5px; right: 5px; width: 9px; height: 9px; border-radius: 50%; background: #1e8e3e; box-shadow: 0 0 0 2px #fff; }

    /* 结果卡片 */
    .card {
      width: min(400px, calc(100vw - 48px)); max-height: calc(100vh - 140px); overflow-y: auto;
      padding: 20px 20px 14px; border: 1px solid #dadce0; border-radius: 16px; background: #fff;
      box-shadow: 0 1px 3px rgba(60, 64, 67, .3), 0 8px 24px rgba(60, 64, 67, .2);
      animation: g1-vid-in .18s ease-out;
    }
    @keyframes g1-vid-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { .card { animation: none; } #launcher { transition: none; } }
    .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
    .eyebrow { margin-bottom: 2px; font-size: 12px; font-weight: 500; letter-spacing: .2px; color: #5f6368; }
    .title { font-size: 17px; font-weight: 500; line-height: 1.35; color: #1f1f1f; overflow-wrap: anywhere; }
    .icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; margin: -4px -8px 0 0; border: 0; border-radius: 50%; background: transparent; color: #444746; }
    .icon-btn:hover { background: #f1f3f4; }

    /* 一条可复制的值：小标题 + 值 + 复制按钮，下面一行写它来自哪 */
    .item { margin-top: 12px; }
    .head + .item { margin-top: 0; }
    .label { margin-bottom: 4px; font-size: 12px; font-weight: 500; color: #5f6368; }
    /* 宽度够时值与复制按钮同排；不够时按钮整体掉到下一行，值仍独占一行 */
    .id-row { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: stretch; gap: 8px; }
    /* <code> 的 UA 默认是 white-space: pre，不改的话长 ID 会横向溢出卡片 */
    code { display: flex; align-items: center; flex: 1 1 220px; min-width: 0; padding: 8px 12px; border-radius: 10px; background: #f1f3f4; color: #1f1f1f; font: 500 13.5px/1.4 ui-monospace, "JetBrains Mono", Consolas, "Courier New", monospace; letter-spacing: .3px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
    .copy { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; padding: 0 12px; border: 0; border-radius: 10px; background: #e8f0fe; color: #1967d2; font-size: 13px; font-weight: 500; transition: background-color .16s ease, color .16s ease; }
    .copy span { min-width: 4em; text-align: center; }
    .copy svg { width: 18px; height: 18px; }
    .copy:hover { background: #d2e3fc; }
    .copy:disabled { cursor: default; opacity: .7; }
    .copy[data-state="done"] { background: #e6f4ea; color: #137333; }
    .copy[data-state="fail"] { background: #fce8e6; color: #c5221f; }
    .meta { margin-top: 10px; font-size: 12px; color: #5f6368; }
    .missing { margin-top: 10px; font-size: 12px; color: #5f6368; }

    /* 来源行右侧的「查看完整链接」，以及展开后的链接列表 */
    .meta-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
    .meta-row .meta { margin-top: 0; }
    .link-btn { flex: none; padding: 4px 8px; border: 0; border-radius: 6px; background: transparent; color: #1a73e8; font-size: 12px; font-weight: 500; white-space: nowrap; }
    .link-btn:hover { background: #f1f3f4; }
    .links { margin-top: 6px; padding: 2px 0 2px 12px; border-left: 2px solid #e8eaed; }
    .link + .link { margin-top: 10px; }
    .link-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 6px 0 4px; }
    .link-head .label { margin-bottom: 0; }
    .link-head .copy { padding: 4px 10px; }
    .link code { font-size: 12px; font-weight: 400; line-height: 1.5; letter-spacing: 0; }

    .body { margin: 0 0 8px; color: #3c4043; }
    .body code { display: inline; flex: none; padding: 1px 6px; font-size: 12px; line-height: 1.5; }
    .hints { margin: 0; padding-left: 18px; color: #3c4043; }
    .hints li { margin: 3px 0; }
    .hints li::marker { color: #80868b; }
    .diag { margin-top: 12px; padding-top: 10px; border-top: 1px solid #e8eaed; font: 11.5px/1.5 ui-monospace, Consolas, "Courier New", monospace; color: #80868b; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }

    .foot { display: flex; justify-content: flex-end; margin-top: 10px; }
    .text-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 0; border-radius: 8px; background: transparent; color: #1a73e8; font-size: 13px; font-weight: 500; }
    .text-btn svg { width: 18px; height: 18px; }
    .text-btn:hover { background: #f1f3f4; }
    .tonal { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 18px; border: 0; border-radius: 999px; background: #e8f0fe; color: #1967d2; font-size: 13px; font-weight: 500; }
    .tonal svg { width: 18px; height: 18px; }
    .tonal:hover { background: #d2e3fc; }

    @media (max-width: 600px) { #wrap { right: 16px; bottom: 16px; } }
    @media (prefers-color-scheme: dark) {
      #wrap { color: #e3e3e3; }
      #launcher, .card { background: #1f1f1f; border-color: #444746; color: #e3e3e3; }
      #launcher:hover { background: #2d2f31; }
      #dot { box-shadow: 0 0 0 2px #1f1f1f; }
      .title { color: #e3e3e3; }
      .eyebrow, .meta, .label, .missing { color: #9aa0a6; }
      .body, .hints { color: #c4c7c5; }
      .hints li::marker { color: #9aa0a6; }
      code { background: #2d2f31; color: #e3e3e3; }
      .copy, .tonal { background: #004a77; color: #a8c7fa; }
      .copy:hover, .tonal:hover { background: #1f5f99; }
      .copy[data-state="done"] { background: #0f3d1e; color: #81c995; }
      .copy[data-state="fail"] { background: #4a1f1f; color: #f6aea9; }
      .icon-btn:hover, .text-btn:hover, .link-btn:hover { background: #2d2f31; }
      .links { border-left-color: #333537; }
      .diag { border-top-color: #333537; color: #9aa0a6; }
      .text-btn, .link-btn { color: #a8c7fa; }
    }
  `;

  // Material Icons 的路径（Apache-2.0）
  const ICONS = {
    key: 'M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z',
    copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
    check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    refresh: 'M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  };

  // 站点强制 Trusted Types：不用 innerHTML，全部 createElement
  function h(tag, attrs, ...children) {
    const el = DOC.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children) {
      if (c == null) continue;
      el.appendChild(typeof c === 'string' ? DOC.createTextNode(c) : c);
    }
    return el;
  }

  function icon(d) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = DOC.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = DOC.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
    return svg;
  }

  function fmtSize(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1048576).toFixed(2)} MB`;
  }

  let host = null;
  let root = null;
  let wrap = null;
  let launcher = null;
  let dot = null;
  let card = null;
  let open = false;
  // 哪些 verificationId 名下的完整链接正展开着：重绘卡片时据此恢复
  const openLinks = new Set();

  // 页面 CSP 若禁了内联样式（Google One 目前没有 style-src，以防万一），style 元素拿不到 sheet；
  // 这时改走 CSSOM：构造样式表挂到 shadow root 上，不受 style-src 约束
  function buildStyle() {
    const st = DOC.createElement('style');
    st.textContent = UI_CSS;
    root.appendChild(st);
    if (st.sheet) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(UI_CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (e) { /* ignore */ }
  }

  function mount() {
    if ((host && host.isConnected) || DOC.getElementById(HOST_ID)) return;
    host = DOC.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    root = host.attachShadow({ mode: 'open' });
    buildStyle();

    launcher = h('button', { id: 'launcher', type: 'button', 'data-act': 'toggle', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': CARD_ID, title: '从页面响应里提取 SheerID verificationId、完整验证链接与当前登录邮箱' },
      icon(ICONS.key), h('span', { text: '提取 verificationId' }), dot = h('span', { id: 'dot', hidden: true }));
    card = h('div', { id: CARD_ID, class: 'card', role: 'dialog', 'aria-labelledby': TITLE_ID, hidden: true });
    wrap = h('div', { id: 'wrap' }, card, launcher);
    root.appendChild(wrap);

    root.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('[data-act]');
      if (btn) onAction(btn);
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
    });

    (DOC.body || DOC.documentElement).appendChild(host);
    wrap.hidden = !onTargetPage();
    updateDot();
  }

  function onAction(btn) {
    const act = btn.getAttribute('data-act');
    if (act === 'toggle') { if (open) setOpen(false); else refresh(); }
    else if (act === 'close') setOpen(false);
    else if (act === 'rescan') refresh();
    else if (act === 'copy') copyRow(btn);
    else if (act === 'links') toggleLinks(btn);
  }

  // 每次点开都重新扫一遍 DOM，再与接口里捞到的一起渲染
  function refresh() {
    const result = scanDom();
    updateDot();
    render(result);
    setOpen(true);
  }

  // 挂载前（document-start 到 DOMContentLoaded 之间）这些节点还不存在，各处都要能空跑
  function setOpen(v) {
    if (!card) return;
    open = v;
    card.hidden = !v;
    launcher.setAttribute('aria-expanded', String(v));
    if (v) {
      const el = card.querySelector('[data-act="copy"], [data-act="rescan"]');
      if (el) el.focus({ preventScroll: true });
    } else {
      launcher.focus({ preventScroll: true });
    }
  }

  function updateDot() {
    if (dot) dot.hidden = collect().ids.length === 0;
  }

  // 展开 / 收起某个 verificationId 名下的完整链接：只动现成的节点，不重绘卡片（复制反馈等状态不受影响）
  function toggleLinks(btn) {
    const id = btn.getAttribute('data-value');
    if (openLinks.has(id)) openLinks.delete(id);
    else openLinks.add(id);
    const box = btn.closest('.item').querySelector('.links');
    const show = openLinks.has(id);
    if (box) box.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    btn.textContent = `${show ? '收起' : '查看'}完整链接 · ${box ? box.children.length : 0}`;
  }

  // 这条值来自哪：页面内嵌数据 / 接口响应
  function sourceLine(row) {
    const sources = [];
    if (row.fromDom) sources.push('页面内嵌数据');
    if (row.fromNet) sources.push('接口响应');
    return sources.join(' + ');
  }

  function render(result) {
    if (!card) return;
    const found = result.ids.length > 0;
    card.replaceChildren(
      h('div', { class: 'head' },
        h('div', null,
          h('div', { class: 'eyebrow', text: 'Google One AI Student · SheerID' }),
          h('div', { class: 'title', id: TITLE_ID, text: found ? '提取结果' : '未找到 verificationId' })),
        h('button', { class: 'icon-btn', type: 'button', 'data-act': 'close', 'aria-label': '关闭', title: '关闭' }, icon(ICONS.close))),
      ...(found
        ? result.ids.map((row) => valueItem({
          label: 'verificationId',
          value: row.id,
          meta: `${sourceLine(row)} · ${row.count} 处匹配`,
          links: result.urls.filter((u) => u.id === row.id),
        }))
        : renderEmpty()),
      ...renderEmails(result.emails, found),
      ...(found ? [] : [diagLine()]),
      h('div', { class: 'foot' }, found
        ? h('button', { class: 'text-btn', type: 'button', 'data-act': 'rescan' }, icon(ICONS.refresh), '重新提取')
        : h('button', { class: 'tonal', type: 'button', 'data-act': 'rescan' }, icon(ICONS.refresh), '重试')));
  }

  // 一条可复制的值：小标题 + 值 + 复制按钮，下面一行写它来自哪；
  // links 是这个值名下的完整验证链接（只有 verificationId 才有），默认收起
  function valueItem({ label, value, meta, links = [] }) {
    const shown = links.slice(0, MAX_LINKS_SHOWN);
    const expanded = openLinks.has(value);
    return h('div', { class: 'item' },
      label ? h('div', { class: 'label', text: label }) : null,
      h('div', { class: 'id-row' }, h('code', { text: value }), copyButton(value, `复制${label || 'verificationId'}`)),
      ...(links.length
        ? [
          h('div', { class: 'meta-row' },
            h('div', { class: 'meta', text: meta }),
            h('button', { class: 'link-btn', type: 'button', 'data-act': 'links', 'data-value': value, 'aria-expanded': String(expanded), 'aria-controls': `${LINKS_ID}-${value}`, text: `${expanded ? '收起' : '查看'}完整链接 · ${shown.length}` })),
          h('div', { class: 'links', id: `${LINKS_ID}-${value}`, hidden: !expanded },
            ...shown.map((row, i) => linkItem(row, i, shown.length)),
            links.length > shown.length ? h('div', { class: 'meta', text: `另有 ${links.length - shown.length} 条未列出` }) : null),
        ]
        : [meta ? h('div', { class: 'meta', text: meta }) : null]));
  }

  function copyButton(value, ariaLabel) {
    return h('button', { class: 'copy', type: 'button', 'data-act': 'copy', 'data-value': value, 'data-state': 'idle', 'aria-label': ariaLabel },
      icon(ICONS.copy), h('span', { text: '复制' }));
  }

  // 一条完整链接：小标题「链接 i/n」+ 复制按钮，下面是占满一行的地址（自动折行）
  function linkItem(row, index, total) {
    return h('div', { class: 'link' },
      h('div', { class: 'link-head' },
        h('span', { class: 'label', text: `链接 ${index + 1}/${total}` }),
        copyButton(row.url, `复制完整链接 ${index + 1}`)),
      h('code', { text: row.url }));
  }

  // 没找到 verificationId 时的说明（正文 + 提示）；邮箱行排在它后面，再往后是诊断行
  function renderEmpty() {
    const hints = [];
    if (!onTargetPage()) hints.push('当前地址不是 AI Student 页面（路径应以 /ai-student 结尾）。');
    hints.push('页面还没加载完：等加载结束后点「重试」。');
    hints.push('未登录，或页面没有向当前账号下发学生验证入口——链接随页面数据一起下发，不下发就无从提取。');
    return [
      h('p', { class: 'body' }, '当前页面的响应里没有 SheerID 验证链接（形如 ', h('code', { text: 'services.sheerid.com/verify/…?verificationId=…' }), '）。可能的原因：'),
      h('ul', { class: 'hints' }, ...hints.map((t) => h('li', { text: t }))),
    ];
  }

  function renderEmails({ current, basis, others }, idFound) {
    if (!current && others.length === 0) {
      return idFound ? [h('div', { class: 'missing', text: '未在页面里找到登录邮箱' })] : [];
    }
    // 认不出当前账号时不硬猜：把候选都列出来，由使用者自己挑
    if (!current) {
      return others.slice(0, 5).map((row) => valueItem({ label: '邮箱（未能确定当前账号）', value: row.email, meta: sourceLine(row) }));
    }
    const extra = others.length ? ` · 另有 ${others.length} 个邮箱未列出` : '';
    return [valueItem({ label: '当前登录邮箱', value: current.email, meta: `${sourceLine(current)} · ${basis}${extra}` })];
  }

  // 给排查用的一行：扫了多大的 DOM、捕获到几个接口响应、接口钩子是否生效
  function diagLine() {
    const hookOk = state.hook.fetch || state.hook.xhr;
    return h('div', { class: 'diag', text: `已检查 页面 DOM ${fmtSize(state.domBytes)} · 接口响应 ×${state.netSeen} · 接口捕获${hookOk ? '已生效' : '未生效'}` });
  }

  const copyTimers = new WeakMap();

  function setCopyState(btn, name) {
    const [label, path] = name === 'done' ? ['已复制', ICONS.check] : name === 'fail' ? ['复制失败', ICONS.close] : ['复制', ICONS.copy];
    btn.setAttribute('data-state', name);
    btn.querySelector('span').textContent = label;
    btn.replaceChild(icon(path), btn.querySelector('svg'));
    clearTimeout(copyTimers.get(btn));
    if (name !== 'idle') copyTimers.set(btn, setTimeout(() => setCopyState(btn, 'idle'), 1800));
  }

  async function copyRow(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    const result = await copyText(btn.getAttribute('data-value'));
    btn.disabled = false;
    setCopyState(btn, result ? 'done' : 'fail');
  }

  /* ================= 6. 启动 ================= */

  function prescan() {
    const result = scanDom();
    updateDot();
    if (open) render(result);
  }

  let lastPath = null;
  // 客户端路由没有可靠事件，轮询路径最省事
  function syncPath() {
    const p = location.pathname;
    if (p === lastPath) return;
    const first = lastPath === null;
    lastPath = p;
    if (first) return;
    // 换页了：上一页 DOM / 接口里捞到的都作废；进到目标页后数据会晚一点才到，补扫一次
    for (const m of [state.domIds, state.domUrls, state.domEmails, state.netIds, state.netUrls, state.netEmails]) m.clear();
    openLinks.clear();
    if (!onTargetPage()) setOpen(false);
    if (wrap) { wrap.hidden = !onTargetPage(); updateDot(); }
    if (onTargetPage()) setTimeout(prescan, 1500);
  }

  hookNetwork();                              // 必须赶在页面任何脚本之前
  setInterval(syncPath, 700);
  syncPath();
  DOC.addEventListener('load', prescan);      // load 之后再扫一遍：晚于 DOMContentLoaded 到位的数据
  if (DOC.readyState === 'loading') {
    DOC.addEventListener('DOMContentLoaded', () => { prescan(); mount(); }, { once: true });
  } else {
    prescan();
    mount();
  }
})();
