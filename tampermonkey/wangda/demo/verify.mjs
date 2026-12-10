// wangda-helper.user.js 自动验证
// 同一复刻页面（demo/site.html）跑两组：CONTROL（不注入，确认限制/缺陷存在）/ TREATMENT（注入 userscript + GM 垫片）
// 用法: node demo/verify.mjs [场景关键字过滤]
import { chromium } from 'playwright';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const userjs = readFileSync(path.join(root, 'wangda-helper.user.js'), 'utf8');
// 期望的版本号取自脚本头的 @version：升版本时不用再改断言
const VERSION = (userjs.match(/^\/\/ @version\s+(\S+)/m) || [])[1];
const site = readFileSync(path.join(root, 'demo', 'site.html'), 'utf8');
const ORIGIN = 'https://wangda.chinamobile.com';
const ID = {
  subjCourse: '11111111-1111-4111-8111-111111111111',
  subjTopic: '22222222-2222-4222-8222-222222222222',
  sub1: '33333333-3333-4333-8333-333333333333',
  sub2: '44444444-4444-4444-8444-444444444444',
  cA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  cB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  cC: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  cD: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  cE: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  cF: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  cG: 'abababab-abab-4bab-8bab-abababababab',
  cH: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
  cL: 'efefefef-efef-4fef-8fef-efefefefefef',
};
const SID = '66666666-6666-4666-8666-666666666666';
const SEED = { [ID.cA]: [true, true], [ID.cE]: [true] };

// 非 wangda 主机的最小页面：验证旧 exam-present.js 的一刀切行为是否保留
const LEGACY = `<!doctype html><meta charset="utf-8"><body>legacy
<script>
window.__p = { key: 0, blur: 0, copy: 0 };
window.addEventListener('keydown', () => window.__p.key++);
window.addEventListener('blur', () => window.__p.blur++);
document.addEventListener('copy', () => window.__p.copy++);
var api = { isSuspend: false };
window.setInterval(function () { if (!api.isSuspend) { window.__p.loop = (window.__p.loop || 0) + 1; } }, 200);
</script></body>`;

// 模拟 Tampermonkey 的 GM_*（addInitScript 运行在页面主世界，unsafeWindow 即 window）
const gmShim = `
window.unsafeWindow = window;
window.__gm = { menu: [], notifications: [], clipboard: '' };
window.GM_getValue = (k, d) => { try { const v = localStorage.getItem('gm:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
window.GM_setValue = (k, v) => { localStorage.setItem('gm:' + k, JSON.stringify(v)); };
window.GM_deleteValue = (k) => { localStorage.removeItem('gm:' + k); };
window.GM_registerMenuCommand = (label, fn) => { const id = 'cmd:' + window.__gm.menu.length + ':' + label; window.__gm.menu.push({ id, label, fn }); return id; };
window.GM_unregisterMenuCommand = (id) => { window.__gm.menu = window.__gm.menu.filter((m) => m.id !== id); };
window.GM_notification = (o) => { window.__gm.notifications.push(o); console.log('[GM_NOTIFY] ' + JSON.stringify(o)); };
// GM_setClipboard 可被置为静默失败（__gm.gmBroken）；navigator.clipboard.writeText 默认模拟「没有权限 / 文档无焦点」，
// 置 __gm.allowClipboard 后可用并记录到 __gm.clipboard——两条路径都走不到时，脚本应落到 execCommand('copy')
window.GM_setClipboard = (t) => { if (!window.__gm.gmBroken) window.__gm.clipboard = String(t); };
try { navigator.clipboard.writeText = (t) => (window.__gm.allowClipboard ? ((window.__gm.clipboard = String(t)), Promise.resolve()) : Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'))); } catch (e) {}
window.GM_info = { scriptHandler: 'GM垫片', version: '0' };
`;

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✅' : '❌'} ${name}${detail ? '  — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newCtx(browser, { inject, seed, settings = {}, docked = false, futureLoop = false, script = '' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } });
  await ctx.route('https://wangda.chinamobile.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: site }));
  await ctx.route('https://legacy.hq.cmcc/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: LEGACY }));
  let init = '';
  if (seed) init += `if (!localStorage.getItem('__site.seeded')) { localStorage.setItem('__site.seeded', '1'); localStorage.setItem('__site.progress', JSON.stringify(${JSON.stringify(seed)})); }\n`;
  init += Object.entries(settings).map(([k, v]) => `localStorage.setItem('gm:${k}', ${JSON.stringify(JSON.stringify(v))});\n`).join('');
  if (futureLoop) init += 'window.__futureLoop = true;\n';
  if (inject) init += gmShim + (script || userjs);
  // "停靠 DevTools"模拟：在 userscript 之后尝试把 outerWidth 改写成比 innerWidth 宽 380px
  if (docked) init += `\ntry { Object.defineProperty(window, 'outerWidth', { get: () => 1280, configurable: true }); window.__docked = true; } catch (e) { window.__docked = false; }\n`;
  if (init) await ctx.addInitScript(init);
  return ctx;
}

async function open(ctx, bag, url) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => bag.errors.push(String((e && e.message) || e)));
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[GM_NOTIFY]')) bag.notify.push(JSON.parse(t.slice(11)));
    if (t.includes('[网大助手]')) bag.logs.push(t.replace('[网大助手]', '').trim());
  });
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) bag.navs.push(f.url()); });
  page.on('load', () => bag.loads.push(page.url()));
  await page.goto(ORIGIN + '/' + url);
  return page;
}
const bag = () => ({ errors: [], notify: [], logs: [], navs: [], loads: [] });
const panelText = (page) => page.evaluate(() => { const h = document.querySelector('#wdh-ui'); const p = h && h.shadowRoot.querySelector('#panel'); return p ? p.textContent : ''; });
const clickAct = (page, act) => page.evaluate((a) => { const h = document.querySelector('#wdh-ui'); const b = h && h.shadowRoot.querySelector(`[data-act="${a}"]`); if (!b) throw new Error('panel action not found: ' + a); b.click(); }, act);
const clickMenu = (page, needle) => page.evaluate((n) => { const m = window.__gm.menu.find((x) => x.label.includes(n)); if (!m) throw new Error('menu not found: ' + n + ' in ' + window.__gm.menu.map((x) => x.label).join(' | ')); m.fn(); }, needle);
const progress = (page, rid) => page.evaluate((r) => (JSON.parse(localStorage.getItem('__site.progress') || '{}')[r] || []), rid);
const queueStored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('gm:studyQueue') || 'null'));
const waitPanel = (page, text, timeout = 15000) => page.waitForFunction((t) => { const h = document.querySelector('#wdh-ui'); const p = h && h.shadowRoot.querySelector('#panel'); return !!p && p.textContent.includes(t); }, text, { timeout, polling: 150 });

// 等队列"已创建 → 已清理且回到指定目录页"（队列只在汇报或放弃时被删除）
async function waitQueueDone(page, rootHash, timeout) {
  await page.waitForFunction(() => localStorage.getItem('gm:studyQueue') !== null, null, { timeout: 5000 });
  await page.waitForFunction((h) => location.hash === h && localStorage.getItem('gm:studyQueue') === null, rootHash, { timeout, polling: 300 });
}

// 播放器界面上的倍速显示：按钮标签 + 各菜单项（速率 / 是否勾选 / aria-checked / 读屏文字）。
// 页面内的快照函数以字符串形式保存，"点击后立刻抓取"的场景要把它随 evaluate 带进页面
const snapSrc = `(function (s) {
  const btn = document.querySelector(s + ' .vjs-playback-rate');
  if (!btn) return null;
  return {
    label: btn.querySelector('.vjs-playback-rate-value').textContent,
    items: [...btn.querySelectorAll('.vjs-menu-item')].map((li) => parseFloat(li.textContent) + (li.classList.contains('vjs-selected') ? '✓' : '') + '/' + li.getAttribute('aria-checked') + '/' + li.querySelector('.vjs-control-text').textContent),
  };
})`;
const rateUi = (page, sel = '.video-js') => page.evaluate(([src, s]) => (0, window.eval)('(' + src + ')')(s), [snapSrc, sel]);
// 期望的显示：标签 + 勾选的那一项（站点菜单里没有的速率一项都不勾）
const UI = (label, ticked) => ({ label, items: ['1.5', '1.2', '1'].map((r) => `${r}${r === ticked ? '✓/true/, selected' : '/false/'}`) });
const sameUi = (a, b) => !!a && a.label === b.label && a.items.join('|') === b.items.join('|');
// 在站点菜单里点一项，抓当时的"实际倍速 + 界面显示"。引擎每 2 秒把倍速改回设置值，这一拍落在抓取之前就重点一次
// （i：菜单项序号 1=1.5x 2=1.2x 3=1.0x；want：点了之后应有的瞬时倍速）
async function pickAndSample(page, i, want) {
  for (let n = 0; n < 8; n++) {
    const s = await page.evaluate(([src, idx]) => new Promise((resolve) => {
      document.querySelectorAll('.video-js .vjs-playback-rate .vjs-menu-item')[idx - 1].click();
      setTimeout(() => { // 复刻页的 ratechange 由 setTimeout(0) 派发：这一拍之后 video.js 与站点都已处理完
        resolve({ rate: document.querySelector('video').playbackRate, ui: (0, window.eval)('(' + src + ')')('.video-js') });
      }, 0);
    }), [snapSrc, i]);
    if (s.rate === want) return s;
  }
  throw new Error(`站点菜单点击后的瞬时状态抓不到（期望倍速 ${want}）`);
}
// 在站点菜单里先选 1.2x，趁引擎还没改回马上再选 1.5x（= 脚本的设置），抓第二次点击后的显示：
// 这次的 ratechange 同样被脚本隐身，显示应当立刻跟上，而不是等引擎的下一个周期
async function pickTwice(page) {
  for (let n = 0; n < 8; n++) {
    const s = await page.evaluate((src) => new Promise((resolve) => {
      const snap = (0, window.eval)('(' + src + ')');
      const items = document.querySelectorAll('.video-js .vjs-playback-rate .vjs-menu-item');
      const tick = () => new Promise((r) => setTimeout(r, 0));
      (async () => {
        items[1].click(); await tick();
        const a = { rate: document.querySelector('video').playbackRate, ui: snap('.video-js') };
        items[0].click(); await tick();
        resolve({ a, b: { rate: document.querySelector('video').playbackRate, ui: snap('.video-js') } });
      })();
    }), snapSrc);
    if (s.a.rate === 1.2) return s;
  }
  throw new Error('站点菜单连选两次的瞬时状态抓不到');
}

/* ================= S1 课程详情页：自动连播 / 出错刷新重试 / 文档课件 / 完成 ================= */
async function s1(browser, inject) {
  const b = bag();
  const ctx = await newCtx(browser, { inject, settings: { debug: true } });
  const url = `#/study/course/detail/subject-course/${ID.cB}/6/${SID}`;
  const page = await open(ctx, b, url);
  await sleep(500);
  if (!inject) {
    check('[对照] 课程页不会自动播放（plays=0）', (await page.evaluate(() => window.__site.plays)) === 0);
    check('[对照] 无助手面板', (await page.evaluate(() => !!document.querySelector('#wdh-ui'))) === false);
    await ctx.close();
    return;
  }
  const early = await page.evaluate(() => { const v = document.querySelector('video'); return { rate: v.playbackRate, muted: v.muted, paused: v.paused, title: document.title }; });
  check('进入课程页即静音自动播放', early.paused === false && early.muted === true, JSON.stringify(early));
  check('默认倍速 1.5x 生效', early.rate === 1.5);
  check('播放器按钮同步显示 1.5x（菜单勾选移到 1.5x）', sameUi(await rateUi(page), UI('1.5x', '1.5')), JSON.stringify(await rateUi(page)));
  check('面板出现', (await panelText(page)).includes('1/3'));
  check('标题加 ▶️ 标记', /^▶️\[1\/3\] /.test(early.title), early.title);
  check('调试日志无异常（pageerror=0）', b.errors.length === 0, b.errors.join(' | '));
  await page.waitForFunction((r) => { const p = JSON.parse(localStorage.getItem('__site.progress') || '{}'); return !!p[r] && p[r].every(Boolean); }, ID.cB, { timeout: 60000, polling: 250 });
  await waitPanel(page, '课程已全部完成', 15000);
  await sleep(2200); // 越过一个 tick：确认结束后引擎仍在（面板没有被收起）
  const done = await page.evaluate(() => ({ title: document.title, opens: window.__site.opens }));
  const courseLoads = b.loads.filter((u) => u.includes(ID.cB)).length;
  check('第 2 节首次加载报错 → 自动刷新重试（课程页共加载 2 次）', courseLoads === 2, String(courseLoads));
  check('三节全部完成', (await progress(page, ID.cB)).every(Boolean), JSON.stringify(await progress(page, ID.cB)));
  check('完成后标题去掉进度标记，面板保持"课程已全部完成"（引擎继续按设置播放）', /^▶️\s\S/.test(done.title) && !/^▶️\s*\[/.test(done.title) && (await panelText(page)).includes('课程已全部完成'), done.title + ' | ' + await panelText(page));
  check('日志记录了"播放出错，刷新重试"', b.logs.some((l) => l.includes('播放出错')), b.logs.filter((l) => l.includes('播放出错')).join(' | '));
  check('弹出课程完成通知', b.notify.some((n) => (n.text || '').includes('课程已完成')), JSON.stringify(b.notify));
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S2 倍速保护 + "继续学习"弹窗 ================= */
async function s2(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, settings: { debug: true } });
  const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 10000 });
  await clickMenu(page, '倍速 2x');
  await page.waitForFunction(() => document.querySelector('video').playbackRate === 2, null, { timeout: 6000 });
  await sleep(3500); // 经过至少一个 tick 与站点 ratechange 处理器的时机
  const st = await page.evaluate(() => ({ rate: document.querySelector('video').playbackRate, cache: localStorage.getItem('cache-doubling-speed'), paused: document.querySelector('video').paused }));
  // 站点会把非基准(1.5x)倍速回退：若 ratechange 没被拦下，这里读到的是 1.5
  check('2x 倍速不被站点回退', st.rate === 2, JSON.stringify(st));
  check('所选倍速写入站点的 cache-doubling-speed', st.cache === '2', String(st.cache));
  check('播放器按钮同步显示 2x（站点菜单里没有 2x：一项都不勾）', sameUi(await rateUi(page), UI('2x')), JSON.stringify(await rateUi(page)));
  // 触发与读取必须在同一次 evaluate 里：脚本靠 MutationObserver 响应，两次 evaluate 之间视频已被续播
  const pausedAt = await page.evaluate(() => { window.__t0 = performance.now(); window.__site.showRestPrompt(); return document.querySelector('video').paused; });
  await page.waitForFunction(() => { const a = document.querySelector('.page-alert'); return a && getComputedStyle(a).display === 'none' && !document.querySelector('video').paused; }, null, { timeout: 8000 });
  const resumeMs = await page.evaluate(() => Math.round(performance.now() - window.__t0));
  check('"连续学习"弹窗弹出时站点确实暂停了视频', pausedAt === true);
  check(`自动点击"继续学习"并恢复播放（耗时 ${resumeMs}ms）`, resumeMs < 1500, String(resumeMs));
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S3 目录页（课程版式）→ 队列 → 完成后回目录页汇报 ================= */
async function s3(browser, inject) {
  const b = bag();
  const ctx = await newCtx(browser, { inject, seed: SEED, settings: { debug: true } });
  const rootUrl = `#/study/subject/detail/${ID.subjCourse}`;
  const page = await open(ctx, b, rootUrl);
  await sleep(1500);
  if (!inject) {
    check('[对照] 目录页不注入时无面板', (await page.evaluate(() => !!document.querySelector('#wdh-ui'))) === false);
    await ctx.close();
    return;
  }
  const text = await panelText(page);
  check('目录卡片统计：必修 1 项、选修 1 项、考试 1 项', /未完成必修 1 项/.test(text) && /选修 1 项/.test(text) && /考试\/外链 1 项/.test(text), text);
  await clickAct(page, 'start');
  await waitPanel(page, '自动学习中（队列）', 20000);
  const q = await queueStored(page);
  check('队列只含必修课程B（选修未勾选、考试跳过）', q && q.items.length === 1 && q.items[0].url.includes(ID.cB), JSON.stringify(q && q.items.map((x) => x.title)));
  // 课程B：1.3s 视频 → 出错刷新(3s) → 视频(2s) → 文档(11s)
  await waitQueueDone(page, '#/study/subject/detail/' + ID.subjCourse, 90000);
  const after = await page.evaluate(() => ({ hash: location.hash, q: localStorage.getItem('gm:studyQueue'), cat: window.__site.catalogClicks || 0 }));
  check('完成后回到目录页', after.hash === '#/study/subject/detail/' + ID.subjCourse, after.hash);
  check('课程B 已全部完成', (await progress(page, ID.cB)).every(Boolean));
  check('选修课程C 未被学习', !(await progress(page, ID.cC)).some(Boolean), JSON.stringify(await progress(page, ID.cC)));
  check('队列已清理', after.q === null, String(after.q));
  check('全程走同标签页，站点"新标签页打开"从未触发', after.cat === 0);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S4 课程专题（专题版式）：嵌套子专题 / 循环引用 / 失败重试 ================= */
async function s4(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, seed: SEED, settings: { debug: true } });
  const page = await open(ctx, b, `#/study/subject/detail/${ID.subjTopic}`);
  await waitPanel(page, '自动学习：', 15000);
  const text = await panelText(page);
  // 外链条目在真实页面里 data-resource-id 为空，脚本直接忽略，不计入"需手动处理"
  check('专题卡片：3 个必修条目（子专题一、课程D、子专题二）+ 1 个考试', /未完成必修 3 项/.test(text) && /考试\/外链 1 项/.test(text), text);
  await clickAct(page, 'start');
  // 坏课程G：站点始终不记完成 → 等待 8s 后自己点下一节 ×2 → 判定无法完成 → 30s 后重试一次 → 记为失败并继续
  await waitQueueDone(page, '#/study/subject/detail/' + ID.subjTopic, 240000);
  const st = await page.evaluate((r) => ({ hash: location.hash, q: localStorage.getItem('gm:studyQueue'), f: JSON.parse(localStorage.getItem('__site.progress'))[r] }), ID.cF);
  check('队列走完回到专题页', st.hash === '#/study/subject/detail/' + ID.subjTopic, st.hash);
  check('嵌套子专题内的课程F、H 完成', (await progress(page, ID.cF)).every(Boolean) && (await progress(page, ID.cH)).every(Boolean));
  check('专题内课程D 完成', (await progress(page, ID.cD)).every(Boolean));
  check('始终无法完成的课程G 被记为未完成后跳过（未卡死队列）', !(await progress(page, ID.cG)).some(Boolean));
  check('队列已清理', st.q === null);
  const sub1Loads = b.loads.filter((u) => u.includes('to-subject/' + ID.sub1)).length;
  const gLoads = b.loads.filter((u) => u.includes(ID.cG)).length;
  check('同一子专题出现在两个父专题下：只展开一次（按资源 id 去重）', sub1Loads === 1, String(sub1Loads));
  check('坏课程G 处理一轮后跳过：加载 = 首次 + 重试 1 次', gLoads === 2, String(gLoads));
  check('弹出"有未完成"通知', b.notify.some((n) => (n.title || '').includes('有未完成')), JSON.stringify(b.notify.map((n) => n.title)));
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S5 多标签页互斥 + 断点续学 ================= */
async function s5(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, seed: SEED, settings: { debug: true } });
  const rootUrl = `#/study/subject/detail/${ID.subjCourse}`;
  const page = await open(ctx, b, rootUrl);
  await waitPanel(page, '自动学习：', 15000);
  await clickAct(page, 'start');
  await waitPanel(page, '自动学习中（队列）', 20000);
  // 第二个标签页打开同一队列的课程页：不得自动播放
  const page2 = await ctx.newPage();
  const b2 = bag();
  page2.on('pageerror', (e) => b2.errors.push(String((e && e.message) || e)));
  await page2.goto(page.url());
  await sleep(4500);
  check('第二个标签页不重复播放同一课程（Web Locks 互斥）', (await page2.evaluate(() => window.__site.plays)) === 0, String(await page2.evaluate(() => window.__site.plays)));
  // 模拟"标签页被误关后重新打开"：关掉两个标签页（锁随页面释放），直接打开目录页
  await page2.close();
  await page.close();
  const page3 = await ctx.newPage();
  const b3 = bag();
  page3.on('pageerror', (e) => b3.errors.push(String((e && e.message) || e)));
  await page3.goto(ORIGIN + '/' + rootUrl);
  await waitPanel(page3, '自动学习进行中（其他页面）', 15000);
  check('重新打开目录页：提示队列仍在进行，且不擅自跳转', (await page3.evaluate(() => location.hash)) === '#/study/subject/detail/' + ID.subjCourse);
  await clickAct(page3, 'qResume');
  await waitPanel(page3, '自动学习中（队列）', 25000);
  check('点击"回到队列继续"后接续原队列的当前课程', (await page3.evaluate(() => location.hash)).includes(ID.cB), await page3.evaluate(() => location.hash));
  check('全程无未捕获异常', [...b.errors, ...b2.errors, ...b3.errors].length === 0, [...b.errors, ...b2.errors, ...b3.errors].join(' | '));
  await ctx.close();
}

/* ================= S6 考试页：全题型复制 / 恢复复制右键选中 / 切屏计数 ================= */
async function s6(browser, inject) {
  const b = bag();
  const ctx = await newCtx(browser, { inject, docked: true });
  const page = await open(ctx, b, '#/exam/exam/answer-paper/test?whetherContinue=true');
  await sleep(1800); // 等站点第二段渲染（选项）与 500ms 检测循环跑几轮
  const d = (fn, arg) => page.evaluate(fn, arg);
  // 复制/右键/快捷键/失焦 事件探测
  const ev = await d(() => {
    const out = {};
    const fire = (type, init, target) => { const e = new (type === 'keydown' ? KeyboardEvent : Event)(type, Object.assign({ bubbles: type !== 'blur', cancelable: true }, init)); (target || document.querySelector('.question')).dispatchEvent(e); return e.defaultPrevented; };
    out.copy = fire('copy', {});
    out.ctx = fire('contextmenu', {});
    out.paste = fire('paste', {});
    out.f12 = fire('keydown', { key: 'F12', keyCode: 123 }, document.body);
    out.devI = fire('keydown', { key: 'I', ctrlKey: true, shiftKey: true, keyCode: 73 }, document.body);
    out.space = (() => { let seen = false; const h = () => { seen = true; }; document.body.addEventListener('keydown', h); const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }); document.body.dispatchEvent(e); document.body.removeEventListener('keydown', h); return seen; })();
    window.dispatchEvent(new Event('blur'));
    return out;
  });
  await sleep(900); // watchPluginWindowOpen 的 300ms 防抖
  const st = await d(() => ({ switchTimes: window.__site.switchTimes, clipBlocked: window.__site.clipBlocked, keyBlocked: window.__site.keyBlocked, ctxBlocked: window.__site.ctxBlocked, docked: window.__docked, outer: window.outerWidth, inner: window.innerWidth, select: getComputedStyle(document.querySelector('.question')).userSelect }));
  const items = await d(() => document.querySelectorAll('.question-type-item').length);
  const btns = await d(() => document.querySelectorAll('.question-type-item > .wdh-copy').length);
  const subBtns = await d(() => Array.from(document.querySelectorAll('.question-type-item .wdh-copy')).filter((b) => !b.parentElement.classList.contains('question-type-item')).length);
  if (!inject) {
    check('[对照] 模拟"进入页面前已停靠 DevTools"成功（outerWidth 被改写）', st.docked === true && st.outer - st.inner > 240, JSON.stringify(st));
    check('[对照] 复制/右键/粘贴被 preventDefault', ev.copy && ev.ctx && ev.paste, JSON.stringify(ev));
    check('[对照] F12 / Ctrl+Shift+I 被站点拦截', ev.f12 && ev.devI);
    check('[对照] 失焦 + 宽度差各记一次切屏（共 2）', st.switchTimes === 2, String(st.switchTimes));
    check('[对照] 题目不可选中（user-select:none）', st.select === 'none', st.select);
    check('[对照] 不注入时没有复制按钮', btns === 0 && subBtns === 0);
    // 旧 exam-present.js 的命中条件：题干节点向上能找到 .choise.preview-content 才给按钮
    const oldHit = await d(() => Array.from(document.querySelectorAll('.question-type-item')).filter((it) => it.querySelector('.question').closest('.choise.preview-content')).map((it) => it.getAttribute('data-current').split('/').pop()));
    check('[对照] 旧脚本的命中条件只覆盖选择题，判断题及其余题型拿不到按钮', oldHit.length === 2 && !oldHit.includes('judgement'), oldHit.join(','));
    await d(() => { window.__site.devtoolsOpen = true; });
    await sleep(1600);
    check('[对照] DevTools 打开 → disable-devtool 命中（考试页回调被调用）', (await d(() => window.__site.closeWindowCalls)) > 0, String(await d(() => window.__site.closeWindowCalls)));
    await ctx.close();
    return;
  }
  check('窗口尺寸伪装不可被覆盖：宽度差为 0', st.docked === false && st.outer === st.inner, JSON.stringify(st));
  check('复制/右键/粘贴/选中恢复（页面收不到事件、CSS 为 text）', !ev.copy && !ev.ctx && !ev.paste && st.clipBlocked === 0 && st.ctxBlocked === 0 && st.select === 'text', JSON.stringify({ ev, st }));
  check('F12 / Ctrl+Shift+I 对站点隐身（站点拦截器未执行）', !ev.f12 && !ev.devI && st.keyBlocked === 0, JSON.stringify({ ev, st }));
  check('普通按键（空格）仍送达站点监听器', ev.space === true);
  check('失焦与"停靠 DevTools"都不再记切屏', st.switchTimes === 0, String(st.switchTimes));
  check(`8 道题每道都有复制按钮（实际 ${btns}）`, items === 8 && btns === 8);
  check('阅读理解的 2 道子题各有独立按钮', subBtns === 2, String(subBtns));
  // 逐题型复制
  const texts = {};
  for (const type of ['choise', 'judgement', 'line', 'question-answer', 'reading-comprehension', 'sentence-completion', 'sorting']) {
    await page.evaluate((t) => { const item = Array.from(document.querySelectorAll('.question-type-item')).find((it) => it.getAttribute('data-current').endsWith('/' + t)); item.querySelector(':scope > .wdh-copy').click(); }, type);
    await sleep(120);
    texts[type] = await page.evaluate(() => window.__gm.clipboard);
  }
  check('选择题：题干 + 逐行选项', texts.choise === '1、对关键词“短信”进行扩展时，检索式表达合理的是（ ）\nA. (消息 OR 短信 OR 信息 OR 彩信 OR 简讯 OR SMS OR MMS)\nB. (消息 OR 短信 OR 信息 OR 彩信 OR 简讯) AND (SMS OR MMS)\nC. (消息 AND 短信 AND 信息 AND 彩信 AND 简讯 AND SMS AND MMS)\nD. (消息 AND 短信 AND 信息 AND 彩信 AND 简讯) OR (SMS AND MMS)', JSON.stringify(texts.choise));
  check('判断题：有按钮且可复制（旧脚本漏掉的题型）', texts.judgement === '3、集团将商客客户分为规模型商客和小微型商客两类进行分层管理。（判断题）', JSON.stringify(texts.judgement));
  check('连线/问答/填空/排序：标注题型', texts.line.startsWith('【连线题】') && texts['question-answer'].startsWith('【问答题】') && texts['sentence-completion'].startsWith('【填空题】') && texts.sorting.startsWith('【排序题】'), JSON.stringify(texts));
  check('阅读理解：材料 + 各子题按各自题型整理', texts['reading-comprehension'] === '【阅读理解】\n8、阅读下列材料，回答问题。\n\n8-1、材料中提到的制度于2021年施行。（判断题）\n\n8-2、根据材料，下列说法正确的是（ ）\nA. 甲\nB. 乙\nC. 丙\nD. 丁', JSON.stringify(texts['reading-comprehension']));
  check('任何复制结果都不混入按钮文字"复制"', Object.values(texts).every((t) => !t.includes('复制')), Object.entries(texts).filter(([, t]) => t.includes('复制')).map(([k]) => k).join(','));
  // 子题独立按钮（挂在子题外层容器上）
  await page.evaluate(() => { const sub = Array.from(document.querySelectorAll('.choise .choise')).find((c) => c.getAttribute('data-q') === 'q7s1'); sub.parentElement.querySelector(':scope > .wdh-copy').click(); });
  await sleep(120);
  const subText = await page.evaluate(() => window.__gm.clipboard);
  check('子题按钮只复制子题本身', subText === '8-2、根据材料，下列说法正确的是（ ）\nA. 甲\nB. 乙\nC. 丙\nD. 丁', JSON.stringify(subText));
  await page.evaluate(() => document.querySelector('#wdh-ui').shadowRoot.querySelector('#copyall').click());
  await sleep(150);
  const all = await page.evaluate(() => window.__gm.clipboard);
  // 顶层题号形如 "3、" 或 "【连线题】4、"；阅读理解子题号形如 "8-1、"，不计入
  const stems = (all.match(/^(?:【[^】]*】)?\d+、/gm) || []).length;
  check('复制全部：8 道题、含各题型标注、无按钮文字', stems === 8 && all.includes('（判断题）') && all.includes('【连线题】') && !all.includes('复制'), String(stems));
  // 复制全部的阅读理解块应与单题复制一致
  check('复制全部中的阅读理解块与单题复制结果一致', all.includes(texts['reading-comprehension']));
  // 选项文字 / 判断题文字可点
  await page.evaluate(() => { const item = Array.from(document.querySelectorAll('.question-type-item')).find((it) => it.getAttribute('data-current').endsWith('/judgement')); item.querySelector('.preview-list dd > span').click(); });
  await page.evaluate(() => { const item = Array.from(document.querySelectorAll('.question-type-item')).find((it) => it.getAttribute('data-current').endsWith('/choise')); item.querySelectorAll('.answer-options')[2].click(); });
  await sleep(150);
  const ans = await page.evaluate(() => window.__site.answers);
  check('点判断题"正确"文字即选中（站点记录到答案）', ans.q2 === '1', JSON.stringify(ans));
  check('点选择题选项文字即选中（保留旧脚本修法）', ans.q0 === '2', JSON.stringify(ans));
  // DevTools
  await d(() => { window.__site.devtoolsOpen = true; });
  await sleep(1600);
  const dt = await d(() => ({ close: window.__site.closeWindowCalls, stats: window.__WDH__.stats }));
  check('DevTools 打开：检测循环从未启动（站点回调 0 次）', dt.close === 0 && dt.stats.devtoolLoop === 1, JSON.stringify(dt));
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S7 课程详情页：DevTools 不再导致页面变白 ================= */
async function s7(browser, inject) {
  const b = bag();
  const ctx = await newCtx(browser, { inject });
  const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
  await sleep(600);
  await page.evaluate(() => { window.__site.devtoolsOpen = true; });
  await sleep(1800);
  const url = page.url();
  if (!inject) {
    check('[对照] DevTools 打开 → 页面被 window.open("about:blank","_self") 冲成空白页', url === 'about:blank', url);
    await ctx.close();
    return;
  }
  const stats = await page.evaluate(() => window.__WDH__.stats);
  check('DevTools 打开：课程页保持不变白', url.includes('wangda.chinamobile.com'), url);
  check('检测循环被拦截 1 次，about:blank 自跳转 0 次', stats.devtoolLoop === 1 && stats.blankNav === 0, JSON.stringify(stats));
  check('视频仍在播放', (await page.evaluate(() => { const v = document.querySelector('video'); return v && !v.paused; })) === true);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S7b DevTools 防护的后两层兜底（库改版、循环源码不含 isSuspend 时） ================= */
async function s7b(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, futureLoop: true });
  const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
  await sleep(600);
  await page.evaluate(() => { window.__site.devtoolsOpen = true; });
  await sleep(1800);
  const out = await page.evaluate(() => ({ stats: window.__WDH__.stats, playing: (() => { const v = document.querySelector('video'); return !!v && !v.paused; })() }));
  check('模拟库改版：第一层（掐断检测循环）确实未命中', out.stats.devtoolLoop === 0, JSON.stringify(out.stats));
  check('第二层兜底：about:blank 自跳转被拦截，课程页不变白', page.url().includes('wangda.chinamobile.com') && out.stats.blankNav >= 1, JSON.stringify(out.stats));
  check('第三层兜底：检测循环每轮的 console.clear 被吞', out.stats.consoleClear >= 1, JSON.stringify(out.stats));
  check('视频仍在播放', out.playing === true);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S8 非 wangda 主机：沿用旧脚本的一刀切屏蔽 ================= */
async function s8(browser, inject) {
  const b = bag();
  const ctx = await newCtx(browser, { inject });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => b.errors.push(String((e && e.message) || e)));
  await page.goto('https://legacy.hq.cmcc/x');
  await sleep(900);
  const p = await page.evaluate(() => { const out = {}; window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('copy')); return { key: window.__p.key, blur: window.__p.blur, copy: window.__p.copy, loop: window.__p.loop || 0 }; });
  if (!inject) {
    check('[对照] 页面能收到 keydown / blur / copy，检测循环在跑', p.key === 1 && p.blur === 1 && p.copy === 1 && p.loop > 0, JSON.stringify(p));
  } else {
    check('所有 keydown / blur / copy 对页面隐身', p.key === 0 && p.blur === 0 && p.copy === 0, JSON.stringify(p));
    check('带 isSuspend 的检测循环被拦截', p.loop === 0, String(p.loop));
    check('非 wangda 主机不注入任何 UI / 样式节点', (await page.evaluate(() => !document.querySelector('#wdh-ui') && !document.querySelector('.wdh-copy') && !document.querySelector('#wdh-style'))) === true);
    check('非 wangda 主机的油猴菜单只有通用三项', JSON.stringify(await page.evaluate(() => window.__gm.menu.map((m) => (m.label.match(/DevTools 防护|调试日志|诊断信息/) || [''])[0]))) === JSON.stringify(['DevTools 防护', '调试日志', '诊断信息']), await page.evaluate(() => window.__gm.menu.map((m) => m.label).join(' | ')));
  }
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S9 总开关：关闭自动播放后课程页不动手 ================= */
async function s9(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, settings: { autoPlay: false } });
  const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
  await sleep(3500);
  check('自动播放关闭：不播放视频', (await page.evaluate(() => window.__site.plays)) === 0);
  const pre = await page.evaluate(() => { const v = document.querySelector('video'); return { muted: v.muted, rate: v.playbackRate }; });
  check('自动播放关闭：倍速 / 静音设置仍然作用于播放器（只是不替用户点播放）', pre.muted === true && pre.rate === 1.5, JSON.stringify(pre));
  check('自动播放关闭：播放器按钮同样显示 1.5x', sameUi(await rateUi(page), UI('1.5x', '1.5')), JSON.stringify(await rateUi(page)));
  check('自动播放关闭：面板提示"继续脚本"', (await panelText(page)).includes('继续脚本'), await panelText(page));
  await clickAct(page, 'toggle');
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 8000 });
  check('点击"继续脚本"后开始播放', true);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S10 站点异常提示页：停止队列 ================= */
async function s10(browser) {
  const b = bag();
  const ctx = await newCtx(browser, { inject: true, seed: SEED });
  const page = await open(ctx, b, `#/study/subject/detail/${ID.subjCourse}`);
  await waitPanel(page, '自动学习：', 15000);
  await clickAct(page, 'start');
  await waitPanel(page, '自动学习中（队列）', 20000);
  await page.goto(ORIGIN + '/#/study/errors/abc&1');
  await page.waitForFunction(() => localStorage.getItem('gm:studyQueue') === null, null, { timeout: 8000 });
  check('进入 #/study/errors/ 后队列被放弃', true);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S11（可选）真实库验证：线上 bundle 里切出的 disable-devtool 0.3.9 ================= */
// references/disable-devtool.umd.js 存在时才跑（目录被 git 忽略，来源见该文件头注释）。
// 页面按 study-*.js（课程页）/ exam-*.js（考试页）里的写法初始化真实库。window.name 跨导航保留，用来在页面被冲掉后读回触发记录。
// "DevTools 打开"的信号用真实库自带的 DebugLib 检测器（window.eruda 面板显示中）：确定性触发，不依赖 DevTools 前端渲染控制台对象。
// 另：无头 Chromium 里真实库的 Performance 检测器（console.table 计时）会自行触发（约 0.6~2.6s），对照组可能先被它冲掉——如实记录，不作断言。
const REAL_LIB = path.join(root, 'references', 'disable-devtool.umd.js');
const realLib = existsSync(REAL_LIB) ? readFileSync(REAL_LIB, 'utf8') : '';
const realPage = (exam) => `<!doctype html><meta charset="utf-8"><title>real</title><body><h1 id="app">real-lib</h1>
<script src="/real-lib.js"></script>
<script>
  window.name = '';
  window.__real = { opened: 0, types: '', warns: 0 };
  var warn = console.warn.bind(console);
  console.warn = function (m) { if (String(m).indexOf('DEVTOOL') > -1) window.__real.warns++; return warn.apply(null, arguments); };
  ${exam
    ? 'DisableDevtool({ clearIntervalWhenDevOpenTrigger: true, ondevtoolopen: function () {}, detectors: [0, 1, 3, 4, 5, 6, 7] });'
    : "DisableDevtool({ clearIntervalWhenDevOpenTrigger: false, ondevtoolopen: function (type) { window.__real.opened++; window.__real.types += type + '.'; window.name = 'wdh-real:' + window.__real.types; window.open('about:blank', '_self'); }, detectors: [0, 1, 3, 4, 5, 6, 7] });"}
</script></body>`;
// 模拟"库改版后循环源码不含 isSuspend"：脚本启动前让 Function.prototype.toString 返回的源码抹掉该标识符（仅测试用）
const SIG_MISS = '(function () { const ts = Function.prototype.toString; Function.prototype.toString = function () { return ts.call(this).replace(/\\bisSuspend\\b/g, \'\'); }; })();\n';
const DET_NAME = { 0: 'RegToString', 1: 'DefineId', 2: 'Size', 3: 'DateToString', 4: 'FuncToString', 5: 'Debugger', 6: 'Performance', 7: 'DebugLib' };
const detNames = (types) => (types.match(/\d/g) || []).map((t) => DET_NAME[t] || t).join('+') || '-';

async function openReal(browser, inject, { exam = false, sigMiss = false } = {}) {
  const b = bag();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } });
  // 通配规则先注册、精确规则后注册（Playwright 按注册的逆序匹配）
  await ctx.route('https://wangda.chinamobile.com/**', (r) => (r.request().url().endsWith('/real-lib.js')
    ? r.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: realLib })
    : r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: realPage(exam) })));
  if (inject) await ctx.addInitScript((sigMiss ? SIG_MISS : '') + gmShim + userjs);
  const page = await open(ctx, b, `real#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
  await page.waitForFunction(() => !!window.DisableDevtool, null, { timeout: 5000 });
  return { b, ctx, page };
}
// 真实库自带的按键/右键屏蔽：F12 与 contextmenu 事件是否被库 preventDefault
const shieldProbe = (page) => page.evaluate(() => {
  const k = new KeyboardEvent('keydown', { keyCode: 123, cancelable: true });
  window.dispatchEvent(k);
  const m = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  window.dispatchEvent(m);
  return { f12: k.defaultPrevented, menu: m.defaultPrevented };
});
const showEruda = (page) => page.evaluate(() => { window.eruda = { _devTools: { _isShow: true } }; }).catch(() => {});
const realState = (page) => page.evaluate(() => ({ real: window.__real, lib: window.DisableDevtool ? { running: window.DisableDevtool.isRunning } : null })).catch((e) => ({ err: String(e.message).split('\n')[0] }));

async function s11(browser, inject) {
  if (!realLib) { console.log('  （references/disable-devtool.umd.js 不存在，跳过）'); return; }
  const { b, ctx, page } = await openReal(browser, inject);
  const lib0 = await realState(page);
  const ev = await shieldProbe(page);
  await showEruda(page);
  await sleep(1800);
  const url = page.url();
  const name = await page.evaluate(() => window.name);
  const st = await realState(page);
  check(`课程页初始化：真实库 0.3.9 正常启动（isRunning=${lib0.lib && lib0.lib.running}）`, !!lib0.lib && lib0.lib.running === true, JSON.stringify(lib0.lib));
  if (!inject) {
    check('[对照] DevTools 打开 → 真实库回调 window.open("about:blank","_self")，课程页被冲成空白页', url === 'about:blank', `触发检测器 ${detNames(name.replace('wdh-real:', ''))}`);
    check('[对照] 真实库把 F12 / 右键菜单事件判为已取消', ev.f12 === true && ev.menu === true, JSON.stringify(ev));
  } else {
    const stats = await page.evaluate(() => window.__WDH__.stats);
    check('核心签名命中真实库的检测循环（源码含 isSuspend）：循环被掐断 1 次', stats.devtoolLoop === 1, JSON.stringify(stats));
    check('库仍认为自己已启动（站点读取的 isRunning / isSuspend 接口不受影响）', lib0.lib.running === true && st.lib && st.lib.running === true, JSON.stringify([lib0.lib, st.lib]));
    check('DevTools 打开：课程页保持不变白', url.includes('wangda.chinamobile.com'), url);
    check('库的检测器一轮都没跑：ondevtoolopen 0 次调用', !!st.real && st.real.opened === 0 && name === '', JSON.stringify(st.real) + ' name=' + name);
    check('F12 / 右键菜单事件不再被库取消', ev.f12 === false && ev.menu === false, JSON.stringify(ev));
  }
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();

  // 考试页写法：clearIntervalWhenDevOpenTrigger: true、ondevtoolopen 为空函数
  const b2 = bag();
  const ctx2 = await browser.newContext({ viewport: { width: 900, height: 640 } });
  await ctx2.route('https://wangda.chinamobile.com/**', (r) => (r.request().url().endsWith('/real-lib.js')
    ? r.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: realLib })
    : r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: realPage(true) })));
  if (inject) await ctx2.addInitScript(gmShim + userjs);
  const page2 = await open(ctx2, b2, `real#/exam/exam/answer-paper/${ID.cD}`);
  await page2.waitForFunction(() => !!window.DisableDevtool, null, { timeout: 5000 });
  await showEruda(page2);
  await sleep(1800);
  const st2 = await realState(page2);
  if (!inject) {
    check('[对照] 考试页：库检测到 DevTools 后打印警告并自停（ondevtoolopen 为空函数，页面不变白）', !!st2.real && st2.real.warns >= 1 && page2.url().includes('wangda.chinamobile.com'), JSON.stringify(st2.real));
  } else {
    const stats = await page2.evaluate(() => window.__WDH__.stats);
    check('考试页：检测循环同样被掐断，库一次都没告警', stats.devtoolLoop === 1 && !!st2.real && st2.real.warns === 0, JSON.stringify(stats) + ' ' + JSON.stringify(st2.real));
  }
  check('全程无未捕获异常', b2.errors.length === 0, b2.errors.join(' | '));
  await ctx2.close();
}

/* ================= S11b 真实库 + 签名未命中：后两层兜底是否挡得住真实的检测循环 ================= */
async function s11b(browser) {
  if (!realLib) { console.log('  （references/disable-devtool.umd.js 不存在，跳过）'); return; }
  const b = bag();
  const { ctx, page } = await openReal(browser, true, { sigMiss: true });
  await showEruda(page);
  await sleep(1800);
  const url = page.url();
  const st = await realState(page);
  const stats = await page.evaluate(() => window.__WDH__.stats);
  check('第一层（isSuspend 签名）确实未命中，真实检测循环照常在跑', stats.devtoolLoop === 0, JSON.stringify(stats));
  check('真实的 DebugLib 检测器触发了 ondevtoolopen（库"发现"了 DevTools）', !!st.real && st.real.opened >= 1, JSON.stringify(st.real));
  check('第二层：库发起的 about:blank 自跳转逐次被拦截，课程页不变白', url.includes('wangda.chinamobile.com') && stats.blankNav >= 1 && stats.blankNav === st.real.opened, `blankNav=${stats.blankNav} opened=${st.real && st.real.opened}`);
  check('第三层：每轮检测后的 console.clear 被吞', stats.consoleClear >= 1, `consoleClear=${stats.consoleClear}`);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S12 静音播放开关：默认静音（旧行为）；关闭后先有声，被自动播放策略拒绝再退回静音 ================= */
async function s12(browser) {
  const url = `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`;
  const playing = (page, timeout = 10000) => page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout });
  const videoState = (page) => page.evaluate(() => ({ muted: document.querySelector('video').muted, activated: window.__site.userActivated }));
  const fallbackToast = (page) => page.evaluate(() => Array.from(document.querySelector('#wdh-ui').shadowRoot.querySelectorAll('.toast')).map((t) => t.textContent).join('|')).then((t) => t.includes('本页先静音播放'));

  { // ① 默认
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    const page = await open(ctx, b, url);
    await playing(page);
    check('默认（沿用旧脚本）：静音自动播放', (await videoState(page)).muted === true, JSON.stringify(await videoState(page)));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 关闭静音，页面没有用户手势
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, settings: { muted: false } });
    const page = await open(ctx, b, url);
    await playing(page);
    const st = await videoState(page);
    check('关闭静音但页面没有用户手势：有声播放被浏览器拒绝后自动退回静音，视频照常播放', st.muted === true && st.activated === false, JSON.stringify(st));
    check('给出提示（每个页面只提示一次）', (await fallbackToast(page)) === true);
    await sleep(2600); // 越过一个 tick：不重复尝试有声播放
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 关闭静音 + 自动播放关闭，用户点击面板"继续脚本"（可信点击 = 用户手势）
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, settings: { muted: false, autoPlay: false } });
    const page = await open(ctx, b, url);
    await waitPanel(page, '继续脚本');
    await page.locator('#wdh-ui [data-act="toggle"]').click();
    await playing(page, 8000);
    const st = await videoState(page);
    check('关闭静音 + 用户点击过页面：有声播放，脚本不碰静音状态', st.muted === false && st.activated === true, JSON.stringify(st));
    check('没有出现"退回静音"提示', (await fallbackToast(page)) === false);
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

/* ================= S13（可选）与 web-ux-freedom 同时启用：两种加载顺序下互不破坏 ================= */
// 两个脚本都 @match 网大：事件监听 hook、console 锁、窗口尺寸伪装有交集。按"谁先执行"各跑一遍。
const wufPath = path.join(root, '..', 'web-ux-freedom', 'web-ux-freedom.user.js');
const wufSrc = existsSync(wufPath) ? readFileSync(wufPath, 'utf8') : '';
async function s13(browser) {
  if (!wufSrc) { console.log('  （未找到 ../web-ux-freedom/web-ux-freedom.user.js，跳过）'); return; }
  for (const order of ['网大助手先执行', 'web-ux-freedom 先执行']) {
    const script = order.startsWith('网大') ? userjs + '\n' + wufSrc : wufSrc + '\n' + userjs;
    // 课程页
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, script });
    const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`);
    await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 10000 });
    await sleep(600);
    await page.evaluate(() => { window.__site.devtoolsOpen = true; });
    await sleep(1800);
    const out = await page.evaluate(() => ({ stats: window.__WDH__.stats, playing: (() => { const v = document.querySelector('video'); return !!v && !v.paused; })() }));
    check(`[${order}] 课程页：自动播放正常，DevTools 打开后页面不变白`, page.url().includes('wangda.chinamobile.com') && out.playing === true, page.url());
    check(`[${order}] DevTools 检测循环仍被掐断`, out.stats.devtoolLoop === 1, JSON.stringify(out.stats));
    check(`[${order}] 课程页全程无未捕获异常`, b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();

    // 考试页
    const b2 = bag();
    const ctx2 = await newCtx(browser, { inject: true, script });
    const page2 = await open(ctx2, b2, '#/exam/exam/answer-paper/test?whetherContinue=true');
    await sleep(1800);
    const ev = await page2.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('resize'));
      const k = new KeyboardEvent('keydown', { key: 'F12', cancelable: true });
      window.dispatchEvent(k);
      const m = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      document.querySelector('.question').dispatchEvent(m);
      const c = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
      document.querySelector('.question').dispatchEvent(c);
      return { f12: k.defaultPrevented, menu: m.defaultPrevented, copy: c.defaultPrevented };
    });
    await sleep(900);
    const st = await page2.evaluate(() => ({ switchTimes: window.__site.switchTimes, clipBlocked: window.__site.clipBlocked, keyBlocked: window.__site.keyBlocked, ctxBlocked: window.__site.ctxBlocked, outer: window.outerWidth, inner: window.innerWidth, select: getComputedStyle(document.querySelector('.question')).userSelect, buttons: document.querySelectorAll('.wdh-copy').length, all: (document.querySelector('#wdh-ui') && document.querySelector('#wdh-ui').shadowRoot.querySelector('#copyall') || {}).textContent || '' }));
    check(`[${order}] 考试页：失焦 / 窗口尺寸差不记切屏`, st.switchTimes === 0, JSON.stringify(st));
    check(`[${order}] 考试页：F12 / 右键 / 复制都不再被取消`, ev.f12 === false && ev.menu === false && ev.copy === false, JSON.stringify(ev));
    check(`[${order}] 考试页：题目可选中，复制按钮齐全`, st.select === 'text' && st.buttons === 10 && st.all === '📋 复制全部（8 题）', JSON.stringify(st));
    check(`[${order}] 考试页全程无未捕获异常`, b2.errors.length === 0, b2.errors.join(' | '));
    await ctx2.close();
  }
}

/* ================= S14 已学完的课程 &「跳过已完成章节」开关 ================= */
// 背景：旧脚本在"全部已完成"的课上直接返回，倍速 / 静音都不再执行。本脚本在课程结束后引擎不停，只是不再切节。
async function s14(browser) {
  const url = `#/study/course/detail/subject-course/${ID.cA}/6/${SID}`; // 课程A：两节视频
  const DONE = { [ID.cA]: [true, true] };
  const playing = (page) => page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 10000 });
  const videoState = (page) => page.evaluate(() => { const v = document.querySelector('video'); return { rate: v.playbackRate, muted: v.muted, paused: v.paused, ended: v.ended, sec: Number(v.closest('[data-dynamic-key]').getAttribute('data-dynamic-key').slice(-1)), opens: window.__site.opens.length, title: document.title }; });

  { // ① 默认设置，打开时两节都已完成
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, seed: DONE });
    const page = await open(ctx, b, url);
    await playing(page);
    await waitPanel(page, '课程已全部完成');
    const st = await videoState(page);
    check('已学完的课程：倍速 / 静音 / 自动播放照常生效', st.rate === 1.5 && st.muted === true && st.paused === false, JSON.stringify(st));
    check('已学完的课程：不切节，标题只留 ▶️', st.opens === 1 && /^▶️\s\S/.test(st.title), JSON.stringify(st));
    check('打开时就已学完：不发完成通知', b.notify.length === 0, JSON.stringify(b.notify));
    await clickMenu(page, '倍速 2x');
    await page.waitForFunction(() => document.querySelector('video').playbackRate === 2, null, { timeout: 6000 });
    await clickMenu(page, '静音播放'); // 开 → 关
    await page.evaluate(() => { document.querySelector('video').muted = false; });
    await sleep(2600); // 越过一个 tick
    const st2 = await videoState(page);
    check('已学完的课程上菜单照常生效：倍速 2x；关闭静音后脚本不再强制静音', st2.rate === 2 && st2.muted === false, JSON.stringify(st2));
    await clickAct(page, 'next');
    await page.waitForFunction(() => document.querySelector('video').closest('[data-dynamic-key]').getAttribute('data-dynamic-key').endsWith('0'), null, { timeout: 6000 });
    await playing(page);
    const st3 = await videoState(page);
    check('面板「⏭ 下一节」：切到下一节并按设置播放', st3.opens === 2 && st3.sec === 0 && st3.rate === 2 && st3.paused === false, JSON.stringify(st3));
    check('已学完的课程：切节后新播放器的按钮同样显示 2x', sameUi(await rateUi(page), UI('2x')), JSON.stringify(await rateUi(page)));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 关闭「跳过已完成章节」
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, seed: DONE, settings: { skipFinished: false } });
    const page = await open(ctx, b, url);
    await playing(page);
    const txt = await panelText(page);
    const st = await videoState(page);
    check('开关关：已学完的课不判定结束，按设置播放当前节', txt.includes('自动学习中') && !txt.includes('课程已全部完成') && st.opens === 1 && st.rate === 1.5, txt + ' ' + JSON.stringify(st));
    await waitPanel(page, '课程已全部完成', 25000);
    await sleep(2600); // 越过一个 tick
    const st2 = await videoState(page);
    check('开关关：当前节播完、站点 8 秒内没切走，才判定结束；结束后不自动重播', st2.paused === true && st2.ended === true && st2.opens === 1, JSON.stringify(st2));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 一节已完成、一节未完成：用户手动点回已完成的那节
    for (const skipFinished of [true, false]) {
      const b = bag();
      const ctx = await newCtx(browser, { inject: true, seed: { [ID.cA]: [true, false] }, settings: { skipFinished } });
      const page = await open(ctx, b, url);
      await playing(page); // 站点聚焦在第 2 节（未完成）
      await page.evaluate(() => document.querySelectorAll('.chapter-list dl.required')[0].click()); // 手动点第 1 节（已完成）
      if (skipFinished) {
        await page.waitForFunction(() => document.querySelector('video').closest('[data-dynamic-key]').getAttribute('data-dynamic-key').endsWith('1'), null, { timeout: 7000 });
        await playing(page);
        const st = await videoState(page);
        check('开关开（默认，即旧脚本的"已完成就自动下一个"）：点到已完成的课件 → 自动切到下一个未完成章节', st.sec === 1 && st.opens === 3 && st.rate === 1.5 && st.paused === false, JSON.stringify(st));
      } else {
        await playing(page);
        const st = await videoState(page);
        const txt = await panelText(page);
        check('开关关：点到已完成的课件 → 留在该节按设置播放', st.sec === 0 && st.opens === 2 && st.rate === 1.5 && txt.includes('1/2'), JSON.stringify(st) + ' ' + txt);
      }
      check(`开关${skipFinished ? '开' : '关'}：全程无未捕获异常`, b.errors.length === 0, b.errors.join(' | '));
      await ctx.close();
    }
  }
}

/* ================= S15（可选）真实另存页面的冒烟：在真站点渲染出来的 DOM 上跑引擎 ================= */
// references/course-detail.saved.html 是 2026-12-08 从线上另存的课程详情页（另存时两节都已完成）。去掉站点脚本后注入本脚本，
// 确认选择器与引擎判断在真实 DOM 结构上成立——demo/site.html 的复刻毕竟是照着它手写的。
const savedPath = path.join(root, 'references', 'course-detail.saved.html');
const savedHtml = existsSync(savedPath) ? readFileSync(savedPath, 'utf8') : '';
const SAVED_HASH = '#/study/course/detail/subject-course/24deae2e-4e5e-4c69-b737-eaaa23cb7dbe/6/42030466-2197-4dca-beed-5a91f1534eea';
// 另存页的 video 原本是 HLS / MSE（blob 地址），离线打不开。用无头浏览器现场录一小段真实 WebM 喂给它
async function makeSampleVideo(browser) {
  const ctx = await browser.newContext();
  await ctx.route('https://wangda.chinamobile.com/__blank', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>blank</title>' }));
  const page = await ctx.newPage();
  await page.goto('https://wangda.chinamobile.com/__blank');
  const b64 = await page.evaluate(() => new Promise((resolve, reject) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 180;
    const g = c.getContext('2d'); let n = 0;
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(c.captureStream(15), mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      resolve(btoa(bin));
    };
    rec.onerror = () => reject(new Error('MediaRecorder 出错'));
    const timer = setInterval(() => { n++; g.fillStyle = '#123456'; g.fillRect(0, 0, 320, 180); g.fillStyle = '#fff'; g.font = '48px sans-serif'; g.fillText(String(n), 120, 110); }, 66);
    rec.start();
    setTimeout(() => { clearInterval(timer); rec.stop(); }, 3000);
  }));
  await ctx.close();
  return b64;
}
// videoB64 为空 = 不给播放器任何源（对应另存页里"播完后被站点重置、networkState=3"的静止状态）
const savedFeed = (videoB64, unfinished) => `
if (window.top === window) document.addEventListener('DOMContentLoaded', function () {
  var v = document.querySelector('.player-content video');${unfinished ? " document.querySelectorAll('.chapter-list dl.required dd .pointer span')[1].textContent = '学习中';" : ''}
${videoB64 ? `  var bin = atob(${JSON.stringify(videoB64)}), u = new Uint8Array(bin.length), i;
  for (i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  v.src = URL.createObjectURL(new Blob([u], { type: 'video/webm' }));` : ''}
}, true);`;
// resting：保留一个加载不出来的 <source>，让播放器处于 networkState=3 且 media.error 为 null 的静止状态
const savedPage = ({ resting = false } = {}) => savedHtml
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') // 去掉站点脚本
  .replace(/\ssrc="blob:[^"]*"/g, '') // 去掉打不开的 blob 地址
  .replace(/<source\b[^>]*>/gi, (m) => (resting ? m.replace(/src="[^"]*"/, 'src="/__missing.webm"').replace(/type="[^"]*"/, '') : ''))
  .replace('</head>', '<style>.page-alert{display:none}</style></head>'); // 站点样式表里的同一条规则（样式文件没有放进 references）

async function openSaved(browser, { settings = {}, unfinished = false, videoB64 = '', resting = false, inject = true } = {}) {
  const b = bag();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (r) => (r.request().isNavigationRequest() && !r.request().frame().parentFrame()
    ? r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: savedPage({ resting }) })
    : r.abort()));
  let init = Object.entries(settings).map(([k, v]) => `try { localStorage.setItem('gm:${k}', ${JSON.stringify(JSON.stringify(v))}); } catch (e) {}\n`).join('');
  init += savedFeed(videoB64, unfinished) + (inject ? gmShim + userjs : '');
  await ctx.addInitScript(init);
  const page = await open(ctx, b, SAVED_HASH);
  return { b, ctx, page };
}

async function s15(browser, inject) {
  if (!savedHtml) { console.log('  （references/course-detail.saved.html 不存在，跳过）'); return; }
  const videoB64 = await makeSampleVideo(browser);
  const savedPlaying = (page) => page.waitForFunction(() => { const v = document.querySelector('.player-content video'); return v && !v.paused; }, null, { timeout: 10000 });
  const savedVideo = (page) => page.evaluate(() => { const v = document.querySelector('.player-content video'); return { rate: v.playbackRate, muted: v.muted, paused: v.paused, rs: v.readyState, ns: v.networkState, err: v.error && v.error.code, ct: v.currentTime }; });

  if (!inject) { // 对照：另存页里的倍速按钮是 video.js 渲染的真实 DOM，另存时 1 倍速
    const { b, ctx, page } = await openSaved(browser, { videoB64, inject: false });
    await sleep(1500);
    const v = await savedVideo(page);
    const ui = await rateUi(page);
    check('[对照] 真实 DOM：不注入脚本时按钮停在另存时的「倍速」、菜单勾着 1.0x', v.rate === 1 && sameUi(ui, UI('倍速', '1')), JSON.stringify(v) + ' ' + JSON.stringify(ui));
    check('[对照] 全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
    return;
  }

  { // ① 另存时的状态：两节都已完成，默认设置
    const { b, ctx, page } = await openSaved(browser, { videoB64 });
    await savedPlaying(page);
    await waitPanel(page, '课程已全部完成');
    const v = await savedVideo(page);
    check('真实 DOM：已学完的课程上倍速 1.5x / 静音 / 自动播放照常生效', v.rate === 1.5 && v.muted === true && v.paused === false && v.rs >= 3 && !v.err, JSON.stringify(v));
    check('真实 DOM：播放器按钮同步显示 1.5x，菜单勾选从 1.0x 移到 1.5x', sameUi(await rateUi(page), UI('1.5x', '1.5')), JSON.stringify(await rateUi(page)));
    check('真实 DOM：加载瞬间播放器是 NETWORK_NO_SOURCE，不会被误判成出错而刷新（video.js 外层容器还带着 vjs-error-display 类）', b.loads.length === 1 && v.ns !== 3 && v.ct > 0, `加载次数=${b.loads.length} ` + JSON.stringify(v));
    await clickMenu(page, '诊断信息');
    await page.waitForFunction(() => window.__gm.clipboard.length > 10, null, { timeout: 5000 });
    const diag = JSON.parse(await page.evaluate(() => window.__gm.clipboard));
    check('诊断信息：章节目录 2 节（均已完成）+ 播放器实际状态（含界面倍速）', Array.isArray(diag.章节) && diag.章节.length === 2 && diag.章节.every((x) => x.includes('[已完成]')) && diag.播放器.倍速 === 1.5 && diag.播放器.界面倍速 === '1.5x' && diag.播放器.静音 === true, JSON.stringify(diag.章节) + ' ' + JSON.stringify(diag.播放器));
    check('诊断信息：钩子全部装上、引擎状态与最近日志齐全，不含 token 类字段', Object.values(diag.钩子).every(Boolean) && diag.引擎.自动学习已结束 === true && diag.最近日志.some((l) => l.includes('自动学习结束')) && /GM垫片/.test(diag.环境) && !/auth_key|access_token|Bearer/i.test(JSON.stringify(diag)), JSON.stringify(diag.钩子) + ' ' + JSON.stringify(diag.最近日志.slice(-2)));
    await clickMenu(page, '倍速 1x');
    await page.waitForFunction(() => document.querySelector('.player-content video').playbackRate === 1, null, { timeout: 6000 });
    const ui1 = await rateUi(page);
    check('真实 DOM：菜单改回 1x → 按钮显示「倍速」，勾选移回 1.0x', sameUi(ui1, UI('倍速', '1')), JSON.stringify(ui1));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 第二节改成"学习中"：未学完的课
    const { b, ctx, page } = await openSaved(browser, { unfinished: true, videoB64 });
    await savedPlaying(page);
    const txt = await panelText(page);
    const v = await savedVideo(page);
    check('真实 DOM：未学完的课按设置播放当前节', v.rate === 1.5 && v.muted === true && v.paused === false && b.loads.length === 1 && txt.includes('自动学习中') && txt.includes('2/2') && txt.includes('第二节'), JSON.stringify(v) + ' ' + txt);
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 关闭「跳过已完成章节」：另存状态下不判定结束
    const { b, ctx, page } = await openSaved(browser, { settings: { skipFinished: false }, videoB64 });
    await savedPlaying(page);
    const txt = await panelText(page);
    check('真实 DOM：开关关时已学完的课不判定结束', txt.includes('自动学习中') && !txt.includes('课程已全部完成') && b.loads.length === 1, txt);
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ④ 播放器没有可用的源（播完后被站点重置的静止状态）：倍速 / 静音照样设上，且不刷新
    const { b, ctx, page } = await openSaved(browser, { resting: true });
    await waitPanel(page, '课程已全部完成');
    await sleep(9500); // 越过 NETWORK_NO_SOURCE 的判定时长：已学完的课程不为它刷新
    const v = await savedVideo(page);
    check('真实 DOM：播放器无源（NETWORK_NO_SOURCE）时倍速 / 静音仍然设上，已学完的课程不刷新页面', v.rate === 1.5 && v.muted === true && v.ns === 3 && b.loads.length === 1 && (await panelText(page)).includes('课程已全部完成'), `加载次数=${b.loads.length} ` + JSON.stringify(v));
    check('真实 DOM：无源的播放器按钮同样显示 1.5x', sameUi(await rateUi(page), UI('1.5x', '1.5')), JSON.stringify(await rateUi(page)));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

/* ================= S16（可选）真实另存目录页：面板计数与建出的队列，对照测试里独立算出的结果 ================= */
// references/catalog-course.saved.html（课程）、catalog-topic.saved.html（课程专题）是从线上另存的目录页。
// 同样去掉站点脚本后注入本脚本：面板上的"未完成 / 选修 / 需手动处理"计数、点「开始学习」后建出的队列，
// 都和测试里按 DOM 独立算一遍的结果比对。URL 格式取自 study-*.js 的 beginStudy：
//   课程 → #/study/course/detail/subject-course/<resourceId>/6/<专题id>   子专题 → #/study/subject/detail/to-subject/<resourceId>/<专题id>
const catalogSaved = {
  course: path.join(root, 'references', 'catalog-course.saved.html'),
  topic: path.join(root, 'references', 'catalog-topic.saved.html'),
};
const CAT_SID = '11111111-1111-4111-8111-111111111111'; // 目录页自身的专题 id（另存时 hash 已丢失，这里随便指定一个）

// 不依赖本脚本的实现，直接按 DOM 算一遍
const catalogExpected = (page) => page.evaluate((sid) => {
  const ORIGIN = 'https://wangda.chinamobile.com/';
  const items = [];
  let moduleTitle = '';
  document.querySelectorAll('.title-state, a[data-resource-id][data-section-type]').forEach((el) => {
    if (el.classList.contains('title-state')) { moduleTitle = el.textContent.trim(); return; }
    if (!/studyBtns?-/.test(el.id || '')) return;
    const type = Number(el.getAttribute('data-section-type'));
    const rid = el.getAttribute('data-resource-id');
    if (!rid) return;
    const row = el.closest('.course-item');
    const status = (row.querySelector('.study-status, .class-type') || {}).textContent || '';
    const li = el.closest('li'); // 课程版式：一个 li 就是一个条目；专题版式：li 是整个模块
    const scope = li && li.querySelectorAll('a[data-resource-id]').length === 1 ? li : row;
    const titleEl = scope.querySelector('.title[title], .title [title]');
    items.push({ type, rid, title: ((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || '').trim(), done: /已完成/.test(status) && !/未完成/.test(status), elective: /选修|选学/.test(moduleTitle) });
  });
  const auto = (it) => it.type === 10 || it.type === 16;
  const need = items.filter((it) => !it.done && auto(it) && !it.elective);
  const elective = items.filter((it) => !it.done && auto(it) && it.elective);
  const manual = items.filter((it) => !it.done && !auto(it));
  const urlOf = (it) => ORIGIN + (it.type === 16 ? `#/study/subject/detail/to-subject/${it.rid}/${sid}` : `#/study/course/detail/subject-course/${it.rid}/6/${sid}`);
  return {
    total: items.length,
    line: `未完成必修 ${need.length} 项${elective.length ? ` · 选修 ${elective.length} 项` : ''}${manual.length ? ` · 考试/外链 ${manual.length} 项需手动处理` : ''}`,
    // 必修已全部学完时，脚本默认勾选「包含选修模块」，队列就是未完成的选修
    queue: (need.length ? need : elective).map((it) => ({ kind: it.type === 16 ? 'subject' : 'course', rid: it.rid, title: it.title, url: urlOf(it) })),
  };
}, CAT_SID);

async function openCatalogSaved(browser, file, flip = []) {
  const b = bag();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (r) => (r.request().isNavigationRequest() && !r.request().frame().parentFrame()
    ? r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(file, 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') })
    : r.abort()));
  // flip：把指定序号（按 .course-item 顺序）的条目状态改成"未开始"，模拟没学完的目录
  const feed = `if (window.top === window) document.addEventListener('DOMContentLoaded', function () {
    var rows = document.querySelectorAll('.course-item');
    [${flip.join(',')}].forEach(function (i) { var st = rows[i] && rows[i].querySelector('.study-status, .class-type'); if (st) st.textContent = '未开始'; });
  }, true);`;
  await ctx.addInitScript(feed + gmShim + userjs);
  const page = await open(ctx, b, `#/study/subject/detail/${CAT_SID}`);
  return { b, ctx, page };
}

async function s16(browser) {
  const cases = [
    { name: '课程页', file: catalogSaved.course, flip: [] },
    { name: '课程专题页', file: catalogSaved.topic, flip: [0, 5, 12] },
  ];
  for (const c of cases) {
    if (!existsSync(c.file)) { console.log(`  （${path.basename(c.file)} 不存在，跳过）`); continue; }
    const { b, ctx, page } = await openCatalogSaved(browser, c.file, c.flip);
    const want = await catalogExpected(page);
    await waitPanel(page, '自动学习：', 15000);
    const txt = await panelText(page);
    check(`真实 DOM ${c.name}：识别全部 ${want.total} 个条目，面板计数与独立计算一致`, txt.includes(want.line) && want.total > 0, txt + '  ‖期望  ' + want.line);
    await clickAct(page, 'start');
    const stored = await page.waitForFunction(() => JSON.parse(localStorage.getItem('gm:studyQueue') || 'null'), null, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => null);
    const got = (stored && stored.items || []).map((it) => ({ kind: it.kind, rid: it.rid, title: it.title, url: it.url }));
    check(`真实 DOM ${c.name}：队列与独立计算一致（${want.queue.length} 项，课程 / 子专题的 URL 格式正确）`, JSON.stringify(got) === JSON.stringify(want.queue), JSON.stringify(got.map((x) => x.kind + ':' + x.title)) + '  ‖期望  ' + JSON.stringify(want.queue.map((x) => x.kind + ':' + x.title)));
    check(`真实 DOM ${c.name}：全程无未捕获异常`, b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

/* ================= S17（可选）真实另存考试页：复制按钮与复制结果 ================= */
// references/exam.saved.html 是从线上另存的考试页（30 道单选题）。去掉站点脚本后注入本脚本。
const examSavedPath = path.join(root, 'references', 'exam.saved.html');
async function s17(browser) {
  if (!existsSync(examSavedPath)) { console.log('  （references/exam.saved.html 不存在，跳过）'); return; }
  const b = bag();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (r) => (r.request().isNavigationRequest() && !r.request().frame().parentFrame()
    ? r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(examSavedPath, 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') })
    : r.abort()));
  await ctx.addInitScript(gmShim + userjs);
  const page = await open(ctx, b, '#/exam/exam/answer-paper/8f0c3f3e-0000-4000-8000-000000000001');
  await page.waitForFunction(() => document.querySelectorAll('.wdh-copy').length >= document.querySelectorAll('.question-type-item').length, null, { timeout: 8000 });
  await sleep(300);
  const st = await page.evaluate(() => ({
    items: document.querySelectorAll('.question-type-item').length,
    topBtns: document.querySelectorAll('.question-type-item > .wdh-copy').length,
    insideBox: document.querySelectorAll('.choise .wdh-copy').length,
    all: (document.querySelector('#wdh-ui').shadowRoot.querySelector('#copyall') || {}).textContent || '',
    stem: document.querySelector('.question-type-item .question').textContent.replace(/\s+/g, ' ').trim().replace(/^(\d+)\s*([、.．])\s*/, '$1$2').slice(0, 30), // 与脚本一致：题号后的空白去掉
  }));
  check(`真实 DOM 考试页：${st.items} 道题每题一个复制按钮（挂在题目条目上，不混进题目节点）`, st.items > 0 && st.topBtns === st.items && st.insideBox === 0 && st.all === `📋 复制全部（${st.items} 题）`, JSON.stringify(st));
  await page.evaluate(() => document.querySelector('.question-type-item > .wdh-copy').click());
  await sleep(150);
  const one = await page.evaluate(() => window.__gm.clipboard);
  const lines = one.split('\n');
  check('单题复制：题干 + 逐行选项，不含"复制"等按钮文字', lines.length >= 3 && one.includes(st.stem) && lines.slice(1).every((l) => /^[A-Z]/.test(l)) && !one.includes('复制'), JSON.stringify(one.slice(0, 120)));
  await page.evaluate(() => document.querySelector('#wdh-ui').shadowRoot.querySelector('#copyall').click());
  await sleep(150);
  const all = await page.evaluate(() => window.__gm.clipboard);
  check('复制全部：每题一块、空行分隔，首块与单题复制一致', all.split('\n\n').length === st.items && all.startsWith(one), `块数=${all.split('\n\n').length}`);
  check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
  await ctx.close();
}

/* ================= S18 剪贴板的三条路径 + 诊断信息对话框 ================= */
// 背景：v1.1.0 在真机上「复制诊断信息」粘贴出来是空的——菜单触发的复制只走了 GM_setClipboard，它没有回执，
// 焦点在扩展弹窗里时会静默失败。这里把几种环境分别模拟出来。
async function s18(browser) {
  const readClip = (page) => page.evaluate(() => window.__gm.clipboard);
  const diagBox = (page) => page.evaluate(() => { const h = document.querySelector('#wdh-ui'); const d = h && h.shadowRoot.querySelector('.diag'); return d ? { text: d.querySelector('textarea').value, buttons: Array.from(d.querySelectorAll('button')).map((b) => b.textContent) } : null; });
  const diagShown = (page, timeout = 5000) => page.waitForFunction(() => { const h = document.querySelector('#wdh-ui'); return !!h && !!h.shadowRoot.querySelector('.diag'); }, null, { timeout });
  const diagBtn = (page, act) => page.evaluate((a) => { const d = document.querySelector('#wdh-ui').shadowRoot.querySelector('.diag'); const b = d && d.querySelector(`button[data-act="${a}"]`); if (!b) throw new Error('no button ' + a); b.click(); }, act);
  const courseUrl = `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`;

  { // ① 页面剪贴板 API 不可用、GM_setClipboard 可用：落到 GM，并把内容显示在对话框里
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    const page = await open(ctx, b, courseUrl);
    await sleep(800);
    await clickMenu(page, '诊断信息');
    await diagShown(page);
    const box = await diagBox(page);
    const clip = await readClip(page);
    let parsed = null; try { parsed = JSON.parse(clip); } catch (e) { /* ignore */ }
    check(`菜单「诊断信息」：GM_setClipboard 可用时写进剪贴板，内容是完整的 JSON（版本 ${VERSION}）`, !!parsed && parsed.版本 === VERSION && parsed.路由 === 'course' && box.text === clip, String(clip).slice(0, 80));
    check('对话框显示同一份内容，带「保存为文件」「复制」「关闭」', !!box && box.buttons.join('|') === '保存为文件|复制|关闭', JSON.stringify(box));
    // 页面内点「复制」：文档有焦点 + 页面剪贴板 API 可用 → 明确成功
    await page.evaluate(() => { window.__gm.clipboard = ''; window.__gm.allowClipboard = true; });
    await diagBtn(page, 'copy');
    await page.waitForFunction(() => document.querySelector('#wdh-ui').shadowRoot.querySelector('.diag button[data-act="copy"]').textContent === '✓ 已复制', null, { timeout: 5000 });
    check('对话框里的「复制」：走页面剪贴板 API，明确成功', (await readClip(page)) === box.text);
    await diagBtn(page, 'close');
    check('「关闭」收起对话框', (await diagBox(page)) === null);
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 真机反馈的环境：GM_setClipboard 静默失败，但页面有焦点、页面剪贴板 API 可用
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    const page = await open(ctx, b, courseUrl);
    await page.evaluate(() => { window.__gm.gmBroken = true; window.__gm.allowClipboard = true; });
    await sleep(600);
    await clickMenu(page, '诊断信息');
    await page.waitForFunction(() => window.__gm.clipboard.length > 10, null, { timeout: 5000 });
    const clip = await readClip(page);
    check('GM_setClipboard 静默失败时：菜单「诊断信息」改走页面剪贴板 API，照样写进剪贴板', clip.includes(`"版本": "${VERSION}"`) && (await diagBox(page)) !== null, clip.slice(0, 60));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 前两条都走不到（GM 坏、页面 API 拒绝）：真实浏览器里的 execCommand('copy') 兜底
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    await ctx.grantPermissions(['clipboard-read'], { origin: ORIGIN }); // 只为了读回真实剪贴板做验证
    const page = await open(ctx, b, '#/exam/exam/answer-paper/test?whetherContinue=true');
    await page.evaluate(() => { window.__gm.gmBroken = true; });
    await page.waitForFunction(() => document.querySelectorAll('.question-type-item > .wdh-copy').length === 8, null, { timeout: 8000 });
    await sleep(1200);
    await page.locator('.question-type-item > .wdh-copy').first().click(); // 可信点击：execCommand('copy') 需要用户手势
    await page.waitForTimeout(300);
    const real = await page.evaluate(() => navigator.clipboard.readText());
    check('GM 与页面剪贴板 API 都不可用时：考试页「复制」靠 execCommand 写进真实系统剪贴板', /1、/.test(real) && /\nA\./.test(real), JSON.stringify(real.slice(0, 70)));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ④ 保存为文件 + Esc 关闭
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, acceptDownloads: true });
    const page = await open(ctx, b, courseUrl);
    await sleep(600);
    await clickMenu(page, '诊断信息');
    await diagShown(page);
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), diagBtn(page, 'save')]);
    const text = readFileSync(await download.path(), 'utf8');
    check('「保存为文件」：下载出 wangda-helper-diag-日期.json，内容就是诊断信息', /^wangda-helper-diag-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()) && JSON.parse(text).版本 === VERSION, download.suggestedFilename());
    await page.keyboard.press('Escape');
    await sleep(200);
    check('按 Esc 收起对话框', (await diagBox(page)) === null);
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

/* ================= S19 「全部完成后循环播放」开关 ================= */
async function s19(browser) {
  const playing = (page, timeout = 10000) => page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout });
  const videoState = (page) => page.evaluate(() => { const v = document.querySelector('video'); return { rate: v.playbackRate, muted: v.muted, paused: v.paused, ct: v.currentTime, sec: Number(v.closest('[data-dynamic-key]').getAttribute('data-dynamic-key').slice(-1)), opens: window.__site.opens.length }; });
  { // ① 两节都已完成的课程：播完一节切下一节，到末尾绕回
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, seed: { [ID.cA]: [true, true] }, settings: { cycleAll: true } });
    const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cA}/6/${SID}`);
    await playing(page);
    await sleep(1500);
    const txt = await panelText(page);
    check('开关开：已学完的课程不判定结束，面板显示「循环播放中」', txt.includes('循环播放中') && !txt.includes('课程已全部完成'), txt);
    // 每节 3 秒（1.5x 下 2 秒）播完，已是最后一节时站点不会切，由脚本等 8 秒后切：两轮约 20 秒
    await page.waitForFunction(() => window.__site.opens.length >= 3, null, { timeout: 45000, polling: 300 });
    await playing(page); // 刚切过去时播放器是新的：等脚本把倍速 / 静音设上并开始播放
    const st = await videoState(page);
    check('播完自动切到下一节，到末尾绕回第一节（已切 2 次），倍速 / 静音照常', st.opens >= 3 && st.rate === 1.5 && st.muted === true, JSON.stringify(st));
    check('开关开：全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 只有一节的课程：播完从头重播
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, seed: { [ID.cC]: [true] }, settings: { cycleAll: true } });
    const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cC}/6/${SID}`);
    await playing(page);
    await page.waitForFunction(() => { const v = document.querySelector('video'); return v.ended; }, null, { timeout: 10000 });
    await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && !v.ended && v.currentTime < 2; }, null, { timeout: 15000, polling: 200 });
    const st = await videoState(page);
    check('只有一节：播完 8 秒后从头重播', st.opens === 1 && st.paused === false && st.ct < 2, JSON.stringify(st));
    check('单节重播：全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 队列模式下循环播放无效：队列要能学完、回到目录
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, seed: SEED, settings: { cycleAll: true } });
    const page = await open(ctx, b, `#/study/subject/detail/${ID.subjCourse}`);
    await waitPanel(page, '自动学习：', 15000);
    await clickAct(page, 'start');
    await waitQueueDone(page, '#/study/subject/detail/' + ID.subjCourse, 90000);
    check('队列模式下循环播放不生效：课程学完照常推进，队列结束后回到目录', true);
    check('队列 + 循环开关：全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

/* ================= S20 播放器界面上的倍速显示 ================= */
// 背景：倍速保护把引擎设定的 ratechange 对播放器隐身，video.js 挂在这个事件上的标签 / 菜单勾选就不会更新——
// 1.2.0 及之前实际按 1.5x 播放时，按钮上仍显示「倍速」（推断：1.2.0 时用户误以为"倍速没生效"就是看到了它）。现在由脚本照 video.js 的写法同步。
async function s20(browser, inject) {
  const playing = (page) => page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 10000 });
  const rateIs = (page, r, timeout = 6000) => page.waitForFunction((x) => { const v = document.querySelector('video'); return v && v.playbackRate === x; }, r, { timeout, polling: 100 });
  const videoRate = (page) => page.evaluate(() => document.querySelector('video').playbackRate);
  const url = `#/study/course/detail/subject-course/${ID.cL}/6/${SID}`;

  if (!inject) { // 对照：复刻页的播放器界面本身跟着 ratechange 走（与 video.js 一致），断言实验组才有意义
    const b = bag();
    const ctx = await newCtx(browser, { inject: false });
    const page = await open(ctx, b, url);
    await sleep(600);
    const ui0 = await rateUi(page);
    check('[对照] 不注入脚本：播放器 1 倍速，按钮显示「倍速」、菜单勾着 1.0x', (await videoRate(page)) === 1 && sameUi(ui0, UI('倍速', '1')), JSON.stringify(ui0));
    await page.evaluate(() => { document.querySelector('video').playbackRate = 2; }); // 模拟脚本从外部设倍速：事件照常传给播放器
    await sleep(600);
    const ui1 = await rateUi(page);
    check('[对照] 不注入脚本：外部设的 2x 被站点回退成基准 1.5x，按钮随之显示 1.5x', (await videoRate(page)) === 1.5 && sameUi(ui1, UI('1.5x', '1.5')), JSON.stringify(ui1));
    const pick = await pickAndSample(page, 2, 1.2); // 复刻页的 ratechange 异步派发：点完等一拍再读按钮
    check('[对照] 不注入脚本：在站点菜单里选 1.2x 生效，按钮显示 1.2x 并勾选', sameUi(pick.ui, UI('1.2x', '1.2')), JSON.stringify(pick));
    check('[对照] 全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
    return;
  }

  { // ① 默认 1.5x：显示同步；在站点菜单里手动选的倍速 2 秒内被改回，显示跟着回来
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    const page = await open(ctx, b, url);
    await playing(page);
    await rateIs(page, 1.5);
    const ui0 = await rateUi(page);
    check('默认 1.5x：播放器按钮显示 1.5x，菜单勾选移到 1.5x', sameUi(ui0, UI('1.5x', '1.5')), JSON.stringify(ui0));
    const mid = await pickAndSample(page, 2, 1.2);
    check('在站点菜单里选 1.2x：先如实显示 1.2x（此刻实际就是 1.2x）', mid.rate === 1.2 && sameUi(mid.ui, UI('1.2x', '1.2')), JSON.stringify(mid));
    await rateIs(page, 1.5);
    const ui2 = await rateUi(page);
    check('脚本按油猴菜单的设置改回 1.5x，按钮与勾选同步回来', sameUi(ui2, UI('1.5x', '1.5')), JSON.stringify(ui2));
    const twice = await pickTwice(page);
    check('引擎改回之前马上在站点菜单里选 1.5x（与脚本设置相同）：这次事件同样被隐身，显示立刻跟上', sameUi(twice.a.ui, UI('1.2x', '1.2')) && twice.b.rate === 1.5 && sameUi(twice.b.ui, UI('1.5x', '1.5')), JSON.stringify(twice));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ② 油猴菜单改倍速：1x →「倍速」+ 勾 1.0x；2x → 2x 且一项都不勾
    const b = bag();
    const ctx = await newCtx(browser, { inject: true });
    const page = await open(ctx, b, url);
    await playing(page);
    await rateIs(page, 1.5);
    await clickMenu(page, '倍速 1x');
    await rateIs(page, 1);
    const ui1 = await rateUi(page);
    check('菜单选 1x：按钮显示「倍速」（站点的写法），菜单勾 1.0x', sameUi(ui1, UI('倍速', '1')), JSON.stringify(ui1));
    await clickMenu(page, '倍速 2x');
    await rateIs(page, 2);
    const ui2 = await rateUi(page);
    check('菜单选 2x：按钮显示 2x，站点菜单里没有 2x 所以一项都不勾', sameUi(ui2, UI('2x')), JSON.stringify(ui2));
    const mid = await pickAndSample(page, 3, 1);
    check('在站点菜单里选 1.0x：先如实显示「倍速」并勾 1.0x', mid.rate === 1 && sameUi(mid.ui, UI('倍速', '1')), JSON.stringify(mid));
    await rateIs(page, 2);
    const ui3 = await rateUi(page);
    check('随后被改回 2x，按钮同步回 2x', (await videoRate(page)) === 2 && sameUi(ui3, UI('2x')), JSON.stringify(ui3));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ③ 切到下一节后播放器是新的 DOM（标签重新从「倍速」开始）：新播放器的显示同样同步
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, settings: { playbackRate: 2 } });
    const page = await open(ctx, b, `#/study/course/detail/subject-course/${ID.cA}/6/${SID}`);
    await playing(page);
    await rateIs(page, 2);
    await page.waitForFunction(() => window.__site.opens.length >= 2, null, { timeout: 20000, polling: 200 }); // 第 1 节播完 → 站点切到第 2 节
    await playing(page);
    const ui = await rateUi(page);
    check('切到下一节：新播放器的按钮同样显示 2x', (await videoRate(page)) === 2 && sameUi(ui, UI('2x')), JSON.stringify(ui));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
  { // ④ 自动播放关闭：不替用户播放，显示同样同步成设置的倍速
    const b = bag();
    const ctx = await newCtx(browser, { inject: true, settings: { autoPlay: false } });
    const page = await open(ctx, b, url);
    await sleep(3000);
    const st = await page.evaluate(() => { const v = document.querySelector('video'); return { rate: v.playbackRate, paused: v.paused }; });
    const ui = await rateUi(page);
    check('自动播放关闭：按钮显示 1.5x（视频没在播）', st.rate === 1.5 && st.paused === true && sameUi(ui, UI('1.5x', '1.5')), JSON.stringify(st) + ' ' + JSON.stringify(ui));
    check('全程无未捕获异常', b.errors.length === 0, b.errors.join(' | '));
    await ctx.close();
  }
}

const SCENARIOS = { s1, s2, s3, s4, s5, s6, s7, s7b, s8, s9, s10, s11, s11b, s12, s13, s14, s15, s16, s17, s18, s19, s20 };
const filter = process.argv[2] || '';
const browser = await chromium.launch();
try {
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (filter && !name.startsWith(filter)) continue;
    console.log(`\n========== ${name} ==========`);
    if (name === 's1' || name === 's3' || name === 's6' || name === 's7' || name === 's8' || name === 's11' || name === 's15' || name === 's20') await fn(browser, false);
    await fn(browser, true);
  }
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  console.log('失败项：\n' + failed.map((r) => '  - ' + r.name + (r.detail ? '  — ' + r.detail : '')).join('\n'));
  process.exitCode = 1;
}
