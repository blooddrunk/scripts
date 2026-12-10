// ==UserScript==
// @name         网大助手 (Wangda Helper)
// @namespace    jelinenaro/wangda-helper
// @version      1.2.1
// @description  中国移动网上人才发展中心（网大）辅助：课程/专题自动连播（跨页面队列、断点续学、卡死自愈、自动点"继续学习"、已完成章节自动跳过）、倍速/静音对已学完的课程同样生效、考试全题型一键复制（含判断题）、解除 DevTools 禁用与"停靠 DevTools 记切屏"、恢复右键/复制/选中。由 course-present.js 与 exam-present.js 合并重构而来。
// @author       jelinenaro
// @match        *://wangda.chinamobile.com/*
// @match        *://*.hq.cmcc/*
// @match        *://bigdata.10086.cn/*
// @match        *://*.10085.cn/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_notification
// @grant        GM_setClipboard
// @grant        GM_info
// @license      MIT
// ==/UserScript==

/*
 * 设计说明
 *
 * 依据：2026-12-08 另存到本地的 4 个页面（课程详情 / 课程 / 课程专题 / 考试）及其 _files 里的
 * 前端 bundle 做静态分析得出的结论，尚未在在线站点上逐项实测；站点改版后选择器与签名需重新核对。
 *
 * 页面类型（hash 路由）
 *   课程详情  #/study/course/detail/subject-course/<资源id>/6/<专题id>   章节目录 dl.required + 播放器
 *   课程/专题 #/study/subject/detail/<id>、…/to-subject/<子专题id>/<父id>  同一个模块、同一个路由，
 *             区别只在目录条目类型：课程(10) / 子专题(16) / 考试(9) / 外链(3) …
 *
 * 1. DevTools 禁用：课程详情页与考试页都调用 disable-devtool（detectors 0/1/3/4/5/6/7）。
 *    - 检测循环 = window.setInterval(回调, interval)，回调源码引用库的公开开关 isSuspend；
 *      桌面 Chrome 上启用的检测器（DefineId/DateToString/FuncToString/Performance）全靠
 *      "DevTools 打开时 console 渲染对象"来判定，每轮还会 console.clear()。
 *    - 命中后的反应：课程详情页 window.open("about:blank","_self")（页面变白）；考试页回调
 *      closeWindow——在本次快照的 bundle 里它是空函数，实际影响只是控制台被清屏。
 *    → 掐断检测循环 + 拦截 about:blank 自跳转 + console.clear 失效，三层相互独立。
 * 2. 切屏计数（考试页，isAllowSwitch=1 时）
 *    - window 上的 blur 监听 → lowerSwitchTimes，超出次数强制交卷；
 *    - watchPluginWindowOpen：outerWidth-innerWidth>240 或比基线宽 160 以上（停靠 DevTools /
 *      弹出插件窗）同样记切屏，且进入页面时会同步执行一次。
 *    → 只吞窗口级 blur/focusout；outerWidth/outerHeight 跟随 inner 尺寸。
 * 3. 禁复制/右键/选中（考试页）：<html> 上的 oncopy/oncut/onpaste/oncontextmenu（题目区个别元素
 *    还带内联 oncopy 属性）、disable-devtool 的 contextmenu 捕获监听、
 *    body.answer-paper-wrapper-anti-cheating 的 user-select:none、F12 / Ctrl+Shift+I/J 的 preventDefault。
 *    → 捕获期拦截 + CSS 提权。快捷键只拦"浏览器自身快捷键"，站点播放器的空格/方向键不受影响。
 * 4. 课程播放：video 播完站点自己会 nextSection；ratechange 里非基准倍速会被回退（3x 除外）；
 *    连续学习一段时间会弹"是否继续"并暂停视频（时长取"防跳课"规则的 pauseTime，无规则时为 1 小时，
 *    鼠标移动会重新计时；#keep-on-learn 继续并续播）；文档课件站点自带自动滚动，到底后停留 ≥11s 自动下一节。
 *    沿用旧脚本默认静音自动播放；菜单里可关闭"静音播放"——被浏览器自动播放策略拒绝时退回静音。
 *    播放器按钮上的倍速显示（「倍速」/ 1.5x 与菜单里的勾选）是 video.js 在 ratechange 里更新的：引擎把那次事件
 *    对播放器隐身之后，由 syncRateUi 照它的写法把显示同步成实际倍速。
 * 5. 章节状态：dl.required 的 dd 里 <span> 为"已完成"。旧脚本：当前课件已完成 → 视频在播就拖到结尾、
 *    不在播就点下一个 dl；全部完成时发通知并留在页面（此后倍速 / 静音也不再执行）。
 *    本脚本默认同样"已完成就切到下一个未完成章节"（菜单可关，关掉后只在播完后才切换）；课程全部完成、
 *    或找不到章节目录时不再切节，但引擎不停——倍速 / 静音 / 续播照常生效。
 *    菜单「全部完成后循环播放」打开后，全部已完成的课程按顺序一节节播下去、到末尾绕回（队列模式下无效）。
 * 6. 剪贴板：优先 navigator.clipboard.writeText（有明确回执），其次 GM_setClipboard（无回执，从油猴菜单触发时
 *    在个别环境下静默失败），最后 execCommand('copy')。诊断信息同时显示在页面对话框里，不依赖剪贴板。
 *
 * 对站点的写入：除播放控制外，applyRate 会把所选倍速写进站点自己的 localStorage 键
 * cache-doubling-speed（站点用它记忆倍速），并同步播放器界面上的倍速显示（只改显示）。不构造、不修改发给服务端的
 * 任何学习进度数据。
 */

(function () {
  'use strict';

  /* ================= 0. 环境 ================= */

  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const DOC = W.document;
  const HOST = String(location.hostname || '');
  const IS_WANGDA = /(^|\.)wangda\.chinamobile\.com$/.test(HOST);
  const IS_TOP = (() => { try { return W.top === W.self; } catch (e) { return false; } })();
  const VERSION = '1.2.1';

  // 原生引用抢救：必须在任何覆盖之前
  const NAT = {
    fnToString: Function.prototype.toString,
    add: W.EventTarget && W.EventTarget.prototype && W.EventTarget.prototype.addEventListener,
    setInterval: W.setInterval,
    setTimeout: W.setTimeout,
  };

  function later(fn, ms) { try { return NAT.setTimeout.call(W, fn, ms); } catch (e) { return setTimeout(fn, ms); } }
  function every(fn, ms) { try { return NAT.setInterval.call(W, fn, ms); } catch (e) { return setInterval(fn, ms); } }
  function on(target, type, fn, opts) {
    try { if (NAT.add) return NAT.add.call(target, type, fn, opts); } catch (e) { /* 跨世界包装失败时退回沙箱注册 */ }
    try { target.addEventListener(type, fn, opts); } catch (e) { /* ignore */ }
  }
  function protoGetter(obj, name) {
    let o = obj;
    while (o) {
      const d = Object.getOwnPropertyDescriptor(o, name);
      if (d && d.get) return d.get;
      o = Object.getPrototypeOf(o);
    }
    return null;
  }
  function routeKind() {
    const h = String(location.hash || '');
    if (/^#\/study\/course\/detail\//.test(h)) return 'course';
    if (/^#\/study\/subject\/detail\//.test(h)) return 'catalog';
    if (/^#\/study\/errors\//.test(h)) return 'studyError';
    if (/^#\/exam\//.test(h)) return 'exam';
    return 'other';
  }
  function normUrl(u) {
    const s = String(u || '');
    const i = s.indexOf('#');
    const base = i < 0 ? s : s.slice(0, i);
    const hash = i < 0 ? '' : s.slice(i + 1).split('?')[0];
    return base + '#' + hash;
  }
  function absUrl(hashUrl) { try { return new URL(hashUrl, location.href).href; } catch (e) { return hashUrl; } }
  function subjectId() {
    const m = String(location.hash || '').match(/#\/study\/subject\/detail\/(?:to-subject\/)?([0-9A-Za-z-]+)/);
    return m ? m[1] : '';
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (t) => { const n = Number(t); if (!isFinite(n) || n < 0) return '--:--'; const m = Math.floor(n / 60); const s = Math.floor(n % 60); return `${m}:${String(s).padStart(2, '0')}`; };

  /* ================= 1. 存储 / 设置 ================= */

  const store = {
    get(key, dft) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(key);
          if (v !== undefined) return v;
        }
      } catch (e) { /* ignore */ }
      try {
        const raw = W.localStorage.getItem('wdh:' + key);
        return raw == null ? dft : JSON.parse(raw);
      } catch (e) { return dft; }
    },
    set(key, val) {
      try { if (typeof GM_setValue === 'function') { GM_setValue(key, val); return; } } catch (e) { /* ignore */ }
      try { W.localStorage.setItem('wdh:' + key, JSON.stringify(val)); } catch (e) { /* ignore */ }
    },
    del(key) {
      try { if (typeof GM_deleteValue === 'function') GM_deleteValue(key); } catch (e) { /* ignore */ }
      try { W.localStorage.removeItem('wdh:' + key); } catch (e) { /* ignore */ }
    },
  };

  const RATES = [1, 1.5, 2, 3];
  const PDF_MINUTES = [2, 3, 4, 5];
  // 沿用旧脚本的键名与默认值
  const cfg = {
    autoPlay: store.get('autoPlay', true) !== false,
    rate: RATES.includes(Number(store.get('playbackRate', 1.5))) ? Number(store.get('playbackRate', 1.5)) : 1.5,
    muted: store.get('muted', true) !== false, // 沿用旧脚本：静音自动播放（不受浏览器自动播放策略限制）
    skipFinished: store.get('skipFinished', true) !== false, // 沿用旧脚本：当前课件已完成就自动切到下一个未完成的
    cycle: store.get('cycleAll', false) === true, // 全部小节都已完成之后：关 = 停在本节只按设置播放；开 = 按顺序循环播放
    pdfMinutes: PDF_MINUTES.includes(Number(store.get('pdfDuration', 3))) ? Number(store.get('pdfDuration', 3)) : 3,
    notify: store.get('notificationEnabled', true) !== false,
    devtoolGuard: store.get('devtoolGuard', true) !== false,
    copyButtons: store.get('copyButtons', true) !== false,
    debug: store.get('debug', false) === true,
  };

  // 最近日志无论调试开关是否打开都留一份（供菜单「复制诊断信息」使用）
  const LOG_RING = [];
  const dbg = (...a) => {
    try {
      const line = a.map((x) => (x instanceof Error ? String((x && x.message) || x) : typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })())).join(' ');
      LOG_RING.push(`${new Date().toTimeString().slice(0, 8)} ${line}`);
      if (LOG_RING.length > 60) LOG_RING.shift();
    } catch (e) { /* ignore */ }
    if (cfg.debug) { try { console.debug('[网大助手]', ...a); } catch (e) { /* ignore */ } }
  };

  const STATS = { devtoolLoop: 0, blankNav: 0, consoleClear: 0, hotkey: 0, blur: 0, clip: 0 };
  const bump = (k) => { STATS[k] = (STATS[k] || 0) + 1; };
  // 各项钩子是否真的装进了页面的 window（诊断信息里用来区分"站点改版"和"浏览器不让改写页面主世界"）
  const HOOKS = { setInterval: false, setTimeout: false, open: false, consoleClear: false, size: false };
  const markHook = (name, obj, key, want) => { try { HOOKS[name] = obj[key] === want; } catch (e) { HOOKS[name] = false; } };
  try { W.__WDH__ = { version: VERSION, stats: STATS, cfg }; } catch (e) { /* ignore */ }

  /* ================= 2. 通用防护层（document-start，先于站点脚本） ================= */

  const state = { rateGuard: false }; // 课程引擎运行时才保护倍速

  (function devtoolGuard() {
    if (!cfg.devtoolGuard) return;

    // ① 掐断检测循环：回调源码里出现 disable-devtool 的公开开关 isSuspend 即判定
    const verdict = new WeakMap();
    function isDetectorLoop(fn) {
      try {
        if (typeof fn === 'function') {
          if (verdict.has(fn)) return verdict.get(fn);
          const hit = /\bisSuspend\b/.test(NAT.fnToString.call(fn));
          verdict.set(fn, hit);
          return hit;
        }
        if (typeof fn === 'string') return /\bisSuspend\b/.test(fn);
      } catch (e) { /* ignore */ }
      return false;
    }
    ['setInterval', 'setTimeout'].forEach((name) => {
      const raw = NAT[name];
      if (typeof raw !== 'function') return;
      const hooked = function (fn) {
        if (isDetectorLoop(fn)) {
          if (!STATS.devtoolLoop) { try { later(refreshMenu, 0); } catch (e) { /* ignore */ } }
          bump('devtoolLoop');
          dbg('已拦截 disable-devtool 检测循环');
          return -1;
        }
        return raw.apply(this, arguments);
      };
      try { Object.defineProperty(W, name, { value: hooked, writable: true, configurable: true }); markHook(name, W, name, hooked); } catch (e) { dbg(name + ' hook 失败', e); }
    });

    // ② 命中后的反应之一：window.open("about:blank","_self") 让页面变白
    const rawOpen = W.open;
    if (typeof rawOpen === 'function') {
      const openHooked = function (url, target) {
        const u = String(url == null ? '' : url).trim();
        const t = String(target == null ? '' : target).trim().toLowerCase();
        if (/^about:blank$/i.test(u) && (!t || t === '_self' || t === '_top' || t === '_parent')) {
          bump('blankNav');
          dbg('已拦截 about:blank 自跳转');
          return null;
        }
        return rawOpen.apply(this, arguments);
      };
      try { Object.defineProperty(W, 'open', { value: openHooked, writable: true, configurable: true }); markHook('open', W, 'open', openHooked); } catch (e) { /* ignore */ }
    }

    // ③ 检测循环每轮 console.clear()：让清屏失效（库在初始化时取走 console.clear 的引用，故必须先行替换）
    try {
      const clearNoop = function () { bump('consoleClear'); };
      Object.defineProperty(W.console, 'clear', { value: clearNoop, writable: true, configurable: true });
      markHook('consoleClear', W.console, 'clear', clearNoop);
    } catch (e) { /* ignore */ }
  })();

  // 快捷键：只对站点隐藏"浏览器自身快捷键"（F12/Ctrl+Shift+I…/Ctrl+C…），站点无从 preventDefault；
  // 非 wangda 主机沿用旧 exam-present.js 的一刀切（未做逆向，保守处理）
  const PROTECT_KEYS = new Set(['c', 'x', 'v', 'a', 's', 'p', 'u', 'r', 'f']);
  const PROTECT_FKEYS = [[123, 'f12'], [116, 'f5'], [114, 'f3']];
  // 以 e.key 为准，key 为空时退回 keyCode（库屏蔽 F12 读的就是 keyCode/which；个别内嵌内核/输入法中间态下 key 为空）
  function keyName(e) {
    const k = String(e.key || '').toLowerCase();
    if (k) return k;
    const code = e.keyCode || e.which || 0;
    if (code >= 65 && code <= 90) return String.fromCharCode(code + 32);
    const f = PROTECT_FKEYS.find((x) => x[0] === code);
    return f ? f[1] : '';
  }
  function isProtectedKey(e) {
    const k = keyName(e);
    const ctrl = e.ctrlKey || e.metaKey;
    if (k === 'f12' || k === 'f5' || k === 'f3') return true;
    if (ctrl && !e.altKey && !e.shiftKey && PROTECT_KEYS.has(k)) return true;
    if (ctrl && e.shiftKey && (k === 'i' || k === 'j' || k === 'c')) return true;
    if (e.metaKey && e.altKey && (k === 'i' || k === 'j' || k === 'c' || k === 'u')) return true;
    return false;
  }
  on(W, 'keydown', function (e) {
    if (IS_WANGDA && !isProtectedKey(e)) return;
    bump('hotkey');
    e.stopImmediatePropagation();
  }, true);

  // 失焦切屏：只吞窗口级 blur/focusout（target 为 window/document/html/body），输入框自身的失焦校验照常
  function isWindowBlur(e) {
    const t = e.target;
    return t === W || t === DOC || t === DOC.documentElement || t === DOC.body || (!!t && t === t.self);
  }
  ['blur', 'focusout'].forEach((type) => on(W, type, function (e) {
    if (IS_WANGDA && !isWindowBlur(e)) return;
    bump('blur');
    e.stopImmediatePropagation();
  }, true));

  // 复制/剪切/粘贴/右键：站点在 <html> 上的内联 oncopy 等与 disable-devtool 的 contextmenu 捕获监听都收不到事件
  ['copy', 'cut', 'paste', 'contextmenu'].forEach((type) => on(W, type, function (e) {
    bump('clip');
    e.stopImmediatePropagation();
  }, true));

  // 窗口尺寸伪装：考试页用 outerWidth-innerWidth>240 判定"停靠 DevTools/弹出插件窗"并记切屏。
  // 定义为不可配置，保证与其它改写 outer 尺寸的脚本同时安装时本脚本的取值胜出（两处检查都依赖差值）。
  if (IS_WANGDA) {
    try {
      const innerW = protoGetter(W, 'innerWidth');
      const innerH = protoGetter(W, 'innerHeight');
      if (innerW && innerH) {
        Object.defineProperty(W, 'outerWidth', { get() { return innerW.call(W); }, configurable: false });
        Object.defineProperty(W, 'outerHeight', { get() { return innerH.call(W); }, configurable: false });
        HOOKS.size = W.outerWidth === W.innerWidth && W.outerHeight === W.innerHeight;
      }
    } catch (e) { dbg('窗口尺寸伪装失败', e); }
  }

  // 倍速保护：引擎设定的倍速触发的 ratechange 不再传给站点播放器（其 ratechange 处理器会把非基准倍速回退）。
  // 隐身的是所有"速率 == 设置倍速"的 ratechange（例如用户在站点菜单里选了同一个倍速），而 video.js 靠这个事件更新
  // 按钮上的倍速显示——所以隐身的同时替它同步一次，显示不会停在旧值上等到引擎的下一个周期
  on(DOC, 'ratechange', function (e) {
    if (!state.rateGuard) return;
    const t = e.target;
    if (!t || (t.tagName !== 'VIDEO' && t.tagName !== 'AUDIO') || Math.abs(t.playbackRate - cfg.rate) >= 0.01) return;
    e.stopPropagation();
    try { if (course.active && !course.frozen) course.syncRateUi(t); } catch (err) { dbg('同步播放器倍速显示失败', err); }
  }, true);

  // 媒体事件 → 引擎即时响应（后台标签页定时器会被节流，事件不受影响）
  on(DOC, 'ended', mediaWake, true);
  on(DOC, 'playing', mediaWake, true);
  on(DOC, 'pause', mediaWake, true);
  on(DOC, 'error', mediaWake, true);
  let mediaTimer = 0;
  function mediaWake(e) {
    const t = e.target;
    if (!t || (t.tagName !== 'VIDEO' && t.tagName !== 'AUDIO')) return;
    if (mediaTimer) return;
    mediaTimer = later(() => { mediaTimer = 0; course.tick(); }, 400);
  }

  const STYLE_ID = 'wdh-style';
  const PAGE_CSS = 'body.answer-paper-wrapper-anti-cheating,body.answer-paper-wrapper-anti-cheating *{-webkit-user-select:text !important;user-select:text !important;-webkit-touch-callout:default !important}';
  function injectPageCss() {
    try {
      if (DOC.getElementById(STYLE_ID)) return;
      const st = DOC.createElement('style');
      st.id = STYLE_ID;
      st.textContent = PAGE_CSS;
      (DOC.head || DOC.documentElement).appendChild(st);
    } catch (e) { /* ignore */ }
  }

  /* ================= 3. 轻量 UI（Shadow DOM，不依赖外部 CDN） ================= */

  const UI_CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}',
    '#toasts{position:fixed;right:16px;bottom:76px;display:flex;flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;z-index:3}',
    '.toast{max-width:380px;padding:9px 14px;border-radius:8px;background:rgba(24,24,32,.93);color:#fff;font-size:13px;line-height:1.5;box-shadow:0 4px 16px rgba(0,0,0,.3);transition:opacity .35s,transform .35s}',
    '.toast.ok{border-left:3px solid #35c46a}.toast.warn{border-left:3px solid #f5a623}.toast.err{border-left:3px solid #e5484d}',
    '.toast.out{opacity:0;transform:translateY(6px)}',
    '#panel{position:fixed;left:16px;bottom:16px;max-width:440px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.97);color:#1f2430;font-size:13px;line-height:1.55;box-shadow:0 4px 20px rgba(0,0,0,.2);pointer-events:auto;z-index:2}',
    '#panel .t{font-weight:600;margin-bottom:2px}',
    '#panel .x{color:#4a5160}',
    '#panel .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}',
    '#panel label{display:flex;align-items:center;gap:5px;cursor:pointer}',
    '#copyall{position:fixed;right:16px;bottom:16px;pointer-events:auto;z-index:2}',
    '.ask{position:fixed;inset:0;background:rgba(0,0,0,.35);pointer-events:auto;z-index:4}',
    '.ask .box{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);width:min(92vw,420px);padding:18px 20px;border-radius:12px;background:#fff;color:#1f2430;font-size:14px;line-height:1.6;box-shadow:0 10px 40px rgba(0,0,0,.3)}',
    '.ask .t{font-size:16px;font-weight:600;margin-bottom:6px}.ask .x{color:#4a5160}',
    '.ask .row{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}',
    'button{font:inherit;font-size:13px;cursor:pointer;border:1px solid #cdd2dc;background:#fff;color:#1f2430;border-radius:6px;padding:4px 12px}',
    'button:hover{border-color:#2470f0;color:#2470f0}',
    'button.primary{background:#2470f0;border-color:#2470f0;color:#fff}button.primary:hover{background:#1b5fd6;color:#fff}',
    'button.danger:hover{border-color:#e5484d;color:#e5484d}',
    '.diag{position:fixed;inset:0;background:rgba(0,0,0,.35);pointer-events:auto;z-index:5;display:flex;align-items:center;justify-content:center}',
    '.diag .box{width:min(94vw,760px);height:min(86vh,620px);padding:16px 18px;border-radius:12px;background:#fff;color:#1f2430;box-shadow:0 10px 40px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:8px}',
    '.diag .t{font-size:16px;font-weight:600}.diag .x{color:#4a5160;font-size:12px}',
    '.diag textarea{flex:1;resize:none;font:12px/1.5 ui-monospace,Consolas,"Courier New",monospace;border:1px solid #cdd2dc;border-radius:6px;padding:8px;color:#1f2430;background:#fff;user-select:text;-webkit-user-select:text}',
    '.diag .row{display:flex;justify-content:flex-end;gap:8px}',
  ].join('\n');

  const ui = {
    root: null,
    actions: {},
    panelEl: null,
    copyAllEl: null,
    // 面板上复选框的当前状态：以 DOM 为准（默认勾上的值不经过 change 事件，缓存的 ui.checked 里没有）
    checkedValue() {
      try { const box = this.panelEl && this.panelEl.querySelector('[data-role=check]'); return !!(box && box.checked); } catch (e) { return false; }
    },
    ensure() {
      if (this.root && this.root.host.isConnected) return this.root;
      const host = DOC.createElement('div');
      host.id = 'wdh-ui';
      host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
      (DOC.body || DOC.documentElement).appendChild(host);
      this.root = host.attachShadow({ mode: 'open' });
      const st = DOC.createElement('style');
      st.textContent = UI_CSS;
      this.root.appendChild(st);
      return this.root;
    },
    on(act, fn) { this.actions[act] = fn; },
    toast(msg, kind = 'info', ms = 3200) {
      if (!IS_TOP) return;
      dbg('[toast]', kind, msg);
      try {
        const r = this.ensure();
        let box = r.querySelector('#toasts');
        if (!box) { box = DOC.createElement('div'); box.id = 'toasts'; r.appendChild(box); }
        const el = DOC.createElement('div');
        el.className = 'toast ' + kind;
        el.textContent = msg;
        box.appendChild(el);
        while (box.children.length > 5) box.firstChild.remove();
        later(() => { el.classList.add('out'); later(() => el.remove(), 400); }, ms);
      } catch (e) { /* ignore */ }
    },
    // 常驻面板（左下角）：model = { title, lines: [..], check: { label, value } | null, buttons: [{ act, label, primary, danger }] }
    panel(model) {
      if (!IS_TOP) return;
      try {
        const r = this.ensure();
        if (!model) { if (this.panelEl) this.panelEl.remove(); this.panelEl = null; return; }
        if (!this.panelEl) {
          this.panelEl = DOC.createElement('div');
          this.panelEl.id = 'panel';
          this.panelEl.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('[data-act]');
            if (b && this.actions[b.getAttribute('data-act')]) this.actions[b.getAttribute('data-act')]();
          });
          this.panelEl.addEventListener('change', (e) => {
            if (e.target.matches && e.target.matches('[data-role=check]')) this.checked = e.target.checked;
          });
          r.appendChild(this.panelEl);
        }
        const m = model;
        const html = [
          `<div class="t">${esc(m.title)}</div>`,
          ...m.lines.map((l) => `<div class="x">${esc(l)}</div>`),
          m.check ? `<label><input type="checkbox" data-role="check"${m.check.value ? ' checked' : ''}>${esc(m.check.label)}</label>` : '',
          `<div class="row">${m.buttons.map((b) => `<button data-act="${esc(b.act)}"${b.primary ? ' class="primary"' : ''}${b.danger ? ' class="danger"' : ''}>${esc(b.label)}</button>`).join('')}</div>`,
        ].join('');
        if (this.panelEl.innerHTML !== html) this.panelEl.innerHTML = html;
      } catch (e) { dbg('panel 渲染失败', e); }
    },
    copyAll(label, shown) {
      if (!IS_TOP) return;
      try {
        if (!shown) { if (this.copyAllEl) this.copyAllEl.remove(); this.copyAllEl = null; return; } // 隐藏时不创建 UI 宿主
        const r = this.ensure();
        if (!this.copyAllEl) {
          this.copyAllEl = DOC.createElement('button');
          this.copyAllEl.id = 'copyall';
          this.copyAllEl.addEventListener('click', () => exam.copyAll());
          r.appendChild(this.copyAllEl);
        }
        if (this.copyAllEl.textContent !== label) this.copyAllEl.textContent = label;
      } catch (e) { /* ignore */ }
    },
    // 诊断信息对话框：内容直接显示在页面上，页内「复制」按钮走文档有焦点的可靠路径，最差也能在文本框里全选复制
    diagEl: null,
    showDiag(text) {
      if (!IS_TOP) return;
      try {
        const r = this.ensure();
        this.closeDiag();
        const box = DOC.createElement('div');
        box.className = 'diag';
        box.innerHTML = `<div class="box"><div class="t">网大助手 v${VERSION} · 诊断信息</div><div class="x">整段发给维护者即可。不含 token / Cookie 等账号数据。文本框已全选，直接 Ctrl+C 也可以。</div><textarea readonly spellcheck="false"></textarea><div class="row"><button data-act="save">保存为文件</button><button data-act="copy" class="primary">复制</button><button data-act="close">关闭</button></div></div>`;
        const ta = box.querySelector('textarea');
        ta.value = text;
        const close = () => this.closeDiag();
        box.addEventListener('click', async (e) => {
          const b = e.target.closest('button[data-act]');
          if (b) {
            const act = b.getAttribute('data-act');
            if (act === 'close') return close();
            if (act === 'save') { b.textContent = downloadText(`wangda-helper-diag-${new Date().toISOString().slice(0, 10)}.json`, text) ? '已保存' : '保存失败'; return; }
            const ok = await copyText(text);
            b.textContent = ok === true ? '✓ 已复制' : ok === 'gm' ? '已尝试写入，请粘贴确认' : '失败：请在文本框里 Ctrl+A、Ctrl+C';
            return;
          }
          if (e.target === box) close(); // 点遮罩关闭
        });
        box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
        r.appendChild(box);
        this.diagEl = box;
        ta.focus();
        ta.select();
      } catch (e) { dbg('诊断对话框渲染失败', e); }
    },
    closeDiag() {
      if (this.diagEl) { try { this.diagEl.remove(); } catch (e) { /* ignore */ } }
      this.diagEl = null;
    },
    clear() {
      if (!this.root) return;
      try { this.root.host.remove(); } catch (e) { /* ignore */ }
      this.root = null;
      this.panelEl = null;
      this.copyAllEl = null;
      this.diagEl = null;
    },
  };

  function notify(title, text) {
    if (!cfg.notify || !IS_TOP) return;
    try {
      if (typeof GM_notification === 'function') GM_notification({ title, text, timeout: 6000, onclick: () => { try { W.focus(); } catch (e) { /* ignore */ } } });
    } catch (e) { /* ignore */ }
  }

  // 写剪贴板，按可靠程度依次尝试：
  //   ① 文档有焦点时用 navigator.clipboard.writeText——成功与否有明确回执（旧 exam-present.js 用的就是它）
  //   ② GM_setClipboard——油猴自己的实现，没有回执，从油猴菜单触发（焦点在扩展弹窗里）时个别环境下会静默失败
  //   ③ 临时 textarea + execCommand('copy')——老办法，同样需要文档有焦点
  // 返回 true = ①或③明确成功；'gm' = 只走了②，无法确认；false = 都没成
  async function copyText(text) {
    text = String(text);
    const focused = () => { try { return !!DOC.hasFocus(); } catch (e) { return false; } };
    if (focused()) {
      try { await W.navigator.clipboard.writeText(text); return true; } catch (e) { dbg('navigator.clipboard.writeText 失败', e); }
    }
    let viaGm = false;
    try { if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); viaGm = true; } } catch (e) { dbg('GM_setClipboard 失败', e); }
    if (focused()) {
      const ta = DOC.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;user-select:text;-webkit-user-select:text';
      (DOC.body || DOC.documentElement).appendChild(ta);
      let ok = false;
      try { ta.select(); ok = DOC.execCommand('copy'); } catch (e) { dbg('execCommand copy 失败', e); }
      ta.remove();
      if (ok) return true;
    }
    return viaGm ? 'gm' : false;
  }
  // 从油猴菜单触发时焦点在扩展弹窗里：等文档重新拿到焦点（最多等一小会儿）再写，让①有机会生效
  function copyTextWhenFocused(text, waitMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      let timer = 0;
      const go = () => { if (done) return; if (timer) { W.clearTimeout(timer); timer = 0; } copyText(text).then(finish, () => finish(false)); };
      try { if (DOC.hasFocus()) return go(); } catch (e) { /* ignore */ }
      timer = later(go, waitMs || 1200); // 等不到焦点也照常尝试（会落到②）
      on(W, 'focus', go, { once: true });
    });
  }
  function downloadText(name, text) {
    try {
      const B = W.Blob || Blob;
      const U = W.URL || URL;
      const url = U.createObjectURL(new B([text], { type: 'application/json;charset=utf-8' }));
      const a = DOC.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      (DOC.body || DOC.documentElement).appendChild(a);
      a.click();
      later(() => { a.remove(); try { U.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 4000);
      return true;
    } catch (e) { dbg('保存文件失败', e); return false; }
  }

  /* ================= 4. 自动学习队列（跨页面持久化） ================= */

  const QUEUE_KEY = 'studyQueue';
  const TYPE_COURSE = 10;
  const TYPE_SUBJECT = 16;
  const LOCK_NAME = 'wangda-helper:study-queue';

  // 只改 hash 的跳转不会触发整页加载；统一"改地址 + 重载"，让每个条目都从干净的文档状态开始
  function navigate(url) {
    try {
      const target = new URL(url, location.href);
      if (target.origin === location.origin && target.pathname === location.pathname && target.search === location.search) {
        W.history.replaceState(null, '', target.href);
        location.reload();
      } else {
        location.assign(target.href);
      }
    } catch (e) { location.href = url; }
  }

  const queue = {
    data: null,
    held: false,
    load() {
      const q = store.get(QUEUE_KEY, null);
      return q && q.v === 1 && Array.isArray(q.items) ? q : null;
    },
    save() { if (this.data) store.set(QUEUE_KEY, this.data); },
    drop() {
      this.data = null;
      store.del(QUEUE_KEY);
      refreshMenu();
    },
    current(q = this.data) { return q ? q.items[q.index] || null : null; },
    // 队列同一时刻只允许一个标签页推进（Web Locks：标签页关闭/崩溃时浏览器自动释放）
    own() {
      return new Promise((resolve) => {
        if (this.held) return resolve(true);
        const locks = W.navigator && W.navigator.locks;
        if (!locks || typeof locks.request !== 'function') return resolve(true);
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; resolve(v); } };
        try {
          locks.request(LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, (lock) => {
            if (!lock) return undefined;
            this.held = true;
            done(true);
            return new Promise(() => {}); // 持有到页面卸载
          }).then(() => done(false), () => done(true));
        } catch (e) { done(true); }
      });
    },
    build(root, items, includeElective) {
      this.data = {
        v: 1,
        state: 'running',
        root: { url: normUrl(location.href), title: root.title },
        includeElective: !!includeElective,
        items: [],
        index: -1,
        createdAt: Date.now(),
      };
      this.push(items);
      this.save();
      refreshMenu();
      this.advance();
    },
    // 去重防止循环展开：子专题按资源 id（其 URL 带父专题 id，同一个子专题挂在不同父专题下 URL 不同）；
    // 课程按 URL（课程 URL 带专题 id，同一门课挂在两个专题下时站点很可能按"专题 × 课程"分别记进度，各走一遍）
    push(items) {
      const q = this.data;
      const dup = (it) => q.items.some((x) => (it.kind === 'subject' && x.kind === 'subject' ? x.rid === it.rid : x.url === it.url));
      const add = items
        .filter((it) => !dup(it))
        .map((it) => ({ kind: it.kind, rid: it.rid, url: it.url, title: it.title, status: 'pending', tries: 0 }));
      q.items.splice(q.index + 1, 0, ...add);
      return add.length;
    },
    advance() {
      const q = this.data;
      if (!q || q.state !== 'running') return;
      let item = null;
      while (q.index + 1 < q.items.length) {
        q.index++;
        if (q.items[q.index].status === 'pending' || q.items[q.index].status === 'retry') { item = q.items[q.index]; break; }
      }
      if (!item) return this.finish();
      item.status = 'active';
      item.startedAt = Date.now();
      this.save();
      const courses = q.items.filter((x) => x.kind === 'course');
      if (item.kind === 'subject') toast(`展开子专题：${item.title}`, 'info', 2200);
      else toast(`即将开始（${courses.findIndex((x) => x === item) + 1}/${courses.length}）：${item.title}`, 'info', 2600);
      later(() => navigate(item.url), 1500);
    },
    // 当前条目是子专题：把它的未完成子条目插到自己后面，再继续推进
    expand(item, info) {
      const kids = pickItems(info.items, this.data.includeElective);
      this.push(kids);
      item.status = kids.length ? 'expanded' : 'done';
      this.save();
      this.advance();
    },
    onCourseDone(result) {
      const q = this.data;
      const item = this.current(q);
      // 不在队列里：只有本页真的推过播放（不是打开时就已经全部学完）才发完成通知
      if (!q || q.state !== 'running' || !item || item.kind !== 'course' || item.url !== result.url) {
        if (!result.left.length && result.played) notify('网大助手', `课程已完成：${result.title}`);
        return;
      }
      item.left = result.left;
      if (result.left.length && result.total > 0 && item.tries < 1) {
        item.tries++;
        item.status = 'retry';
        this.save();
        toast('本课程有章节没完成，30 秒后自动重试一次', 'warn', 5000);
        later(() => navigate(item.url), 30000);
        return;
      }
      // 找不到章节目录（total 为 0）不算完成
      item.status = result.left.length || !result.total ? 'failed' : 'done';
      this.save();
      this.advance();
    },
    finish() {
      const q = this.data;
      if (!q) return;
      const courses = q.items.filter((x) => x.kind === 'course');
      const failed = courses.filter((x) => x.status !== 'done');
      q.state = 'returning';
      q.summary = { total: courses.length, failed: failed.map((x) => x.title) };
      this.save();
      if (failed.length) notify('自动学习结束（有未完成）', `未完成 ${failed.length} 个：${failed.map((x) => x.title).join('、')}`);
      else notify('自动学习结束', `${courses.length} 个课程全部完成`);
      if (normUrl(location.href) === q.root.url) later(() => this.report(), 800);
      else later(() => navigate(q.root.url), 1500);
    },
    async report() {
      const q = this.data;
      if (!q) return;
      await waitCatalog();
      const info = scanCatalog();
      const left = info.items.filter((it) => !it.done);
      const text = left.length ? `目录中仍有 ${left.length} 个未完成条目` : '目录条目已全部完成';
      toast(`自动学习结束：${q.summary.total} 个课程，未完成 ${q.summary.failed.length} 个；${text}`, left.length ? 'warn' : 'ok', 9000);
      this.drop();
      showCatalogCard(scanCatalog(), null);
    },
    abort(reason) {
      if (!this.data) this.data = this.load();
      if (!this.data) return;
      const done = this.data.items.filter((x) => x.status === 'done').length;
      toast(`已停止自动学习（已完成 ${done} 个）${reason ? '：' + reason : ''}`, 'warn', 5000);
      this.drop();
      if (routeKind() === 'catalog') showCatalogCard(scanCatalog(), null);
      else if (routeKind() === 'course' && course.active) { course.stop(); course.start({ inQueue: false }); }
    },
  };

  const isAv = (media) => !!media && (media.kind === 'video' || media.kind === 'audio');
  // 媒体元素所在的播放器根节点（另存页里 video 与 .vjs-control-bar 同在 .video-js 容器内）；找不到时退到整个文档
  const playerOf = (el) => (el && el.closest ? el.closest('.video-js') || el.closest('.player-content') : null) || DOC;
  // 播放器界面上显示的倍速（按钮上的「倍速」/ 1.5x）；页面上没有倍速按钮时为 null
  const rateUiText = (el) => {
    const label = playerOf(el).querySelector('.vjs-playback-rate .vjs-playback-rate-value');
    return label ? label.textContent : null;
  };

  function pickItems(items, includeElective) {
    return items.filter((it) => !it.done && (it.type === TYPE_COURSE || it.type === TYPE_SUBJECT) && (includeElective || !it.elective));
  }

  /* ================= 5. 课程详情页引擎 ================= */

  const TICK_MS = 2000;
  const EMPTY_LIMIT_MS = 90000;  // 章节目录一直不出现
  const NO_MEDIA_MS = 60000;     // 当前章节一直没有播放器
  const SWITCH_WAIT_MS = 12000;  // 点击切换后等待章节变化
  const ENDED_WAIT_MS = 8000;    // 播完后给站点自动下一节留的时间
  const STUCK_MS = 45000;        // 播放位置不动
  const NO_SOURCE_MS = 8000;     // NETWORK_NO_SOURCE 持续这么久才算真的没有可播放的源
  const MAX_RELOADS = 2;         // 同一章节最多刷新重试次数（按章节持久化，刷新后不清零）

  const course = {
    active: false,
    paused: false,
    inQueue: false,
    done: false, // 不再切换章节（课程已完成 / 无法继续）；倍速、静音、续播照常生效
    doneReason: '',
    frozen: false, // 等待刷新重试期间不做任何动作
    played: false, // 本页里脚本是否推过播放：打开时就已经全部学完的课程不发完成通知
    curKey: '',
    curSince: 0,
    endedAt: 0,
    stuckAt: 0,
    lastPos: -1,
    playFails: 0,
    mutedFallback: false,
    noSourceSince: 0,
    switching: false,
    switchAt: 0,
    nextFails: 0,
    emptyTicks: 0,
    timer: 0,
    mo: null,
    firstShown: false,

    start(opts) {
      if (this.active) return;
      this.active = true;
      this.done = false;
      this.doneReason = '';
      this.frozen = false;
      this.played = false;
      this.noSourceSince = 0;
      this.paused = !cfg.autoPlay;
      this.inQueue = !!(opts && opts.inQueue);
      this.firstShown = false;
      state.rateGuard = true;
      dbg('课程引擎启动', normUrl(location.href), `自动播放=${cfg.autoPlay} 倍速=${cfg.rate} 静音=${cfg.muted} 跳过已完成=${cfg.skipFinished}${this.inQueue ? ' 队列模式' : ''}`);
      ui.on('toggle', () => { this.paused = !this.paused; dbg(`脚本已${this.paused ? '暂停' : '继续'}`); this.tick(); });
      ui.on('skip', () => { this.switching = false; this.nextFails = 0; this.goNext('手动跳过'); });
      ui.on('next', () => this.nextSeq());
      ui.on('queueStop', () => queue.abort('手动停止'));
      this.timer = every(() => this.tick(), TICK_MS);
      this.tick();
    },
    stop() {
      if (!this.active) return;
      this.active = false;
      this.frozen = false;
      state.rateGuard = false;
      if (this.timer) { W.clearInterval(this.timer); this.timer = 0; }
      if (this.mo) { this.mo.disconnect(); this.mo = null; }
      this.untagTitle();
      ui.panel(null);
    },
    sections() {
      const box = DOC.querySelector('.chapter-list');
      if (!box) return [];
      let dls = box.querySelectorAll('dl.required');
      if (!dls.length) dls = box.querySelectorAll('dl[data-sectiontype]');
      const out = [];
      dls.forEach((dl, i) => {
        const dd = dl.querySelector('dd');
        const ddText = dd ? dd.textContent : '';
        const titleEl = dl.querySelector('dt .qcontent') || dl.querySelector('dt');
        const id = dl.id || '';
        const m = id.match(/show-sections(.+)$/);
        out.push({
          el: dl,
          i,
          key: (m && m[1]) || dl.getAttribute('data-resourceid') || id || String(i),
          title: ((titleEl && titleEl.getAttribute('title')) || (titleEl && titleEl.textContent) || '').trim(),
          finished: /已完成/.test(ddText) && !/未完成/.test(ddText),
        });
      });
      return out;
    },
    current(secs) {
      let cur = null;
      secs.forEach((s) => { if (!cur && s.el.classList.contains('focus')) cur = s; });
      if (cur) return cur;
      const keyEl = DOC.querySelector('.player-content [data-dynamic-key]');
      const key = keyEl ? keyEl.getAttribute('data-dynamic-key') : '';
      cur = secs.find((s) => s.key === key);
      return cur || secs[0];
    },
    // 播放器优先在 .player-content 里找（旧脚本是全页面找 video）；里面没有任何媒体时才退到全页面
    media() {
      const scope = DOC.querySelector('.player-content');
      const pickIn = (root) => {
        if (!root) return null;
        const pick = (sel, kind) => { const el = root.querySelector(sel); return el ? { kind, el } : null; };
        return pick('video', 'video') || pick('audio', 'audio') || pick('.viewerContainer', 'pdf') || pick('.img-box img', 'image');
      };
      return pickIn(scope) || (scope ? pickIn(DOC) : null);
    },
    enter(cur, secs) {
      this.curKey = cur.key;
      this.curSince = Date.now();
      this.endedAt = 0;
      this.stuckAt = 0;
      this.lastPos = -1;
      this.playFails = 0;
      this.noSourceSince = 0;
      this.switching = false;
      this.nextFails = 0;
      dbg(`进入章节 ${cur.i + 1}/${secs.length}`, cur.title, cur.finished ? '（站点标记为已完成）' : '');
      // 马上要被跳过的已完成章节不提示
      if (!this.firstShown && !(cfg.skipFinished && cur.finished)) { this.firstShown = true; toast(`开始学习 ${cur.i + 1}/${secs.length}：${cur.title}`); }
    },
    tick() {
      if (!this.active || this.frozen) return;
      const secs = this.sections();
      const cur = secs.length ? this.current(secs) : null;
      const media = this.media();
      this.autoContinue();
      // 队列在别处被放弃（油猴菜单在其他标签页/页面点击）
      if (this.inQueue && queue.data && !queue.load()) {
        queue.data = null;
        this.inQueue = false;
        toast('自动学习队列已取消，本页继续单独播放', 'warn', 5000);
      }
      if (!this.paused) this.step(secs, cur, media);
      // 自动播放关闭时脚本不替用户播放、不切节，但倍速 / 静音设置仍然作用于用户自己播放的视频
      else if (isAv(media)) this.applyRate(media.el);
      // 面板放在动作之后渲染：显示的是本轮设置生效后的播放器实际值
      this.render(secs, cur, media);
    },
    // 每个周期要做的事：推进章节 + 播放控制（step 里的 return 只是结束本轮）
    step(secs, cur, media) {
      if (cur && cur.key !== this.curKey) this.enter(cur, secs);
      if (this.switching && Date.now() - this.switchAt > SWITCH_WAIT_MS) this.switching = false;
      const elapsed = Date.now() - this.curSince;

      // 不切换章节的两种情形：没有章节目录、自动学习已结束。倍速 / 静音 / 续播照常生效
      if (!cur || this.done) {
        if (media) this.playOnly(media);
        if (!cur) {
          this.emptyTicks++;
          if (!this.done && this.emptyTicks * TICK_MS >= EMPTY_LIMIT_MS) this.finish('章节目录未加载');
        }
        return;
      }
      this.emptyTicks = 0;

      if (!media) {
        if (elapsed > NO_MEDIA_MS) this.goNext('本章节没有可播放内容');
        return;
      }
      const el = media.el;

      if (media.kind === 'video' || media.kind === 'audio') {
        this.applyRate(el);
        // 全部已完成且开了循环播放：当成普通课程按顺序播，播完再切下一节（已经没有未完成的章节可跳）
        const cycle = this.cycling(secs);
        // 旧脚本的"课件已完成就自动下一个"；菜单里可以关掉，关掉后只在播完后才切换
        if (!cycle && cfg.skipFinished && cur.finished) return this.goNext('本章节已完成');
        const broken = this.isBroken(el);
        // 已完成的章节不值得为它刷新重试
        if (broken && !cur.finished) return this.recover('播放出错');
        if (el.ended) {
          // 站点自己在 ended 里提交并跳下一节；等它一会儿，没动静再自己点
          if (!this.endedAt) this.endedAt = Date.now();
          else if (Date.now() - this.endedAt > ENDED_WAIT_MS) this.goNext('播放结束');
          return;
        }
        if (!broken) this.play(el);
        return;
      }

      // 文档 / 图片
      if (media.kind === 'pdf') { try { el.scrollTop = el.scrollHeight - 5; } catch (e) { /* ignore */ } }
      if (!this.cycling(secs) && cfg.skipFinished && cur.finished) return this.goNext('文档已完成');
      if (elapsed > cfg.pdfMinutes * 60000) this.goNext('文档停留时间已到');
    },
    // 不切换章节时的播放控制（课程已结束 / 没有章节目录）：倍速、静音照常，续播，播完不自动重播，不为报错刷新
    playOnly(media) {
      if (!isAv(media)) return;
      this.applyRate(media.el);
      if (this.isBroken(media.el)) return;
      this.play(media.el, true);
    },
    // 续播 + 卡死检测；gentle 时不做卡死刷新
    play(el, gentle) {
      if (!el.paused) this.played = true;
      if (el.paused && !el.ended) this.tryPlay(el);
      if (!gentle) this.watchStuck(el);
    },
    applyRate(el) {
      try {
        if (cfg.muted) el.muted = true;
        if (Math.abs(el.playbackRate - cfg.rate) > 0.01) el.playbackRate = cfg.rate;
      } catch (e) { dbg('设置倍速/静音失败', e); }
      try { if (W.localStorage.getItem('cache-doubling-speed') !== String(cfg.rate)) W.localStorage.setItem('cache-doubling-speed', String(cfg.rate)); } catch (e) { /* ignore */ }
      try { this.syncRateUi(el); } catch (e) { dbg('同步播放器倍速显示失败', e); }
    },
    // 播放器界面上的倍速显示跟着实际倍速走。video.js 的标签（"1.5x"）和菜单项勾选都挂在 ratechange 上，而引擎设定的
    // 那次事件已被上面的倍速保护对播放器隐身，所以照 video.js 的写法自己更新：标签 = 速率 + "x"（站点把 1 倍速显示成
    // 「倍速」），菜单项按速率勾选（vjs-selected / aria-checked / 读屏文字）。站点菜单里没有的速率（2x / 3x）一项都不勾
    syncRateUi(el) {
      let rate;
      try { rate = el.playbackRate; } catch (e) { return; }
      if (!(rate > 0)) return;
      const text = Math.abs(rate - 1) < 0.01 ? '倍速' : `${rate}x`;
      playerOf(el).querySelectorAll('.vjs-playback-rate').forEach((btn) => {
        const label = btn.querySelector('.vjs-playback-rate-value');
        if (label && label.textContent !== text) label.textContent = text;
        btn.querySelectorAll('.vjs-menu-item').forEach((item) => {
          const on = Math.abs(parseFloat(item.textContent) - rate) < 0.01;
          const want = on ? ', selected' : '';
          if (item.classList.contains('vjs-selected') !== on) item.classList.toggle('vjs-selected', on);
          if (item.getAttribute('aria-checked') !== String(on)) item.setAttribute('aria-checked', String(on));
          const ct = item.querySelector('.vjs-control-text');
          if (ct && ct.textContent !== want) ct.textContent = want;
        });
      });
    },
    // 关闭"静音播放"时按设置原样播放；被浏览器自动播放策略拒绝（页面还没有用户手势）再退回静音，每个页面只退一次。
    // 退回后不再强制静音，用户在播放器上取消静音即可有声。
    tryPlay(el) {
      this.played = true;
      let p;
      try { p = el.play(); } catch (e) { this.playFails++; return; }
      if (p && p.then) {
        p.then(() => { this.playFails = 0; }, (err) => {
          if (!cfg.muted && !el.muted && !this.mutedFallback && err && err.name === 'NotAllowedError') {
            this.mutedFallback = true;
            dbg('有声自动播放被浏览器拒绝，本页退回静音');
            toast('浏览器拦截了有声自动播放，本页先静音播放（想听声音可在播放器上取消静音）', 'warn', 8000);
            el.muted = true;
            this.tryPlay(el);
            return;
          }
          this.playFails++;
          dbg('play() 被拒绝', err);
          if (this.playFails === 3) toast('自动播放被浏览器拦截：请点一下页面任意位置，或在浏览器站点设置里允许"自动播放"', 'warn', 8000);
        });
      }
    },
    watchStuck(el) {
      if (el.paused || el.readyState < 3) return;
      if (el.currentTime !== this.lastPos) { this.lastPos = el.currentTime; this.stuckAt = 0; return; }
      if (!this.stuckAt) this.stuckAt = Date.now();
      else if (Date.now() - this.stuckAt > STUCK_MS) this.recover('播放卡住');
    },
    // 播放器是否真的出错了。el.error 与 video.js 的报错界面是确凿信号；NETWORK_NO_SOURCE(3) 在刚接上视频源、
    // 以及站点播完一节后重置播放器时都会出现（另存的课程页里就是 src=blob:… 且 networkState=3），
    // 必须持续一段时间才算。注意站点自己的外层容器也带 vjs-error-display 类，所以只看子节点里的报错弹层。
    isBroken(el) {
      if (el.error) return true;
      const player = el.closest ? el.closest('.video-js') : null;
      if (player && (player.classList.contains('vjs-error') || player.querySelector('.vjs-error-display:not(.vjs-hidden)'))) return true;
      if (el.networkState === 3) {
        if (!this.noSourceSince) { this.noSourceSince = Date.now(); dbg('播放器暂无可播放的源（NETWORK_NO_SOURCE）'); }
        return Date.now() - this.noSourceSince > NO_SOURCE_MS;
      }
      this.noSourceSince = 0;
      return false;
    },
    recover(reason) {
      let rec = null;
      try { rec = JSON.parse(W.sessionStorage.getItem('wdh:reload') || 'null'); } catch (e) { /* ignore */ }
      if (!rec || rec.key !== this.curKey) rec = { key: this.curKey, n: 0 };
      if (rec.n >= MAX_RELOADS) return this.goNext(`${reason}，重试 ${MAX_RELOADS} 次仍失败`);
      rec.n++;
      try { W.sessionStorage.setItem('wdh:reload', JSON.stringify(rec)); } catch (e) { /* ignore */ }
      toast(`${reason}，3 秒后刷新重试（${rec.n}/${MAX_RELOADS}）`, 'warn', 4000);
      dbg(`${reason}，3 秒后刷新重试（${rec.n}/${MAX_RELOADS}）`);
      this.frozen = true; // 等待刷新期间不再动作
      later(() => location.reload(), 3000);
    },
    // 循环播放只对"全部已完成"的课程有意义；队列模式下无效（队列要能学完才会往下走）
    cycling(secs) { return !!(cfg.cycle && !this.inQueue && secs.length > 0 && secs.every((x) => x.finished)); },
    // 循环播放时的"下一节"：按目录顺序往后走，到末尾绕回第一节；只有一节时从头重播
    cycleNext(secs, reason) {
      if (this.switching) return;
      const cur = this.current(secs);
      const media = this.media();
      if (secs.length === 1) {
        this.endedAt = 0;
        dbg('循环播放：本节重播');
        if (isAv(media)) { try { media.el.currentTime = 0; } catch (e) { /* ignore */ } this.tryPlay(media.el); }
        return;
      }
      const target = secs[((cur ? secs.indexOf(cur) : -1) + 1) % secs.length];
      this.switching = true;
      this.switchAt = Date.now();
      dbg(`循环播放：切到第 ${target.i + 1} 节（${reason}）`);
      toast(`循环播放 → 第 ${target.i + 1}/${secs.length} 节：${target.title}`, 'info', 2500);
      target.el.click();
    },
    // 切到当前章节之后（循环）第一个未完成的章节
    goNext(reason) {
      const secs = this.sections();
      const cur = this.current(secs);
      const rest = secs.filter((s) => !s.finished);
      if (!rest.length) {
        if (this.cycling(secs)) return this.cycleNext(secs, reason);
        return this.finish('全部章节已完成');
      }
      if (this.switching) return; // 上一次点击还没生效
      const from = cur ? secs.indexOf(cur) : -1;
      const order = secs.slice(from + 1).concat(secs.slice(0, Math.max(from, 0))).filter((s) => !s.finished);
      if (!order.length) return this.finish('没有其他未完成章节');
      if (this.nextFails >= order.length * 2) return this.finish('有章节无法切换（可能被锁定或前置章节未完成）');
      const target = order[this.nextFails % order.length];
      this.nextFails++;
      this.switching = true;
      this.switchAt = Date.now();
      dbg('切换章节：', reason, '→', target.title);
      toast(`下一节（${target.i + 1}/${secs.length}）：${target.title}`, 'info', 2500);
      target.el.click();
    },
    // 手动"下一节"：按目录顺序切到下一节，不看完成状态（课程已学完、想接着看时用）
    nextSeq() {
      const secs = this.sections();
      const cur = this.current(secs);
      const from = cur ? secs.indexOf(cur) : -1;
      const target = secs.length ? secs[(from + 1) % secs.length] : null;
      if (!target) return;
      dbg('手动切换到下一节：', target.title);
      this.switching = false;
      target.el.click();
    },
    // 自动学习结束：不再切换章节，但引擎不停——已学完的课程照样按菜单设置倍速 / 静音 / 续播
    finish(reason) {
      if (this.done) return;
      this.done = true;
      this.doneReason = reason;
      const secs = this.sections();
      const left = secs.filter((s) => !s.finished).map((s) => s.title);
      const ok = secs.length > 0 && !left.length;
      dbg('自动学习结束：', reason, `章节数=${secs.length} 未完成=${left.length}`);
      toast(ok ? `课程已全部完成（${reason}）` : `自动学习结束：${reason}${left.length ? `；仍有 ${left.length} 节未完成` : ''}`, ok ? 'ok' : 'warn', 7000);
      const titleEl = DOC.querySelector('.course-side-title-row .text-overflow[title]');
      queue.onCourseDone({
        url: normUrl(location.href),
        title: (titleEl && titleEl.getAttribute('title')) || DOC.title.replace(/^▶️\s*(\[[^\]]*\]\s*)?/, ''),
        total: secs.length,
        left,
        played: this.played,
      });
    },
    // "您已连续学习 N 分钟，是否继续？"：站点弹出时会暂停视频，自动点"继续学习"
    autoContinue() {
      const alertBox = DOC.querySelector('.page-alert');
      if (!alertBox) return;
      if (!this.mo) {
        this.mo = new W.MutationObserver(() => this.autoContinue());
        this.mo.observe(alertBox, { attributes: true, childList: true, subtree: true });
      }
      const shown = W.getComputedStyle(alertBox).display !== 'none';
      if (!shown) { this.continuedAt = 0; return; }
      if (this.paused) return; // 用户暂停了脚本：不替用户决定是否继续
      if (Date.now() - (this.continuedAt || 0) < 10000) return; // 点完到站点收起弹窗之间不重复点
      const btn = alertBox.querySelector('[id$="keep-on-learn"]');
      if (!btn) return;
      this.continuedAt = Date.now();
      dbg('自动点击"继续学习"');
      btn.click();
    },
    // 面板第二行：配置值 vs 播放器实际值，不一致时把实际值标出来（真站点上排查"倍速 / 静音不生效"一眼可见）
    mediaLine(el) {
      const rateBad = Math.abs(el.playbackRate - cfg.rate) > 0.01;
      let sound;
      if (cfg.muted) sound = el.muted ? '静音' : '静音（播放器实际有声）';
      else if (!el.muted) sound = '有声';
      else sound = this.mutedFallback ? '有声→被浏览器拦截，已退回静音' : '有声（播放器实际静音）';
      return `${fmt(el.currentTime)} / ${fmt(el.duration)} · ${cfg.rate}x${rateBad ? `（播放器实际 ${el.playbackRate}x）` : ''} · ${sound}`;
    },
    render(secs, cur, media) {
      const pos = cur ? cur.i + 1 : 0;
      const av = isAv(media) ? media.el : null;
      const doneCount = secs.filter((s) => s.finished).length;
      const complete = secs.length > 0 && doneCount === secs.length;
      let title;
      let line1;
      const running = this.inQueue ? '▶ 自动学习中（队列）' : '▶ 自动学习中';
      if (this.done) {
        title = complete ? '✅ 课程已全部完成' : '⏹ 自动学习已结束';
        line1 = complete ? `${secs.length} 节全部完成，不再切换章节；倍速 / 静音仍按菜单设置生效` : `${this.doneReason}${secs.length ? `；仍有 ${secs.length - doneCount} 节未完成` : ''}`;
      } else if (!cur) {
        title = running;
        line1 = secs.length ? '未找到当前章节' : '未找到章节目录：只按设置播放，不切换章节';
      } else {
        title = cur && this.cycling(secs) ? '🔁 全部已完成，循环播放中' : running;
        line1 = `${pos}/${secs.length} ${cur ? cur.title : ''}`;
      }
      const line2 = this.paused ? `脚本已暂停：不自动播放、不切节；倍速 / 静音设置仍生效${av ? `（${this.mediaLine(av)}）` : ''}`
        : av ? this.mediaLine(av)
          : media ? `${media.kind === 'pdf' ? '文档' : '图片'}课件 · 每节最多停留 ${cfg.pdfMinutes} 分钟`
            : (secs.length ? '等待播放器加载…' : '');
      const lines = [line1];
      if (line2) lines.push(line2);
      if (this.inQueue && queue.current()) lines.push(`队列第 ${queue.data.index + 1}/${queue.data.items.length} 项：${queue.current().title}`);
      const buttons = [{ act: 'toggle', label: this.paused ? '▶ 继续脚本' : '⏸ 暂停脚本' }];
      if (cur && !this.done) buttons.push({ act: 'skip', label: '跳过本节' });
      if (cur && this.done && secs.length > 1) buttons.push({ act: 'next', label: '⏭ 下一节' });
      if (this.inQueue) buttons.push({ act: 'queueStop', label: '停止队列', danger: true });
      ui.panel({ title, lines, check: null, buttons });
      this.tagTitle(this.done ? '' : this.inQueue && queue.current() ? `${queue.data.index + 1}/${queue.data.items.length}` : `${pos}/${secs.length}`);
    },
    tagTitle(tag) {
      const t = String(DOC.title || '');
      const base = t.replace(/^▶️\s*(\[[^\]]*\]\s*)?/, '');
      const want = `▶️${tag ? `[${tag}] ` : ' '}${base}`;
      if (t !== want) DOC.title = want;
    },
    untagTitle() {
      const t = String(DOC.title || '');
      if (/^▶️/.test(t)) DOC.title = t.replace(/^▶️\s*(\[[^\]]*\]\s*)?/, '');
    },
  };

  /* ================= 6. 课程 / 专题目录页 ================= */

  const TYPE_LABEL = { 3: '外链', 9: '考试', [TYPE_COURSE]: '课程', [TYPE_SUBJECT]: '子专题' };

  function waitCatalog() {
    return new Promise((resolve) => {
      const test = () => !!DOC.querySelector('a[data-resource-id][data-section-type]');
      let n = 0;
      const poll = () => { if (test() || ++n > 100) resolve(test()); else later(poll, 300); };
      poll();
    });
  }

  function scanCatalog() {
    const titles = Array.from(DOC.querySelectorAll('.title-state'));
    const items = [];
    const seen = new Set();
    DOC.querySelectorAll('a[data-resource-id][data-section-type]').forEach((a) => {
      if (!/studyBtns?-/.test(a.id || '')) return;
      const rid = a.getAttribute('data-resource-id');
      const type = Number(a.getAttribute('data-section-type'));
      if (!rid || seen.has(rid + ':' + type)) return;
      seen.add(rid + ':' + type);
      // 课程版式：一个 <li> 就是一个条目；专题版式：条目是 .course-item，<li> 是整个模块
      let row = a.closest('li');
      if (!row || !row.querySelector('.study-status') || row.querySelectorAll('a[data-resource-id]').length > 2) {
        row = a.closest('.course-item') || a.parentElement;
      }
      const status = (row.querySelector('.study-status, .class-type') || {}).textContent || '';
      const titleEl = row.querySelector('.title[title], .title [title]');
      const label = ((row.querySelector('.lib, .attribute span') || {}).textContent || '').replace(/[[\]]/g, '').trim();
      let moduleTitle = '';
      titles.forEach((t) => { if (t.compareDocumentPosition(row) & 4) moduleTitle = t.textContent; }); // 4 = DOCUMENT_POSITION_FOLLOWING
      const sid = subjectId();
      const hash = type === TYPE_SUBJECT
        ? `#/study/subject/detail/to-subject/${rid}/${sid}`
        : `#/study/course/detail/subject-course/${rid}/6/${sid}`;
      items.push({
        type,
        label: label || TYPE_LABEL[type] || '条目',
        title: ((titleEl && titleEl.getAttribute('title')) || (titleEl && titleEl.textContent) || rid).trim(),
        done: /已完成/.test(status) && !/未完成/.test(status),
        elective: /选修|选学/.test(moduleTitle),
        manual: type !== TYPE_COURSE && type !== TYPE_SUBJECT,
        rid,
        kind: type === TYPE_SUBJECT ? 'subject' : 'course',
        url: absUrl(hash),
      });
    });
    const nameEl = DOC.querySelector('.subject-detail-page .title-row .h3');
    return { title: ((nameEl && nameEl.textContent) || DOC.title).trim(), items };
  }

  function showCatalogCard(info, running) {
    if (running) {
      const cur = queue.current(running);
      ui.panel({
        title: '▶ 自动学习进行中（其他页面）',
        lines: [`当前项：${cur ? cur.title : '—'}`, `进度：${running.index + 1}/${running.items.length}`],
        check: null,
        buttons: [{ act: 'qResume', label: '回到队列继续', primary: true }, { act: 'qDrop', label: '放弃队列', danger: true }],
      });
      return;
    }
    const todo = pickItems(info.items, true);
    if (!todo.length) { ui.panel(null); return; }
    const need = pickItems(info.items, false).length;
    const elective = todo.length - need;
    const manual = info.items.filter((it) => !it.done && it.manual).length;
    const lines = [`未完成必修 ${need} 项${elective ? ` · 选修 ${elective} 项` : ''}${manual ? ` · 考试/外链 ${manual} 项需手动处理` : ''}`];
    ui.panel({
      title: `▶ 自动学习：${info.title}`,
      lines,
      // 必修已全部学完、只剩选修时默认把选修带上，否则点「开始学习」会没有东西可学
      check: elective ? { label: '包含选修模块', value: ui.checked === true || need === 0 } : null,
      buttons: [{ act: 'start', label: '开始学习', primary: true }, { act: 'hide', label: '暂不' }],
    });
  }

  async function bootStudy(kind) {
    if (kind === 'course') {
      let inQueue = false;
      const q = queue.load();
      if (q && IS_TOP) {
        const owned = await queue.own();
        const cur = queue.current(q);
        const here = cur && cur.url === normUrl(location.href);
        if (q.state === 'running' && here && cur.kind === 'course') {
          if (!owned) { toast('自动学习队列正在另一个标签页中运行，本页不自动播放', 'warn', 6000); return; }
          queue.data = q;
          inQueue = true;
        }
      }
      return course.start({ inQueue });
    }

    // 目录页（课程 / 课程专题）
    if (!IS_TOP) return;
    await waitCatalog();
    const info = scanCatalog();
    const q = queue.load();
    if (q && (q.state === 'running' || q.state === 'returning')) {
      const owned = await queue.own();
      const cur = queue.current(q);
      const here = cur && cur.url === normUrl(location.href);
      if (q.state === 'returning' && normUrl(location.href) === q.root.url) {
        queue.data = q;
        return owned ? queue.report() : undefined;
      }
      if (q.state === 'running' && here && cur.kind === 'subject') {
        if (!owned) { toast('自动学习队列正在另一个标签页中运行，本页不推进', 'warn', 6000); return; }
        queue.data = q;
        return queue.expand(cur, info);
      }
      queue.data = q;
      return showCatalogCard(info, q);
    }
    showCatalogCard(info, null);
  }

  ui.on('start', () => {
    const info = scanCatalog();
    const includeElective = ui.checkedValue();
    const items = pickItems(info.items, includeElective);
    if (!items.length) {
      const elective = pickItems(info.items, true).length;
      return toast(elective ? '必修课程已全部完成；勾选「包含选修模块」可以学习选修课程' : '没有可自动学习的条目：课程都已学完，考试 / 外链需要手动处理', 'info', 6000);
    }
    queue.build(info, items, includeElective);
  });
  ui.on('hide', () => ui.panel(null));
  ui.on('qResume', async () => {
    if (!(await queue.own())) return toast('队列正在另一个标签页中运行，请回到那个标签页', 'warn', 5000);
    const cur = queue.current();
    if (cur) navigate(cur.url);
  });
  ui.on('qDrop', () => {
    queue.drop();
    course.stop();
    showCatalogCard(scanCatalog(), null);
  });

  /* ================= 7. 考试页 ================= */

  // 旧 exam-present.js 的遗留行为：移除 alertify 弹层（考试页/课程页）
  const legacyAlertify = {
    mo: null,
    start() {
      if (this.mo) return;
      this.mo = new W.MutationObserver((muts) => {
        muts.forEach((m) => {
          m.addedNodes.forEach((n) => {
            if (n.nodeType === 1 && (n.id === 'alertify' || n.id === 'alertify-cover' || n.id === 'alertify-logs') && n.parentNode) n.parentNode.removeChild(n);
          });
        });
      });
      this.mo.observe(DOC.documentElement, { childList: true, subtree: true });
    },
    stop() { if (this.mo) { this.mo.disconnect(); this.mo = null; } },
  };

  const Q_TYPE_LABEL = { line: '连线题', 'question-answer': '问答题', 'reading-comprehension': '阅读理解', 'sentence-completion': '填空题', sorting: '排序题' };
  const Q_TYPES = ['choise', 'judgement', 'line', 'question-answer', 'reading-comprehension', 'sentence-completion', 'sorting'];

  const exam = {
    mo: null,
    pending: false,
    start() {
      if (this.mo) return;
      this.scan();
      this.mo = new W.MutationObserver(() => this.schedule());
      this.mo.observe(DOC.documentElement, { childList: true, subtree: true });
      if (IS_WANGDA) legacyAlertify.start();
    },
    stop() {
      if (this.mo) { this.mo.disconnect(); this.mo = null; }
      ui.copyAll('', false);
      legacyAlertify.stop();
    },
    schedule() {
      if (this.pending) return;
      this.pending = true;
      later(() => { this.pending = false; this.scan(); }, 80);
    },
    // 全量扫描而非匹配"新增节点"：各题型容器统一是 .choise（只有选择题多一个 preview-content 类），
    // 旧脚本按 .choise.preview-content 匹配，所以判断题及其余 5 种题型都漏掉了
    scan() {
      if (!IS_WANGDA || !cfg.copyButtons) return;
      let n = 0;
      DOC.querySelectorAll('.question-type-item[data-current*="/types/answer/"]').forEach((item) => {
        const box = item.querySelector('.choise');
        if (!box) return;
        n++;
        this.decorate(item, box, typeOf(item));
        // 阅读理解：子题是嵌套在里面的 .choise。按钮挂在子题的外层容器上而不是子题节点内部，
        // 这样子题节点的 innerText 永远不含按钮文字，整块复制时不会混进"复制"二字
        box.querySelectorAll('.choise').forEach((sub) => this.decorate(sub.parentElement, sub, typeOf(sub)));
      });
      ui.copyAll(`📋 复制全部（${n} 题）`, n > 0);
    },
    // 每次扫描都会调用（选项可能晚于题干渲染），内部全部幂等
    decorate(container, box, type) {
      this.addCopyButton(container, type);
      if (type === 'choise') fixRadioInputSelection(box);
      if (type === 'judgement') clickJudgementText(box);
    },
    // 给一个题目加"复制"按钮：container 是定位容器（题目条目，或阅读理解子题的外层容器）。
    // 站点是分区域逐步渲染的，点击时才从 container 解析当前的题目节点，不持有扫描当时的元素。
    addCopyButton(container, type) {
      if (container.querySelector(':scope > .wdh-copy')) return;
      if (!container.style.position) container.style.position = 'relative';
      const btn = DOC.createElement('button');
      btn.type = 'button';
      btn.className = 'wdh-copy';
      btn.textContent = '复制';
      btn.style.cssText = 'position:absolute;right:12px;top:0;z-index:5;height:24px;padding:0 10px;border:1px solid #2470f0;border-radius:12px;background:#fff;color:#2470f0;font:12px/22px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.12)';
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const curBox = container.querySelector('.choise');
        if (!curBox) return;
        const curType = typeOf(curBox);
        const ok = await copyText(this.extract(curBox, curType));
        const num = this.number(curBox);
        ui.toast(ok === true ? `已复制${num}（${this.typeName(curType)}）` : ok === 'gm' ? `已写入${num}（${this.typeName(curType)}），请粘贴确认` : '复制失败：请确认剪贴板权限', ok ? 'ok' : 'err');
      });
      container.insertBefore(btn, container.firstChild);
    },
    typeName(type) {
      return { choise: '选择题', judgement: '判断题' }[type] || Q_TYPE_LABEL[type] || '本题';
    },
    number(box) {
      const a = box.querySelector('.question > span > a');
      const m = /\d+(?:-\d+)?/.exec((a && a.textContent) || ''); // 顶层题号 3，阅读理解子题号 8-2
      return m ? `第 ${m[0]} 题` : '本题';
    },
    tidy(text) {
      return String(text || '').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
    },
    text(el) { try { return el.innerText != null ? el.innerText : el.textContent; } catch (e) { return el.textContent || ''; } },
    // 把一道题整理成纯文本：选择题 = 题干 + 逐行选项；判断题 = 题干 + 标注；
    // 阅读理解 = 材料 + 各子题（按各自题型整理）；其余题型原样整理并标注题型
    extract(box, type) {
      const q = box.querySelector('.question');
      const stem = this.tidy(q ? this.text(q) : '').replace(/^(\d+)\s*([、.．])\s*/, '$1$2');
      if (type === 'choise') {
        const opts = [];
        box.querySelectorAll('.preview-list dl > dd').forEach((dd) => opts.push(this.tidy(this.text(dd))));
        if (opts.length) return [stem, ...opts].join('\n');
      } else if (type === 'judgement') {
        return `${stem}（判断题）`;
      } else if (type === 'reading-comprehension') {
        const subs = Array.from(box.querySelectorAll('.choise')).filter((s) => s.parentElement.closest('.choise') === box);
        return `【阅读理解】\n${[stem, ...subs.map((sub) => this.extract(sub, typeOf(sub)))].join('\n\n')}`;
      }
      const label = this.typeName(type);
      return `${label === '本题' ? '' : `【${label}】`}${this.tidy(this.text(box))}`;
    },
    async copyAll() {
      const texts = [];
      DOC.querySelectorAll('.question-type-item[data-current*="/types/answer/"]').forEach((item) => {
        const box = item.querySelector('.choise');
        if (box) texts.push(this.extract(box, typeOf(item)));
      });
      const ok = await copyText(texts.join('\n\n'));
      ui.toast(ok === true ? `已复制全部 ${texts.length} 题` : ok === 'gm' ? `已写入全部 ${texts.length} 题，请粘贴确认` : '复制失败：请确认剪贴板权限', ok ? 'ok' : 'err');
    },
    undecorate() {
      DOC.querySelectorAll('.wdh-copy').forEach((b) => b.remove());
    },
  };

  // 题型判定（传入题目节点 .choise）：
  //   ① 节点自带 data-current（子题的外层容器会带）→ 就是它；
  //   ② 嵌套在顶层条目里的子题：最近的带 data-current 的容器不是顶层条目时，它描述的就是这道子题；
  //   ③ 顶层题（条目的直接 .choise 子节点）：取条目 .question-type-item 的 data-current；
  //   ④ 都没有 → 按选项结构推断。
  function typeOf(box) {
    const tail = (s) => (s || '').split('/').pop();
    const own = tail(box.getAttribute('data-current'));
    if (Q_TYPES.includes(own)) return own;
    const owner = box.closest('[data-current*="/types/answer/"]');
    const fromOwner = owner && !owner.classList.contains('question-type-item') ? tail(owner.getAttribute('data-current')) : '';
    if (Q_TYPES.includes(fromOwner)) return fromOwner;
    const item = box.closest('.question-type-item');
    const fromItem = item && item.querySelector('.choise') === box ? tail(item.getAttribute('data-current')) : '';
    if (Q_TYPES.includes(fromItem)) return fromItem;
    return guessType(box);
  }
  // 子题容器若没带 data-current，按选项结构推断题型
  function guessType(box) {
    if (box.querySelector('input[type="checkbox"]')) return 'choise';
    const first = box.querySelector('.preview-list dl dd input[type="radio"]');
    if (!first) return 'unknown';
    return first.getAttribute('value') === '1' && box.querySelectorAll('.preview-list dl dd').length === 1 ? 'judgement' : 'choise';
  }

  // 选项文字与单选框原本靠 for="answer-item-N" 关联，但站点渲染后 input 的 id 是 radio-N，对不上，
  // 点文字选不中。沿用旧 exam-present.js 的修法：把 for 指向 input，并保留点击兜底。
  function fixRadioInputSelection(box) {
    box.querySelectorAll('.preview-list dl dd').forEach((item) => {
      const input = item.querySelector('input[type="radio"], input[type="checkbox"]');
      const inputDirectLabel = item.querySelector('.radio label, .checkbox label');
      const textLabel = item.querySelector('label:has(.answer-options)');
      if (!input || !textLabel || textLabel.getAttribute('data-wdh') === '1') return;
      textLabel.setAttribute('data-wdh', '1');
      textLabel.setAttribute('for', input.id);
      textLabel.addEventListener('click', function (e) {
        if (e.target !== input && e.target !== inputDirectLabel && !(inputDirectLabel && inputDirectLabel.contains(e.target))) {
          if (input.type === 'checkbox') {
            input.checked = !input.checked;
            if (inputDirectLabel) inputDirectLabel.dispatchEvent(new PointerEvent('click'));
          } else if (input.type === 'radio') {
            input.checked = true;
          }
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    });
  }

  // 判断题的"正确/错误"只是 <span>，不在 label 里，点文字没反应：点文字 = 点它前面那个单选框
  function clickJudgementText(box) {
    box.querySelectorAll('.preview-list dd > span').forEach((span) => {
      const radio = span.previousElementSibling;
      const input = radio && radio.querySelector ? radio.querySelector('input[type="radio"]') : null;
      if (!input || span.getAttribute('data-wdh') === '1') return;
      span.setAttribute('data-wdh', '1');
      span.style.cursor = 'pointer';
      span.addEventListener('click', () => input.click());
    });
  }

  /* ================= 8. 菜单 & 启动 ================= */

  const SETTINGS = { autoPlay: 'autoPlay', notify: 'notificationEnabled', devtoolGuard: 'devtoolGuard', copyButtons: 'copyButtons', debug: 'debug', muted: 'muted', skipFinished: 'skipFinished', cycle: 'cycleAll' };
  let menuIds = [];
  function refreshMenu() {
    if (!IS_TOP) return;
    if (typeof GM_unregisterMenuCommand === 'function') menuIds.forEach((id) => { try { GM_unregisterMenuCommand(id); } catch (e) { /* ignore */ } });
    menuIds = [];
    if (typeof GM_registerMenuCommand !== 'function') return;
    const add = (label, fn) => { try { menuIds.push(GM_registerMenuCommand(label, fn)); } catch (e) { /* ignore */ } };
    const toggle = (key, name) => {
      cfg[key] = !cfg[key];
      store.set(SETTINGS[key], cfg[key]);
      const soon = { skipFinished: '（2 秒内生效）', cycle: '（2 秒内生效）', pdfMinutes: '（2 秒内生效）', autoPlay: '（刷新页面后生效）', devtoolGuard: '（刷新页面后生效）' };
      const tip = key !== 'muted' ? (soon[key] || '') : cfg.muted ? '（2 秒内生效）' : '（脚本不再强制静音；正在播放的视频需在播放器上手动取消静音）';
      toast(`【${name}】已${cfg[key] ? '开启' : '关闭'}${tip}`);
      refreshMenu();
    };
    if (IS_WANGDA) { // 课程/考试相关开关只在网大站点显示
      add(`⏯ 自动播放：${cfg.autoPlay ? '开' : '关'}`, () => toggle('autoPlay', '自动播放'));
      RATES.forEach((r) => add(`➡️ 倍速 ${r}x${cfg.rate === r ? ' ✔' : ''}`, () => {
        cfg.rate = r;
        store.set('playbackRate', r);
        toast(`倍速已设为 ${r}x`);
        refreshMenu();
      }));
      add(`🔇 静音播放：${cfg.muted ? '开' : '关'}`, () => toggle('muted', '静音播放'));
      add(`⏭ 跳过已完成章节：${cfg.skipFinished ? '开' : '关'}`, () => toggle('skipFinished', '跳过已完成章节'));
      add(`🔁 全部完成后循环播放：${cfg.cycle ? '开' : '关'}`, () => toggle('cycle', '循环播放'));
      add(`⏱ 文档每节停留：${cfg.pdfMinutes} 分钟（点击切换）`, () => {
        cfg.pdfMinutes = PDF_MINUTES[(PDF_MINUTES.indexOf(cfg.pdfMinutes) + 1) % PDF_MINUTES.length];
        store.set('pdfDuration', cfg.pdfMinutes);
        toast(`文档每节停留：${cfg.pdfMinutes} 分钟`);
        refreshMenu();
      });
      add(`🔔 桌面通知：${cfg.notify ? '开' : '关'}`, () => toggle('notify', '桌面通知'));
      add(`📋 考试复制按钮：${cfg.copyButtons ? '开' : '关'}`, () => {
        toggle('copyButtons', '考试复制按钮');
        if (!cfg.copyButtons) exam.undecorate();
        ui.copyAll('', false);
        if (routeKind() === 'exam') exam.scan();
      });
      if (queue.load()) add('🗑 放弃自动学习队列', () => queue.abort(''));
    }
    // 以下三项对全部匹配主机生效；"已拦截"只在真的拦到站点检测循环后出现，便于在真站点上确认防护生效
    add(`🧰 DevTools 防护：${cfg.devtoolGuard ? (STATS.devtoolLoop ? '开 · ✓ 已拦截检测循环' : '开') : '关'}`, () => toggle('devtoolGuard', 'DevTools 防护'));
    add(`🐞 调试日志：${cfg.debug ? '开' : '关'}`, () => toggle('debug', '调试日志'));
    add(`🩺 v${VERSION} · 诊断信息`, async () => {
      dbg('生成诊断信息');
      const text = diagnostics();
      const ok = await copyTextWhenFocused(text);
      ui.showDiag(text);
      toast(ok === true ? '诊断信息已复制到剪贴板，同时显示在页面上' : ok === 'gm' ? '已尝试写入剪贴板；若粘贴为空，请在对话框里点「复制」' : '请在页面的对话框里点「复制」', ok ? 'ok' : 'warn', 6000);
    });
  }

  // 诊断信息：菜单里一键复制，贴出来就能看出卡在哪一步。不含 token / Cookie 等账号数据
  function diagnostics() {
    const out = {};
    try {
      let manager = '无 GM_info';
      try { if (typeof GM_info !== 'undefined' && GM_info) manager = `${GM_info.scriptHandler || '?'} ${GM_info.version || ''}`.trim(); } catch (e) { /* ignore */ }
      Object.assign(out, {
        版本: VERSION,
        时间: new Date().toISOString(),
        地址: normUrl(location.href),
        环境: `${navigator.userAgent}｜脚本管理器 ${manager}｜unsafeWindow 与脚本同世界 ${W === window}`,
        路由: routeKind(),
        页面状态: DOC.readyState,
        设置: Object.assign({}, cfg),
        计数: Object.assign({}, STATS),
        钩子: Object.assign({}, HOOKS),
      });
      const secs = course.sections();
      const cur = secs.length ? course.current(secs) : null;
      const media = course.media();
      const el = media && (media.kind === 'video' || media.kind === 'audio') ? media.el : null;
      Object.assign(out, {
        引擎: { 运行中: course.active, 自动学习已结束: course.done, 结束原因: course.doneReason, 已暂停: course.paused, 队列模式: course.inQueue, 等待刷新: course.frozen, 本页推过播放: course.played, 空目录轮数: course.emptyTicks, 当前章节: cur ? cur.title : '' },
        章节: secs.slice(0, 15).map((x) => `${x.i + 1}. ${x.finished ? '[已完成] ' : ''}${x.title}`),
        播放器: media ? Object.assign({ 类型: media.kind }, el ? { 倍速: el.playbackRate, 界面倍速: rateUiText(el) || '无倍速按钮', 静音: el.muted, 暂停: el.paused, 已播完: el.ended, 进度: `${fmt(el.currentTime)}/${fmt(el.duration)}`, readyState: el.readyState, networkState: el.networkState, error: el.error ? el.error.code : null } : {}) : '未找到',
        面板: (() => { const h = DOC.getElementById('wdh-ui'); const p = h && h.shadowRoot && h.shadowRoot.querySelector('#panel'); return p ? p.textContent : '(无)'; })(),
        队列: (() => { const q = queue.data || queue.load(); return q ? `${q.state} 第 ${(q.index || 0) + 1}/${q.items.length} 项` : '无'; })(),
        最近日志: LOG_RING.slice(-25),
      });
    } catch (e) { out.错误 = String((e && e.message) || e); }
    return JSON.stringify(out, null, 1);
  }
  const toast = (msg, kind, ms) => ui.toast(msg, kind, ms);

  let booted = '';
  function boot() {
    const kind = routeKind();
    course.stop();
    exam.stop();
    booted = kind;
    if (kind === 'exam') {
      exam.start();
    } else if (kind === 'course' || kind === 'catalog') {
      // 旧 exam-present.js 的遗留行为：课程页与考试页都移除 alertify 弹层
      if (kind === 'course' && IS_WANGDA) legacyAlertify.start();
      bootStudy(kind).catch((e) => dbg('启动失败', e));
    } else if (kind === 'studyError' && IS_TOP) {
      // multipleClientStudy 等情况会把页面带到 #/study/errors/…：队列已无法继续
      if (queue.load()) {
        toast('站点跳到了异常提示页（如同一账号在多处学习），自动学习已停止', 'err', 9000);
        queue.drop();
      }
    }
    if (cfg.debug) later(debugGuardHint, 15000);
  }

  // 课程详情页 / 考试页都会启动 disable-devtool；迟迟没拦到说明要么站点改版，要么钩子没装进页面主世界
  function debugGuardHint() {
    if (!IS_WANGDA || !IS_TOP || !cfg.devtoolGuard || STATS.devtoolLoop) return;
    if (booted !== 'course' && booted !== 'exam') return;
    dbg('本页尚未发现 disable-devtool 检测循环：站点可能已改版，或浏览器未向脚本开放页面主世界（unsafeWindow 上的改写对页面不可见）');
  }

  function whenBody(fn) { if (DOC.body) fn(); else on(DOC, 'DOMContentLoaded', fn); }
  whenBody(() => { if (IS_WANGDA) injectPageCss(); refreshMenu(); boot(); });

  // 站点是 hash 路由的单页应用：路由变了就整体重启对应模块（同一页面内 hash 的查询参数变化不算）
  let routeUrl = normUrl(location.href);
  on(W, 'hashchange', () => {
    const now = normUrl(location.href);
    if (now === routeUrl) return;
    routeUrl = now;
    dbg('路由变化：', now);
    later(() => { ui.clear(); course.stop(); exam.stop(); booted = ''; later(boot, 300); }, 0);
  });

  dbg('initialized', HOST, VERSION);
})();
