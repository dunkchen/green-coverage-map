#!/usr/bin/env node
/* browser-check.mjs —— 用真实 Chromium/Edge（无头模式）走完参考成品的全部交互，
 * 通过 Chrome DevTools Protocol 发送真实鼠标/键盘/滚轮输入，逐项核对 DOM 结果。
 *
 * 用法（Node 22+，零第三方依赖）：
 *   node evidence/browser-check.mjs
 *   node evidence/browser-check.mjs --shots ./shots --json ./evidence/browser.json
 * 浏览器查找顺序：环境变量 BROWSER_EXE → Edge/Chrome 常见安装位置。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(resolve(HERE, '..', 'reference', 'index.html')).href;
const DIAG = Math.SQRT1_2;

const argv = process.argv.slice(2);
function arg(name) { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] || null; }
const SHOTS = arg('--shots');
const JSON_OUT = arg('--json');

/* ---------- 基础工具 ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function findBrowser() {
  const cands = [
    process.env.BROWSER_EXE,
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  return cands.find((p) => existsSync(p)) || null;
}

let ws = null;
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
    throw new Error('page eval failed: ' + (d || r.exceptionDetails.text));
  }
  return r.result.value;
}
async function waitFor(fn, timeout = 15000, every = 100) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(every);
  }
  throw new Error('waitFor timeout' + (lastErr ? ': ' + lastErr.message : ''));
}
async function mouse(type, x, y, button = 'none', buttons = 0) {
  await send('Input.dispatchMouseEvent', {
    type, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, button, buttons,
    clickCount: (type === 'mousePressed' || type === 'mouseReleased') ? 1 : 0
  });
}
async function clickAt(x, y) {
  await mouse('mouseMoved', x, y);
  await sleep(30);
  await mouse('mousePressed', x, y, 'left', 1);
  await sleep(40);
  await mouse('mouseReleased', x, y, 'left', 0);
  await sleep(90);
}
async function drag(from, to, steps = 12) {
  await mouse('mouseMoved', from.x, from.y);
  await sleep(30);
  await mouse('mousePressed', from.x, from.y, 'left', 1);
  await sleep(30);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await mouse('mouseMoved', from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 'left', 1);
    await sleep(14);
  }
  await mouse('mouseReleased', to.x, to.y, 'left', 1);
  await sleep(110);
}
async function key(keyName, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(80);
}
async function rectOf(selector) {
  const r = await evalJs(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, cx: b.left + b.width / 2, cy: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error('element not found: ' + selector);
  return r;
}
async function shot(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, name), Buffer.from(r.data, 'base64'));
}

/* ---------- 独立期望（不引用页面代码：由 brief 规则另行计算后写死） ---------- */
const EXPECT = {
  default: {
    once: 22, twice: 2, union: 24,
    onceIds: 'R04,R13,R14,R15,R17,R22,R23,R24,R25,R27,R28,R33,R34,R36,R37,R38,R39,R44,R46,R47,R48,R57',
    twiceIds: 'R26,R35'
  },
  p1Ids: 'R04,R13,R14,R15,R22,R23,R24,R25,R26,R33,R34,R35,R44',
  p2Ids: 'R17,R26,R27,R28,R35,R36,R37,R38,R39,R46,R47,R48,R57'
};

const SNAP = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (s) => { const n = q(s); return n ? n.textContent.trim() : null; };
  const circ = (p) => { const c = q('.service[data-park="' + p + '"]'); return { cx: c.getAttribute('cx'), cy: c.getAttribute('cy'), r: c.getAttribute('r'), off: c.classList.contains('off') }; };
  const tipEl = q('#tip');
  const tipRect = tipEl.getBoundingClientRect();
  const stageRect = q('#map-stage').getBoundingClientRect();
  return {
    once: t('#count-once'), twice: t('#count-twice'), union: t('#count-union'),
    listOnce: Array.from(document.querySelectorAll('#list-once li[data-id]')).map((li) => li.dataset.id),
    listTwice: Array.from(document.querySelectorAll('#list-twice li[data-id]')).map((li) => li.dataset.id),
    twiceEmpty: !!q('#list-twice li.empty'),
    c1: t('#center-p1'), c2: t('#center-p2'), r1: t('#radius-p1'), r2: t('#radius-p2'),
    sl1: q('#slider-p1').value, sl2: q('#slider-p2').value,
    zoom: t('#zoom-level'), view: q('#map').getAttribute('data-view'),
    animating: q('#map').getAttribute('data-animating'),
    pressed: ['p1', 'p2', 'both'].filter((v) => q('.segmented button[data-view="' + v + '"]').getAttribute('aria-pressed') === 'true'),
    circ: { p1: circ('p1'), p2: circ('p2') },
    hOff: { p1: q('.handle.center[data-park="p1"]').classList.contains('off'), p2: q('.handle.center[data-park="p2"]').classList.contains('off') },
    rOff: { p1: q('.handle.radius[data-park="p1"]').classList.contains('off'), p2: q('.handle.radius[data-park="p2"]').classList.contains('off') },
    states: Object.fromEntries(Array.from(document.querySelectorAll('.cell')).map((g) => [g.dataset.id, g.getAttribute('data-state')])),
    selected: Array.from(document.querySelectorAll('.cell.selected')).map((g) => g.dataset.id),
    detail: t('#cell-detail'),
    cellCount: document.querySelectorAll('.cell').length,
    blockCount: document.querySelectorAll('.block').length,
    tip: { hidden: tipEl.hidden, text: tipEl.textContent.trim(), inside: tipRect.left >= stageRect.left - 1 && tipRect.right <= stageRect.right + 1 && tipRect.top >= stageRect.top - 1 && tipRect.bottom <= stageRect.bottom + 1 }
  };
})()`;
const snap = () => evalJs(SNAP);
const toScreen = (mx, my) => evalJs(`(() => { const p = window.QINGHE_APP.toScreen(${mx}, ${my}); return { x: p.x, y: p.y }; })()`);

/* ---------- 检查项 ---------- */
const checks = [];
function chk(name, cond, detail) { checks.push({ name, pass: !!cond, detail }); }

async function waitReady() {
  await waitFor(() => evalJs(`!!(window.QINGHE_APP) && document.readyState === 'complete' && document.querySelector('#count-union') && document.querySelector('#count-union').textContent.trim() !== '–'`));
  await sleep(150);
}
async function gotoPage(url) {
  await send('Page.navigate', { url });
  await sleep(120);
  await waitReady();
}

async function main() {
  const exe = findBrowser();
  if (!exe) throw new Error('未找到 Edge/Chrome，请设置 BROWSER_EXE');
  const profile = mkdtempSync(join(tmpdir(), 'qinghe-11852-'));
  const browser = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--window-size=1440,1000',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    const portFile = join(profile, 'DevToolsActivePort');
    const portLines = await waitFor(() => {
      try {
        const t = readFileSync(portFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
        return t.length >= 2 ? t : null;
      } catch { return null; }
    }, 30000, 150);
    const port = Number(portLines[0]);
    const target = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
    }, 20000, 150);

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('CDP websocket error'))); });
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(p.method + ': ' + m.error.message)); else p.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        pageErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      } else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) {
        pageErrors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    await gotoPage(PAGE);
    await shot('screenshot-default.png');

    /* C1 默认渲染完整性 */
    let s = await snap();
    chk('C1 默认双园渲染', s.cellCount === 70 && s.blockCount === 6 &&
      s.once === '22' && s.twice === '2' && s.union === '24' &&
      s.listOnce.join(',') === EXPECT.default.onceIds && s.listTwice.join(',') === EXPECT.default.twiceIds &&
      s.states.R26 === 'twice' && s.states.R35 === 'twice' &&
      ['R04', 'R22', 'R44', 'R17', 'R39', 'R57'].every((id) => s.states[id] === 'once') &&
      ['R01', 'R08', 'R30'].every((id) => s.states[id] === 'none') &&
      s.circ.p1.cx === '42' && s.circ.p1.cy === '33' && s.circ.p1.r === '24' && !s.circ.p1.off &&
      s.circ.p2.cx === '78' && s.circ.p2.cy === '45' && s.circ.p2.r === '24' && !s.circ.p2.off &&
      s.c1 === '42.0, 33.0' && s.c2 === '78.0, 45.0' && s.r1 === '24' && s.r2 === '24' &&
      s.sl1 === '24' && s.sl2 === '24' && s.zoom === '100%' && s.view === 'both' &&
      s.pressed.join(',') === 'both' && !s.hOff.p1 && !s.hOff.p2,
      `70 格 6 街区；计数 ${s.once}/${s.twice}/${s.union}；交叠 ${s.listTwice.join(',')}；边界网格均在覆盖内；圆心/半径/滑块读数一致`);

    /* C2 悬停气泡 */
    const r26 = await rectOf('.cell[data-id="R26"]');
    await mouse('mouseMoved', r26.cx - 30, r26.cy - 30);
    await sleep(60);
    await mouse('mouseMoved', r26.cx, r26.cy);
    await sleep(160);
    s = await snap();
    const tipOk = !s.tip.hidden && s.tip.inside &&
      ['R26', '双园共享', '青禾二坊', '坐标 (66, 33)', '梧桐公园 24.0（边界）', '槐荫公园 17.0'].every((k) => s.tip.text.includes(k));
    chk('C2 悬停 R26 气泡', tipOk, `tip = "${s.tip.text}"，位于地图舞台内=${s.tip.inside}`);

    /* C3 点击固定详情 + 再次点击取消 */
    const r35 = await rectOf('.cell[data-id="R35"]');
    await clickAt(r35.cx, r35.cy);
    s = await snap();
    const detailOk = s.selected.join(',') === 'R35' &&
      ['R35', '双园共享', '青禾二坊', '(54, 45)', '梧桐公园 17.0', '槐荫公园 24.0（边界）'].every((k) => s.detail.includes(k));
    await clickAt(r35.cx, r35.cy);
    const s2 = await snap();
    const toggleOk = s2.selected.length === 0 && s2.detail === '悬停网格查看距离，点击可把详情固定在这里。';
    chk('C3 点击固定 R35 详情', detailOk && toggleOk, `固定时 "${s.detail}"；再点一次恢复默认提示=${toggleOk}`);

    /* C4 三视图切换（真实点击按钮） */
    const bP1 = await rectOf('.segmented button[data-view="p1"]');
    const bP2 = await rectOf('.segmented button[data-view="p2"]');
    const bBoth = await rectOf('.segmented button[data-view="both"]');
    await clickAt(bP1.cx, bP1.cy);
    await sleep(320);                       // 等 180ms 颜色过渡结束再取样与截图
    const sP1 = await snap();
    await shot('screenshot-single-p1.png');
    const v1 = sP1.once === '13' && sP1.twice === '0' && sP1.union === '13' && sP1.listOnce.join(',') === EXPECT.p1Ids &&
      sP1.listTwice.length === 0 && sP1.twiceEmpty && sP1.circ.p2.off && !sP1.circ.p1.off &&
      sP1.hOff.p2 && sP1.rOff.p2 && !sP1.hOff.p1 && sP1.pressed.join(',') === 'p1';
    await clickAt(bP2.cx, bP2.cy);
    const sP2 = await snap();
    const v2 = sP2.once === '13' && sP2.twice === '0' && sP2.union === '13' && sP2.listOnce.join(',') === EXPECT.p2Ids &&
      sP2.circ.p1.off && !sP2.circ.p2.off && sP2.hOff.p1 && sP2.pressed.join(',') === 'p2';
    await clickAt(bBoth.cx, bBoth.cy);
    const sB = await snap();
    const v3 = sB.once === '22' && sB.twice === '2' && sB.union === '24' && !sB.circ.p1.off && !sB.circ.p2.off &&
      sB.listTwice.join(',') === 'R26,R35' && sB.pressed.join(',') === 'both';
    chk('C4 三视图切换与总数保持', v1 && v2 && v3, `p1=${sP1.once}/${sP1.twice}/${sP1.union}（另一园 off=${sP1.circ.p2.off}）；p2=${sP2.once}/${sP2.twice}/${sP2.union}；回到 both=${sB.once}/${sB.twice}/${sB.union}`);

    /* C5 滑块键盘调半径：24 → 23 → 24 */
    await evalJs(`document.getElementById('slider-p1').focus()`);
    await key('ArrowLeft', 'ArrowLeft', 37);
    const s23 = await snap();
    const k1 = s23.sl1 === '23' && s23.r1 === '23' && s23.once === '20' && s23.twice === '1' && s23.union === '21' && s23.listTwice.join(',') === 'R35' && s23.states.R35 === 'twice' && s23.states.R26 === 'once';
    await key('ArrowRight', 'ArrowRight', 39);
    const s24 = await snap();
    const k2 = s24.sl1 === '24' && s24.once === '22' && s24.twice === '2' && s24.union === '24';
    chk('C5 滑块 24→23→24', k1 && k2, `23 时 ${s23.once}/${s23.twice}/${s23.union}（R26 降为单园、R35 仍共享）；24 时 ${s24.once}/${s24.twice}/${s24.union}`);

    /* C6 拖动圆心到 (54,57) 再拖回 */
    let from = await rectOf('.handle.center[data-park="p1"]');
    let to = await toScreen(54, 57);
    await drag({ x: from.cx, y: from.cy }, to);
    const sd = await snap();
    const d1 = sd.c1 === '54.0, 57.0' && sd.once === '18' && sd.twice === '4' && sd.union === '22' &&
      sd.listTwice.join(',') === 'R35,R36,R46,R47' && sd.circ.p1.cx === '54' && sd.circ.p1.cy === '57';
    from = await rectOf('.handle.center[data-park="p1"]');
    to = await toScreen(42, 33);
    await drag({ x: from.cx, y: from.cy }, to);
    const sd2 = await snap();
    const d2 = sd2.c1 === '42.0, 33.0' && sd2.once === '22' && sd2.twice === '2' && sd2.union === '24';
    chk('C6 拖动梧桐圆心', d1 && d2, `拖到 (54,57)：读数 ${sd.c1}，计数 ${sd.once}/${sd.twice}/${sd.union}，交叠 ${sd.listTwice.join(',')}；拖回后 ${sd2.c1}，${sd2.once}/${sd2.twice}/${sd2.union}`);

    /* C7 拖动半径手柄到 12 再拉回 24 */
    from = await rectOf('.handle.radius[data-park="p1"]');
    to = await toScreen(42 + 12 * DIAG, 33 - 12 * DIAG);
    await drag({ x: from.cx, y: from.cy }, to);
    const sr = await snap();
    const r1ok = sr.r1 === '12' && sr.sl1 === '12' && sr.circ.p1.r === '12' && sr.once === '18' && sr.twice === '0' && sr.union === '18';
    from = await rectOf('.handle.radius[data-park="p1"]');
    to = await toScreen(42 + 24 * DIAG, 33 - 24 * DIAG);
    await drag({ x: from.cx, y: from.cy }, to);
    const sr2 = await snap();
    const r2ok = sr2.r1 === '24' && sr2.sl1 === '24' && sr2.circ.p1.r === '24' && sr2.once === '22' && sr2.twice === '2' && sr2.union === '24';
    chk('C7 拖动半径手柄', r1ok && r2ok, `拖到 12：读数 ${sr.r1}、滑块 ${sr.sl1}、计数 ${sr.once}/${sr.twice}/${sr.union}；拉回 24：${sr2.once}/${sr2.twice}/${sr2.union}`);

    /* C8 缩放 + 滚轮 + 平移，再在放大态拖圆心 */
    const zIn = await rectOf('#zoom-in');
    await clickAt(zIn.cx, zIn.cy);
    await clickAt(zIn.cx, zIn.cy);
    let sz = await snap();
    const zoomAt156 = sz.zoom;
    const zoomed = sz.zoom === '156%' && sz.once === '22' && sz.twice === '2' && sz.union === '24';
    await mouse('mouseMoved', r26.cx, r26.cy);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(r26.cx), y: Math.round(r26.cy), deltaX: 0, deltaY: -240, button: 'none', buttons: 0 });
    await sleep(160);
    sz = await snap();
    const zoomAfterWheel = sz.zoom;
    const wheelOk = sz.zoom !== '156%' && sz.once === '22' && sz.twice === '2' && sz.union === '24';
    const stage = await rectOf('#map-stage');
    await drag({ x: stage.cx, y: stage.cy }, { x: stage.cx + 40, y: stage.cy + 26 });
    const sp = await snap();
    const panOk = sp.once === '22' && sp.twice === '2' && sp.union === '24' && sp.c1 === '42.0, 33.0';
    from = await rectOf('.handle.center[data-park="p1"]');
    to = await toScreen(54, 57);
    await drag({ x: from.cx, y: from.cy }, to);
    const szd = await snap();
    const zoomDragOk = szd.c1 === '54.0, 57.0' && szd.once === '18' && szd.twice === '4' && szd.union === '22' && szd.listTwice.join(',') === 'R35,R36,R46,R47';
    from = await rectOf('.handle.center[data-park="p1"]');
    to = await toScreen(42, 33);
    await drag({ x: from.cx, y: from.cy }, to);
    const zReset = await rectOf('#zoom-reset');
    await clickAt(zReset.cx, zReset.cy);
    const sf = await snap();
    const resetOk = sf.zoom === '100%' && sf.c1 === '42.0, 33.0' && sf.once === '22' && sf.twice === '2' && sf.union === '24';
    chk('C8 缩放平移不改变结果', zoomed && wheelOk && panOk && zoomDragOk && resetOk,
      `两次 + 后 ${zoomAt156}；滚轮后 ${zoomAfterWheel}；平移后仍 22/2/24；放大态拖圆心到 ${szd.c1} 得 ${szd.once}/${szd.twice}/${szd.union}；重置后 ${sf.zoom}、${sf.once}/${sf.twice}/${sf.union}`);

    /* C9 扩张演示动画 */
    const play = await rectOf('#play-expand');
    await clickAt(play.cx, play.cy);
    await sleep(600);
    const sMid = await snap();
    const midUnion = Number(sMid.union);
    const animating = sMid.animating === '1';
    const t0 = Date.now();
    await waitFor(async () => { const x = await snap(); return x.animating === null; }, 5000, 80);
    const settleMs = Date.now() - t0;
    const sEnd = await snap();
    const animOk = animating && midUnion >= 1 && midUnion < 24 &&
      sEnd.once === '22' && sEnd.twice === '2' && sEnd.union === '24' &&
      sEnd.circ.p1.r === '24' && sEnd.circ.p2.r === '24';
    chk('C9 扩张演示动画', animOk, `0.6s 中途 data-animating=1 且并集 ${midUnion}<24；结束（约 ${Math.round(600 + settleMs)}ms）后回到 22/2/24，两圈半径 24`);

    /* C10 布局与运行期零报错 */
    await send('Page.navigate', { url: PAGE });
    await sleep(150);
    await waitReady();
    await sleep(200);
    const layout = await evalJs(`({ sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, cells: document.querySelectorAll('.cell').length })`);
    const layoutOk = layout.sw <= layout.cw && layout.sh <= layout.ch && layout.cells === 70 && pageErrors.length === 0;
    chk('C10 1440×1000 布局与零报错', layoutOk, `scrollWidth ${layout.sw}/${layout.cw}，scrollHeight ${layout.sh}/${layout.ch}，页面异常 ${pageErrors.length} 条`);

    /* C11 #test 页内自检 */
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(120);
    await send('Page.navigate', { url: PAGE + '#test' });
    await sleep(150);
    const testResult = await waitFor(() => evalJs(`document.documentElement.dataset.test || null`), 15000, 150);
    const testOut = await evalJs(`document.getElementById('test-output') ? document.getElementById('test-output').textContent : ''`);
    const testOk = testResult === 'pass' && testOut.includes('RESULT 8/8 PASS') && !testOut.includes('FAIL') && pageErrors.length === 0;
    chk('C11 页内 #test 自检', testOk, testOut.replace(/\n…$/, '').replace(/\n/g, ' | ') + '；全程页面异常 ' + pageErrors.length + ' 条');

    const failed = checks.filter((c) => !c.pass);
    const summary = {
      tool: 'evidence/browser-check.mjs',
      browser: exe,
      mode: 'headless new, 1440x1000, deviceScaleFactor 1',
      page: 'reference/index.html',
      pass: failed.length === 0,
      total: checks.length,
      passed: checks.length - failed.length,
      checks
    };
    if (JSON_OUT) { mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true }); writeFileSync(JSON_OUT, JSON.stringify(summary, null, 2) + '\n'); }
    console.log(JSON.stringify(summary, null, 2));
    if (failed.length) process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch {}
    try { browser.kill(); } catch {}
    await sleep(300);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error('browser-check failed:', e && e.stack || e); process.exit(1); });
