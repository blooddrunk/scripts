// google-one-ai-student.user.js 自动验证
// 起一个本地 HTTP 服务复刻 Google One 的关键环境——Wiz 数据脚本与全局数据、Trusted Types + nonce CSP、
// fetch / XHR 下发数据——注入 userscript + GM shim 后逐场景断言；另可对一份真实保存的 ai-student 响应做端到端提取。
// 用法: node demo/verify.mjs [--response <保存的 ai-student 响应 html>] [--shots <截图目录>]
//       不带 --response 时，若存在 references/ai-student-response.html 则自动用它，否则跳过 S8
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const userjs = readFileSync(path.join(root, 'google-one-ai-student.user.js'), 'utf8');

// demo 页与 fixtures 里用的合成假数据（不是任何真实账号的 ID / 邮箱）
const PROGRAM = '67aaaaaabbbbccccddddeeee';
const ID_PAGE = '70a1b2c3d4e5f6a7b8c9d0e1';    // demo 页内嵌数据脚本，6 处
const ID_FETCH = '70a1b2c3d4e5f6a7b8c9d0f2';   // fixtures/offer.json
const ID_XHR = '70a1b2c3d4e5f6a7b8c9d0f3';     // fixtures/batchexecute.txt
const ID_LATE = '70a1b2c3d4e5f6a7b8c9d0f4';    // S3 里后补进 DOM 的数据脚本
const ID_ATTR = '70a1b2c3d4e5f6a7b8c9d0f5';    // S3 里后补进 DOM 的元素属性
const OFFER = 'g1.play.helium:student:monthly:eft-12mo';
const MAIL_PAGE = 'student@example.com';       // demo 页当前账号：全局数据字段 + 弹窗文案 + 可见 HTML
const MAIL_RPC = 'rpc.user@example.com';       // fixtures/offer.json 里接口带回的另一个邮箱
const MAIL_OTHERS = ['relative@example.net', 'friend@example.org'];   // ?extra=1 追加的数据脚本
// 完整链接：页面里存的是 \u003d / \u0026 转义，脚本还原成 = / & 后才是能直接打开的地址
const pageUrl = (id, sc) => `https://services.sheerid.com/verify/${PROGRAM}/?verificationId=${id}&redirectUrl=https%3A%2F%2Fone.google.com%2Fu%2F0%2Fai-student%3Fsc%3D${sc}`;
const URL_PAGE = [pageUrl(ID_PAGE, 'DemoHelium'), pageUrl(ID_PAGE, 'DemoSapphire'), pageUrl(ID_PAGE, 'DemoStudent2tb')];   // 3 个 offer，各出现 2 次
const URL_FETCH = pageUrl(ID_FETCH, 'DemoFetch');
const URL_XHR = pageUrl(ID_XHR, 'DemoXhr');
const URL_LATE = `https://services.sheerid.com/verify/${PROGRAM}/?verificationId=${ID_LATE}&redirectUrl=https%3A%2F%2Fone.google.com%2Fu%2F0%2Fai-student`;
const URL_ATTR = `https://services.sheerid.com/verify/${PROGRAM}/?redirectUrl=https%3A%2F%2Fone.google.com%2Fu%2F0%2Fai-student&verificationId=${ID_ATTR}`;   // 属性里那条：参数顺序不同、裸 &
const NONCE = 'demo-nonce-0001';
const BIG_BYTES = 5 * 1024 * 1024;

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const explicit = argOf('--response');
if (explicit && !existsSync(explicit)) { console.error(`找不到 --response 指定的文件: ${explicit}`); process.exit(2); }
const responsePath = explicit || path.join(root, 'references', 'ai-student-response.html');
const realHtml = existsSync(responsePath) ? readFileSync(responsePath, 'utf8') : null;
const shotsDir = argOf('--shots');
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

// 模拟 Tampermonkey：unsafeWindow 即页面主世界；GM_setClipboard 记到 __gmClipboard 供断言
const gmShim = `
  window.unsafeWindow = window;
  window.__gmClipboard = [];
  window.GM_setClipboard = (text) => { window.__gmClipboard.push(String(text)); };
`;

const HOME_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Google One (demo)</title>
<link rel="stylesheet" href="/ai-student.css"></head>
<body><header class="topbar"><span class="logo">Google One</span></header><main><h1>Home</h1><p>Not the AI Student page.</p></main></body></html>`;

// ?extra=1：往页面再塞一个数据脚本，带两个别的邮箱（不在全局数据里，也不在「signed in as」文案里）
const EXTRA_SCRIPT = '<script class="ds:1" nonce="demo-nonce-0001">AF_initDataCallback({key: "ds:1", data: [["relative@example.net"], ["friend@example.org"]]});</script>\n';

// 照抄 one.google.com 应用页的真实响应头：Trusted Types 强制 + nonce CSP
const CSP_APP = `require-trusted-types-for 'script';script-src 'nonce-${NONCE}' 'unsafe-inline';object-src 'none';base-uri 'self'`;

function startServer() {
  const base = readFileSync(path.join(here, 'ai-student.html'), 'utf8');
  // 页面变体，用来覆盖"没有链接 / 没有邮箱 / 有多个邮箱"等分支；每个变体都必须真的改到页面，否则是 demo 页改坏了
  const variants = {
    empty: (html) => html.replace(/[ \t]*<script class="ds:0"[^>]*>AF_initDataCallback\([\s\S]*?<\/script>\r?\n?/, ''),
    nomail: (html) => html.replaceAll(MAIL_PAGE, ''),
    nogd: (html) => html.replace(`"oPEP7c":"${MAIL_PAGE}"`, '"oPEP7c":""'),
    extra: (html) => html.replace('</body>', `${EXTRA_SCRIPT}</body>`),
  };
  const render = (query) => {
    let html = base;
    for (const key of ['empty', 'nomail', 'nogd', 'extra']) {
      if (!query.has(key)) continue;
      const next = variants[key](html);
      if (next === html) throw new Error(`demo 页变体 ${key} 没有生效`);
      html = next;
    }
    return html;
  };
  if (/sheerid\.com\/verify/i.test(render(new URLSearchParams('empty=1')))) throw new Error('demo 页里没找到 <script class="ds:0"> 数据脚本，或没去干净');
  const css = readFileSync(path.join(here, 'ai-student.css'), 'utf8');
  const offer = readFileSync(path.join(here, 'fixtures', 'offer.json'), 'utf8');
  const batch = readFileSync(path.join(here, 'fixtures', 'batchexecute.txt'), 'utf8');
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (body, type = 'text/html; charset=utf-8', headers = {}) => {
      res.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(body), ...headers });
      res.end(body);
    };
    if (url.pathname === '/u/0/ai-student') return send(render(url.searchParams), undefined, { 'content-security-policy': CSP_APP });
    if (url.pathname === '/strict/u/0/ai-student') return send(render(url.searchParams), undefined, { 'content-security-policy': `${CSP_APP};style-src 'self'` });
    if (url.pathname === '/home') return send(HOME_HTML, undefined, { 'content-security-policy': CSP_APP });
    if (url.pathname === '/real/u/0/ai-student' && realHtml) return send(realHtml);
    if (url.pathname === '/ai-student.css') return send(css, 'text/css; charset=utf-8');
    if (url.pathname === '/api/offer') return send(offer, 'application/json; charset=utf-8');
    if (url.pathname === '/api/batchexecute') return send(batch, 'application/json; charset=utf-8');
    if (url.pathname === '/api/big') return send('x'.repeat(BIG_BYTES), 'text/plain; charset=utf-8');
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? '  ✅' : '  ❌'} ${name}${detail ? '  — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 读 shadow root 里的状态（Playwright 的选择器能穿透 open shadow root，waitForFunction 里的函数得自己进去）。
// 页面是 nonce-CSP + Trusted Types：给 waitForFunction 传字符串会走页内 eval 被拦，一律传函数
const shadow = (page, expr) => page.evaluate(`(() => { const r = document.getElementById('g1-ai-student-vid').shadowRoot; ${expr} })()`);
// 复制按钮分三类，别混着数：各项自己的（VALUE_COPY）、展开的完整链接的（LINK_COPY）；收起时链接按钮也在 DOM 里但不可见
const VALUE_COPY = '.card .item > .id-row .copy';
const LINK_COPY = '.card .links .copy';
const waitCopyState = (page, selector, index = 0) => page.waitForFunction(({ selector, index }) => {
  const b = document.getElementById('g1-ai-student-vid').shadowRoot.querySelectorAll(selector)[index];
  return !!b && b.getAttribute('data-state') !== 'idle';
}, { selector, index }, { timeout: 3000 });
const waitDot = async (page) => page.waitForSelector('#dot:not([hidden])', { state: 'attached', timeout: 3000 }).then(() => true, () => false);
const clipText = (page) => page.evaluate(() => navigator.clipboard.readText());

// 卡片里的每个条目：{ label, value, meta }。label 为 verificationId 的是 ID，其余是邮箱
const items = (page) => page.evaluate(() => [...document.getElementById('g1-ai-student-vid').shadowRoot.querySelectorAll('.card .item')]
  .map((el) => ({ label: el.querySelector('.label').textContent, value: el.querySelector('code').textContent, meta: (el.querySelector('.meta') || {}).textContent || '' })));
const rowsOf = async (page, label) => (await items(page)).filter((i) => i.label === label);
const idValues = async (page) => (await rowsOf(page, 'verificationId')).map((i) => i.value).join();
const idMetas = async (page) => (await rowsOf(page, 'verificationId')).map((i) => i.meta).join(' | ');
const mailRows = async (page) => (await items(page)).filter((i) => i.label !== 'verificationId');
// 某个 verificationId 名下的完整链接：点它的「查看完整链接」展开后再读
const openLinks = async (page, id) => {
  await page.click(`.card .link-btn[data-value="${id}"]`);
  return page.evaluate((key) => [...document.getElementById('g1-ai-student-vid').shadowRoot.querySelectorAll(`#${key} code`)].map((c) => c.textContent), `g1-ai-student-vid-links-${id}`);
};
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);

function checkClean({ pageErrors, consoleErrors }, allow = /^$/) {
  check('页面无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '));
  const noise = consoleErrors.filter((t) => !allow.test(t));
  check('无 CSP / Trusted Types 违规等控制台报错', noise.length === 0, noise.join(' | '));
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch();

  async function scenario(name, opts, fn) {
    console.log(`\n========== ${name} ==========`);
    const ctx = await browser.newContext({
      viewport: { width: 1100, height: 720 }, colorScheme: 'light',
      permissions: ['clipboard-read', 'clipboard-write'],
      ...opts.context,
    });
    // 只放行本地 demo 服务：真实响应里的 Google 脚本会去拉 gstatic 等外域资源，一律拦掉
    await ctx.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
    const pageErrors = [];
    const consoleErrors = [];
    if (opts.inject !== false) await ctx.addInitScript(gmShim + (opts.init || '') + '\n' + userjs);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    try {
      await fn(page, { shot: (n) => (shotsDir ? page.screenshot({ path: path.join(shotsDir, n + '.png') }) : null) });
    } catch (e) {
      check('场景执行未抛异常', false, String((e && e.message) || e));
    }
    await ctx.close();
    return { pageErrors, consoleErrors };
  }

  // 打开页面 → 点按钮 → 等卡片出现
  const openCard = async (page, query = '') => {
    await page.goto(base + '/u/0/ai-student' + query);
    await page.waitForSelector('#launcher', { state: 'visible' });
    await page.click('#launcher');
    await page.waitForSelector('.card', { state: 'visible' });
  };

  /* ---- S0 对照组：不注入脚本 ---- */
  await scenario('S0 对照组：不注入脚本', { inject: false }, async (page) => {
    await page.goto(base + '/u/0/ai-student');
    check('页面自身正常：数据脚本登记了 6 处链接', await page.evaluate(() => window.__demo.urls) === 6);
    check('没有悬浮按钮', (await page.locator('#g1-ai-student-vid').count()) === 0);
  });

  /* ---- S1 整页加载：链接与邮箱都在内嵌数据里（真实页面的形态） ---- */
  const s1 = await scenario('S1 整页加载：链接与邮箱都在内嵌数据里', {}, async (page, { shot }) => {
    await page.goto(base + '/u/0/ai-student');
    await page.waitForSelector('#launcher', { state: 'visible' });
    check('可见 DOM 里没有验证链接，只有数据脚本里有（从按钮上无从读取）', await page.evaluate(() => {
      const clone = document.documentElement.cloneNode(true);
      clone.querySelectorAll('script[class="ds:0"]').forEach((s) => s.remove());
      return !/sheerid\.com\/verify/i.test(clone.innerHTML);
    }));
    check('DOMContentLoaded 预扫描已发现 ID：按钮右上角亮起绿点', await page.locator('#dot').isVisible());
    await shot('light-pill');

    await page.click('#launcher');
    check('卡片标题为「提取结果」', (await page.locator('.card .title').textContent()) === '提取结果');
    check('列出 verificationId 与当前登录邮箱两项，各带来源说明', same(await items(page), [
      { label: 'verificationId', value: ID_PAGE, meta: '页面内嵌数据 · 6 处匹配' },
      { label: '当前登录邮箱', value: MAIL_PAGE, meta: '页面内嵌数据 · 页面中唯一的邮箱' },
    ]), JSON.stringify(await items(page)));
    check('桌面宽度下 24 位 ID 单行显示', await page.evaluate(() => document.getElementById('g1-ai-student-vid').shadowRoot.querySelector('.card code').getBoundingClientRect().height < 40));
    await sleep(260);   // 等入场动画走完再截图
    await shot('light-found');

    await page.locator(VALUE_COPY).nth(0).click();
    await waitCopyState(page, VALUE_COPY, 0);
    check('复制 verificationId：按钮反馈「已复制」', (await page.locator(VALUE_COPY).nth(0).locator('span').textContent()) === '已复制');
    check('剪贴板内容就是该 ID', (await clipText(page)) === ID_PAGE);
    await page.locator(VALUE_COPY).nth(1).click();
    await waitCopyState(page, VALUE_COPY, 1);
    check('复制邮箱：按钮反馈「已复制」', (await page.locator(VALUE_COPY).nth(1).locator('span').textContent()) === '已复制');
    check('剪贴板内容就是该邮箱', (await clipText(page)) === MAIL_PAGE);

    // 完整链接：同一 ID 对应 3 个 offer 的 3 条链接，默认收起
    const toggle = `.card .link-btn[data-value="${ID_PAGE}"]`;
    check('完整链接默认收起，入口显示条数', (await page.locator('.card .link-btn').textContent()) === '查看完整链接 · 3' && !(await page.locator('.card .links').isVisible()));
    check('点「查看完整链接」列出 3 条已还原转义的完整链接', same(await openLinks(page, ID_PAGE), URL_PAGE));
    check('入口变为「收起」，aria-expanded 跟着变', (await page.locator(toggle).textContent()) === '收起完整链接 · 3' && (await page.locator(toggle).getAttribute('aria-expanded')) === 'true');
    await page.locator(LINK_COPY).nth(0).click();
    await waitCopyState(page, LINK_COPY, 0);
    check('完整链接可以整条复制', (await clipText(page)) === URL_PAGE[0]);
    await sleep(260);
    await shot('light-links');
    await page.click(toggle);
    check('再点入口收起', !(await page.locator('.card .links').isVisible()) && (await page.locator(toggle).textContent()) === '查看完整链接 · 3');

    await page.click('#launcher');
    check('再点按钮收起卡片', !(await page.locator('.card').isVisible()));
    await page.click('#launcher');
    await page.keyboard.press('Escape');
    check('Esc 收起卡片并把焦点还给按钮',
      !(await page.locator('.card').isVisible()) && (await shadow(page, 'return r.activeElement && r.activeElement.id;')) === 'launcher');
  });
  checkClean(s1);

  /* ---- S2 接口下发：链接只在页面的 fetch / XHR 响应里，邮箱则页面和接口各有一个 ---- */
  const s2 = await scenario('S2 接口下发：链接与邮箱出现在 fetch / XHR 响应里', {}, async (page) => {
    await page.goto(base + '/u/0/ai-student?empty=1');
    await page.waitForSelector('#launcher', { state: 'visible' });
    check('页面本身没有链接', await page.evaluate(() => window.__demo.urls) === 0);
    check('绿点不亮', !(await page.locator('#dot').isVisible()));

    const offer = await page.evaluate(() => fetch('/api/offer').then((r) => r.json()));
    check('fetch 钩子不影响页面：响应照常解析', offer.offer === OFFER && offer.account === MAIL_RPC);
    check('fetch 响应里的 ID 被旁听捕获，绿点亮起', await waitDot(page));

    const batch = await page.evaluate(() => new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/batchexecute');
      x.onload = () => resolve(x.responseText);
      x.onerror = () => reject(new Error('xhr error'));
      x.send('f.req=demo');
    }));
    check('XHR 钩子不影响页面：响应原样到达', batch.startsWith(")]}'\n[[\"wrb.fr\""), JSON.stringify(batch.slice(0, 24)));

    await page.click('#launcher');
    check('两个接口里的 ID 都列出（含 batchexecute 的双重转义）', (await idValues(page)) === `${ID_FETCH},${ID_XHR}`);
    check('ID 的来源标为接口响应', (await idMetas(page)) === '接口响应 · 1 处匹配 | 接口响应 · 1 处匹配');
    // 页面里有两个邮箱：页面内嵌的当前账号 + 接口带回的另一个。靠 Wiz 全局数据字段认出当前账号，另一个只提示数量
    check('邮箱按 Wiz 全局数据字段认出当前账号，另一个只提示数量', same(await mailRows(page), [
      { label: '当前登录邮箱', value: MAIL_PAGE, meta: '页面内嵌数据 · Wiz 全局数据字段 oPEP7c · 另有 1 个邮箱未列出' },
    ]), JSON.stringify(await mailRows(page)));
    check('接口下发的链接也能展开查看（含 batchexecute 的双重转义）', same(await openLinks(page, ID_FETCH), [URL_FETCH]) && same(await openLinks(page, ID_XHR), [URL_XHR]));

    // 不干扰页面：超大响应、二进制 responseType、原生类型都原样交付
    const big = await page.evaluate(() => fetch('/api/big').then((r) => r.text()));
    check('5 MB 文本响应完整到达页面（超限的旁听自己放手）', big.length === BIG_BYTES);
    const json = await page.evaluate(() => new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open('GET', '/api/offer');
      x.responseType = 'json';
      x.onload = () => resolve(x.response);
      x.send();
    }));
    check('responseType=json 的 XHR 照常工作', json.offer === OFFER);
    check('fetch 仍返回原生 Response', await page.evaluate(async () => (await fetch('/api/offer')) instanceof Response));
  });
  checkClean(s2);

  /* ---- S3 没找到 verificationId：给出说明，邮箱照样可复制；数据晚到后重试 ---- */
  const s3 = await scenario('S3 没找到 verificationId：说明 + 邮箱照样可复制；数据晚到后重试', {}, async (page, { shot }) => {
    await openCard(page, '?empty=1');
    check('卡片标题为「未找到 verificationId」', (await page.locator('.card .title').textContent()) === '未找到 verificationId');
    check('给出原因说明与提示',
      (await page.locator('.card .body').textContent()).includes('没有 SheerID 验证链接')
      && (await page.locator('.card .hints li').count()) === 2);
    check('没找到 ID 时当前登录邮箱仍列出', same(await mailRows(page), [
      { label: '当前登录邮箱', value: MAIL_PAGE, meta: '页面内嵌数据 · 页面中唯一的邮箱' },
    ]), JSON.stringify(await mailRows(page)));
    const diag = await page.locator('.card .diag').textContent();
    check('诊断行：已扫描 DOM、接口钩子已生效', /页面 DOM [\d.]+ [KMG]?B/.test(diag) && diag.includes('接口捕获已生效'), diag);
    await sleep(260);
    await shot('light-notfound');

    // 数据晚到：补一个数据脚本（单层转义）和一个带链接的普通属性（参数顺序不同、裸 &，outerHTML 里成 &amp;）
    await page.evaluate(({ program, id, id2, nonce }) => {
      const policy = trustedTypes.createPolicy('demo-late', { createScript: (s) => s });
      const s = document.createElement('script');
      s.setAttribute('nonce', nonce);
      s.textContent = policy.createScript('AF_initDataCallback({key: "ds:late", data:["https://services.sheerid.com/verify/' + program + '/?verificationId\\u003d' + id + '\\u0026redirectUrl\\u003dhttps%3A%2F%2Fone.google.com%2Fu%2F0%2Fai-student"]});');
      document.head.appendChild(s);
      const div = document.createElement('div');
      div.setAttribute('data-verify', 'https://services.sheerid.com/verify/' + program + '/?redirectUrl=https%3A%2F%2Fone.google.com%2Fu%2F0%2Fai-student&verificationId=' + id2);
      document.body.appendChild(div);
    }, { program: PROGRAM, id: ID_LATE, id2: ID_ATTR, nonce: NONCE });
    await page.click('.card .tonal');   // 重试
    check('点「重试」后列出两个新 ID（属性里的 &amp; 与不同参数顺序也能取）', (await idValues(page)) === `${ID_LATE},${ID_ATTR}`);
    check('绿点亮起', await page.locator('#dot').isVisible());

    await page.locator(VALUE_COPY).nth(1).click();   // 第二个 ID 的复制按钮（第三个是邮箱的）
    await waitCopyState(page, VALUE_COPY, 1);
    check('每个 ID 的复制按钮复制各自的值', (await clipText(page)) === ID_ATTR);
    check('两条新链接各自挂在对应 ID 下，属性里那条保持原样的参数顺序', same(await openLinks(page, ID_LATE), [URL_LATE]) && same(await openLinks(page, ID_ATTR), [URL_ATTR]));
  });
  checkClean(s3);

  /* ---- S4 站内客户端路由：从 /home 跳进 /ai-student，邮箱只来自接口 ---- */
  const s4 = await scenario('S4 站内客户端路由：从 /home 跳进 /ai-student', {}, async (page) => {
    await page.goto(base + '/home');
    await sleep(900);   // 等一次路径轮询 + 挂载
    check('非目标页面不显示按钮', (await page.locator('#g1-ai-student-vid').count()) === 1 && !(await page.locator('#launcher').isVisible()));
    await page.evaluate(() => history.pushState({}, '', '/u/0/ai-student'));
    await page.waitForSelector('#launcher', { state: 'visible', timeout: 3000 });
    check('路由跳到 /ai-student 后按钮出现', true);
    await page.evaluate(() => fetch('/api/offer').then((r) => r.json()));
    await page.click('#launcher');
    check('跳转后接口下发的 ID 能取到', (await idValues(page)) === ID_FETCH);
    check('接口里唯一的邮箱就是当前登录邮箱', same(await mailRows(page), [
      { label: '当前登录邮箱', value: MAIL_RPC, meta: '接口响应 · 页面中唯一的邮箱' },
    ]), JSON.stringify(await mailRows(page)));
    await page.evaluate(() => history.pushState({}, '', '/home'));
    await page.waitForFunction(() => document.getElementById('g1-ai-student-vid').shadowRoot.querySelector('#wrap').hidden, null, { timeout: 3000 });
    check('离开目标页面后按钮隐藏', true);
  });
  checkClean(s4);

  /* ---- S5 严格 CSP：style-src 禁止内联样式时走 CSSOM 兜底 ---- */
  const s5 = await scenario('S5 严格 CSP：style-src 禁止内联样式', {}, async (page) => {
    await page.goto(base + '/strict/u/0/ai-student');
    await page.waitForSelector('#launcher', { state: 'visible' });
    const cs = await page.evaluate(() => {
      const host = document.getElementById('g1-ai-student-vid');
      const r = host.shadowRoot;
      const l = getComputedStyle(r.querySelector('#launcher'));
      return {
        host: getComputedStyle(host).position,
        radius: l.borderRadius, height: l.height,
        cardRadius: getComputedStyle(r.querySelector('.card')).borderRadius,
        adopted: r.adoptedStyleSheets.length,
      };
    });
    check('宿主定位生效', cs.host === 'fixed', cs.host);
    check('样式经 CSSOM 兜底生效（胶囊 44px 高、999px 圆角，卡片 16px 圆角）',
      cs.radius === '999px' && cs.height === '44px' && cs.cardRadius === '16px' && cs.adopted === 1, JSON.stringify(cs));
    await page.click('#launcher');
    check('功能不受影响', (await idValues(page)) === ID_PAGE);
  });
  checkClean(s5, /inline style/);   // 这条是预期内的：探测到内联样式被拦才走兜底

  /* ---- S6 复制降级 ---- */
  const s6 = await scenario('S6 复制降级：Clipboard API 被拒 → GM_setClipboard', { init: 'navigator.clipboard.writeText = () => Promise.reject(new Error("blocked for test"));' }, async (page) => {
    await openCard(page);
    await page.locator(VALUE_COPY).nth(0).click();
    await waitCopyState(page, VALUE_COPY, 0);
    check('按钮反馈「已复制」', (await page.locator(VALUE_COPY).nth(0).locator('span').textContent()) === '已复制');
    check('内容经 GM_setClipboard 写入', await page.evaluate((id) => window.__gmClipboard.includes(id), ID_PAGE));
  });
  checkClean(s6);

  /* ---- S7 深色 + 窄屏 ---- */
  const s7 = await scenario('S7 深色与窄屏布局', { context: { colorScheme: 'dark' } }, async (page, { shot }) => {
    await page.goto(base + '/u/0/ai-student');
    await page.waitForSelector('#launcher', { state: 'visible' });
    await page.click('#launcher');
    const dark = await page.evaluate(() => getComputedStyle(document.getElementById('g1-ai-student-vid').shadowRoot.querySelector('.card')).backgroundColor);
    check('深色下卡片用深色表面', dark === 'rgb(31, 31, 31)', dark);
    await sleep(260);
    await shot('dark-found');
    await page.setViewportSize({ width: 400, height: 760 });
    await sleep(150);
    const box = await page.evaluate(() => {
      const r = document.getElementById('g1-ai-student-vid').shadowRoot;
      const card = r.querySelector('.card');
      const c = card.getBoundingClientRect();
      const l = r.querySelector('#launcher').getBoundingClientRect();
      // 两项各自的复制按钮都要落在卡片内
      const copies = [...card.querySelectorAll('.item > .id-row .copy')].map((b) => { const q = b.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; });
      return { cl: c.left, cr: c.right, ct: c.top, cb: c.bottom, cw: card.scrollWidth, ci: card.clientWidth, ll: l.left, lr: l.right, copies };
    });
    const copiesInside = box.copies.every((b) => b.l >= box.cl && b.r <= box.cr && b.t >= box.ct && b.b <= box.cb);
    check('窄屏下卡片与按钮都不出界、不横向溢出，复制按钮整体落进卡片内',
      box.cl >= 0 && box.cr <= 400 && box.ll >= 0 && box.lr <= 400 && box.cw <= box.ci && copiesInside, JSON.stringify(box));
    await shot('mobile-found');
    await page.click(`.card .link-btn[data-value="${ID_PAGE}"]`);
    await sleep(100);
    const wide = await page.evaluate(() => {
      const card = document.getElementById('g1-ai-student-vid').shadowRoot.querySelector('.card');
      return { cw: card.scrollWidth, ci: card.clientWidth, links: card.querySelectorAll('.links code').length };
    });
    check('窄屏下展开的完整链接在卡片内自动折行，不横向溢出', wide.links === 3 && wide.cw <= wide.ci, JSON.stringify(wide));
    await shot('mobile-links');
  });
  checkClean(s7);

  /* ---- S8 真实响应：对一份实际保存的 ai-student 文档做端到端提取 ---- */
  if (realHtml) {
    const expectedIds = [...new Set([...realHtml.matchAll(/verificationId\\u003d([0-9a-f]{24})/g)].map((m) => m[1]))].sort();
    const occurrences = [...realHtml.matchAll(/verificationId\\u003d[0-9a-f]{24}/g)].length;
    const expectedMails = [...new Set((realHtml.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((m) => m.toLowerCase()))].sort();
    // 独立还原转义后数出的完整链接（按首次出现的顺序）
    const expectedUrls = [...new Set([...realHtml.matchAll(/https:\/\/services\.sheerid\.com\/verify\/[^"\s]+/g)].map((m) => m[0].replace(/\\u003d/gi, '=').replace(/\\u0026/gi, '&')))];
    await scenario(`S8 真实响应：${path.basename(responsePath)}（${(realHtml.length / 1048576).toFixed(2)} MB 字符）`, {}, async (page, { shot }) => {
      await page.goto(base + '/real/u/0/ai-student', { waitUntil: 'load' });
      await page.waitForSelector('#launcher', { state: 'visible' });
      await page.click('#launcher');
      const gotIds = (await rowsOf(page, 'verificationId')).map((i) => i.value).sort();
      check('与独立正则直接从响应文本里数出的 ID 一致', gotIds.join() === expectedIds.join(), `${gotIds.join(', ')}（期望 ${expectedIds.join(', ')}）`);
      const idm = (await rowsOf(page, 'verificationId')).map((i) => i.meta).join(' | ');
      check(`ID 匹配数一致（${occurrences} 处）`, idm === `页面内嵌数据 · ${occurrences} 处匹配`, idm);
      // 真实响应里是别人的邮箱：只比对，不在输出里回显
      const mails = (await mailRows(page)).map((i) => ({ label: i.label, value: i.value.toLowerCase() }));
      const want = expectedMails.length === 1
        ? [{ label: '当前登录邮箱', value: expectedMails[0] }]
        : expectedMails.map((m) => ({ label: '邮箱（未能确定当前账号）', value: m }));
      check('邮箱与独立正则直接从响应文本里找出的一致', same(mails, want), same(mails, want) ? '' : `数量 ${mails.length}（期望 ${want.length}），首项标签「${mails[0] && mails[0].label}」`);
      // 完整链接：逐个 ID 展开；链接里带账号相关的 sc 参数，同样只比对不回显
      let gotUrls = [];
      for (const id of gotIds) gotUrls = gotUrls.concat(await openLinks(page, id));
      check(`完整链接与独立还原转义后数出的一致（${expectedUrls.length} 条）`, same(gotUrls, expectedUrls), same(gotUrls, expectedUrls) ? '' : `数量 ${gotUrls.length}（期望 ${expectedUrls.length}）`);
      await sleep(260);
      await shot('real-response');
    });
  } else {
    console.log('\n（未提供真实响应，跳过 S8：node demo/verify.mjs --response <保存的 ai-student 响应>）');
  }

  /* ---- S9 页面里没有邮箱 ---- */
  const s9 = await scenario('S9 页面里没有邮箱', {}, async (page) => {
    await openCard(page, '?nomail=1');
    check('只列出 verificationId', (await items(page)).length === 1 && (await idValues(page)) === ID_PAGE);
    check('提示未找到登录邮箱', (await page.locator('.card .missing').textContent()) === '未在页面里找到登录邮箱');
  });
  checkClean(s9);

  /* ---- S10 有多个邮箱但认不出当前账号：不硬猜，全部列出 ---- */
  const s10 = await scenario('S10 有多个邮箱但认不出当前账号', {}, async (page) => {
    await openCard(page, '?empty=1&nomail=1&extra=1');
    check('候选邮箱全部列出并标注「未能确定当前账号」', same(await mailRows(page),
      MAIL_OTHERS.map((v) => ({ label: '邮箱（未能确定当前账号）', value: v, meta: '页面内嵌数据' }))), JSON.stringify(await mailRows(page)));
    await page.locator(VALUE_COPY).nth(0).click();
    await waitCopyState(page, VALUE_COPY, 0);
    check('候选邮箱照样可以复制', (await clipText(page)) === MAIL_OTHERS[0]);
  });
  checkClean(s10);

  /* ---- S11 有多个邮箱，全局数据字段被清空：退而看弹窗文案「signed in as」 ---- */
  const s11 = await scenario('S11 多邮箱且全局数据字段为空：靠弹窗文案认出当前账号', {}, async (page) => {
    await openCard(page, '?nogd=1&extra=1');
    check('当前登录邮箱认对，其余只提示数量', same(await mailRows(page), [
      { label: '当前登录邮箱', value: MAIL_PAGE, meta: '页面内嵌数据 · 弹窗文案「signed in as」 · 另有 2 个邮箱未列出' },
    ]), JSON.stringify(await mailRows(page)));
  });
  checkClean(s11);

  /* ---- S12 页面里有多个邮箱：靠 Wiz 全局数据字段认出当前账号（纯 DOM 路径） ---- */
  const s12 = await scenario('S12 页面里有多个邮箱：靠 Wiz 全局数据字段认出当前账号', {}, async (page) => {
    await openCard(page, '?extra=1');
    check('当前登录邮箱认对，其余只提示数量', same(await mailRows(page), [
      { label: '当前登录邮箱', value: MAIL_PAGE, meta: '页面内嵌数据 · Wiz 全局数据字段 oPEP7c · 另有 2 个邮箱未列出' },
    ]), JSON.stringify(await mailRows(page)));
  });
  checkClean(s12);

  await browser.close();
  server.close();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n========== 汇总：${results.length - failed.length}/${results.length} 通过 ==========`);
  if (failed.length) {
    console.log('未通过：');
    failed.forEach((r) => console.log('  ❌ ' + r.name));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
