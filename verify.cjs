#!/usr/bin/env node
/* verify.cjs —— 独立校验程序（Node 22+，仅标准库）
 *
 * 用法：
 *   node verify.cjs                 重放 fixtures/expected.json 并做全量枚举交叉验证
 *   node verify.cjs <other.json>    用另一份期望文件重放（用于篡改/回归检查）
 *
 * 三层校验，任何一层不一致都打印首个不匹配项并以退出码 1 结束：
 *   1. fixtures/expected.json（由独立 Python 脚本按 brief 规则算出）  ↔  reference/model.js
 *   2. 本文件内部另写的暴力实现（Math.hypot + 逐格判定）              ↔  reference/model.js
 *   3. 计数恒等式：once ∩ twice = ∅，once ∪ twice = union，|once|+|twice| = |union|，单园视图 twice 恒空
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const MAP = require(path.join(ROOT, 'inputs', 'map.js'));
const Model = require(path.join(ROOT, 'reference', 'model.js'));
const FIXTURE_PATH = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'fixtures', 'expected.json');
const fixtures = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

const PARK_IDS = ['p1', 'p2'];
const ALL_IDS = MAP.cells.map((c) => c.id);

/* ---------- 输出与失败处理 ---------- */
function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}
function show(v) { return typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v); }
function compareList(fixtureName, field, got, want) {
  const n = Math.max(got.length, want.length);
  for (let i = 0; i < n; i++) {
    if (got[i] !== want[i]) {
      fail('MISMATCH ' + fixtureName + ' ' + field + '[' + i + ']: got ' + show(got[i] === undefined ? null : got[i]) +
        ' want ' + show(want[i] === undefined ? null : want[i]) +
        ' (length got ' + got.length + ', want ' + want.length + ')');
    }
  }
}
function compareNumber(fixtureName, field, got, want) {
  if (got !== want) fail('MISMATCH ' + fixtureName + ' ' + field + ': got ' + show(got) + ' want ' + show(want));
}

/* ---------- 独立实现：直接从 brief 口径写成，不引用 model.js 的任何函数 ---------- */
function bruteCellCovered(cell, park) {
  // 边界算入：欧氏距离 <= 半径；1e-7 只吸收浮点表示误差
  return Math.sqrt((cell.x - park.x) * (cell.x - park.x) + (cell.y - park.y) * (cell.y - park.y)) <= park.r + 1e-7;
}
function bruteState(view, parksCfg) {
  const parks = {};
  for (const pid of PARK_IDS) {
    const p = parksCfg[pid];
    parks[pid] = {
      x: Math.min(Math.max(p.x, 0), MAP.world.w),
      y: Math.min(Math.max(p.y, 0), MAP.world.h),
      r: Math.min(Math.max(p.r, MAP.limits.rMin), MAP.limits.rMax)
    };
  }
  const active = view === 'both' ? ['p1', 'p2'] : [view];
  const coveredBy = { p1: [], p2: [] };
  for (const pid of PARK_IDS) {
    for (const cell of MAP.cells) if (bruteCellCovered(cell, parks[pid])) coveredBy[pid].push(cell.id);
  }
  const hits = {};
  for (const id of ALL_IDS) hits[id] = 0;
  for (const pid of active) for (const id of coveredBy[pid]) hits[id] += 1;
  const once = [];
  const twice = [];
  const union = [];
  for (const id of ALL_IDS) {
    if (hits[id] >= 1) union.push(id);
    if (hits[id] === 1) once.push(id);
    if (hits[id] === 2) twice.push(id);
  }
  once.sort(); twice.sort(); union.sort();
  return {
    once, twice, union,
    totals: { once: once.length, twice: twice.length, union: union.length, p1: coveredBy.p1.length, p2: coveredBy.p2.length }
  };
}

/* ---------- 比较 model.js 与一份期望（fixtures 或暴力实现） ---------- */
let comparisons = 0;
function compareState(label, got, want, opts) {
  comparisons++;
  compareList(label, 'once', got.once, want.once);
  compareList(label, 'twice', got.twice, want.twice);
  compareList(label, 'union', got.union, want.union);
  for (const key of ['once', 'twice', 'union', 'p1', 'p2']) {
    const gv = got.totals ? got.totals[key] : undefined;
    const wv = want.totals[key];
    compareNumber(label, 'totals.' + key, gv, wv);
  }
  if (opts && opts.checkInvariants) checkInvariants(label, got);
}

let invariantChecks = 0;
function checkInvariants(label, st) {
  invariantChecks++;
  const once = new Set(st.once);
  const twice = new Set(st.twice);
  const union = new Set(st.union);
  for (const id of once) if (twice.has(id)) fail('INVARIANT ' + label + ': ' + id + ' 同时出现在 once 与 twice');
  for (const id of union) {
    if (!once.has(id) && !twice.has(id)) fail('INVARIANT ' + label + ': ' + id + ' 在 union 却不在 once/twice');
  }
  for (const id of st.once.concat(st.twice)) {
    if (!union.has(id)) fail('INVARIANT ' + label + ': ' + id + ' 在 once/twice 却不在 union');
  }
  if (union.size !== once.size + twice.size) fail('INVARIANT ' + label + ': |union| != |once| + |twice|');
  if (st.once.length + st.twice.length !== st.totals.union) fail('INVARIANT ' + label + ': totals.union 不一致');
  if (st.union.length !== union.size) fail('INVARIANT ' + label + ': union 含重复编号');
  if (st.view !== 'both' && st.twice.length !== 0) fail('INVARIANT ' + label + ': 单园视图 twice 必须为空');
  if (st.view !== 'both' && st.union.join(',') !== st.coveredBy[st.view].join(',')) {
    fail('INVARIANT ' + label + ': 单园视图 union 应等于该园 coveredBy');
  }
  for (const list of [st.once, st.twice, st.union]) {
    for (let i = 1; i < list.length; i++) {
      if (!(list[i - 1] < list[i])) fail('INVARIANT ' + label + ': 列表未按编号严格升序');
    }
  }
  for (const id of st.union) if (ALL_IDS.indexOf(id) === -1) fail('INVARIANT ' + label + ': 未知网格编号 ' + id);
  if (st.union.length > ALL_IDS.length) fail('INVARIANT ' + label + ': union 超过总网格数');
}

/* ---------- 第一层：重放 fixtures/expected.json ---------- */
if (!Array.isArray(fixtures) || fixtures.length === 0) fail('fixtures 为空或格式错误: ' + FIXTURE_PATH);
const fixtureSummary = [];
for (const fx of fixtures) {
  const got = Model.computeState(MAP, { view: fx.view, parks: fx.parks });
  compareState(fx.name, got, fx.expected, { checkInvariants: true });
  const brute = bruteState(fx.view, fx.parks);
  compareState(fx.name + ' [brute]', brute, fx.expected, { checkInvariants: false });
  compareState(fx.name + ' [model↔brute]', got, brute, { checkInvariants: false });
  fixtureSummary.push({ name: fx.name, view: fx.view, once: got.totals.once, twice: got.totals.twice, union: got.totals.union });
}

/* ---------- 第二层：半径 × 视图全枚举（整数半径 0–48） ---------- */
const PARKS_DEFAULT = {};
for (const p of MAP.parks) PARKS_DEFAULT[p.id] = { x: p.x, y: p.y, r: p.r };
let sweepStates = 0;

function sweepOne(view, p1, p2) {
  const cfg = { view, parks: { p1, p2 } };
  const got = Model.computeState(MAP, cfg);
  const brute = bruteState(view, cfg.parks);
  sweepStates++;
  compareState('sweep ' + view + ' p1(' + p1.x + ',' + p1.y + ',r' + p1.r + ') p2(' + p2.x + ',' + p2.y + ',r' + p2.r + ')',
    got, brute, { checkInvariants: true });
}

for (const view of Model.VIEWS) {
  for (let r1 = 0; r1 <= 48; r1++) {
    for (let r2 = 0; r2 <= 48; r2++) {
      sweepOne(view,
        { x: PARKS_DEFAULT.p1.x, y: PARKS_DEFAULT.p1.y, r: r1 },
        { x: PARKS_DEFAULT.p2.x, y: PARKS_DEFAULT.p2.y, r: r2 });
    }
  }
}

/* ---------- 第三层：任意圆心偏移（±6 单位）× 非对称半径 ---------- */
for (const view of Model.VIEWS) {
  for (const dx of [-6, 0, 6]) {
    for (const dy of [-6, 0, 6]) {
      for (let r1 = 0; r1 <= 42; r1 += 6) {
        for (let r2 = 0; r2 <= 42; r2 += 6) {
          sweepOne(view,
            { x: PARKS_DEFAULT.p1.x + dx, y: PARKS_DEFAULT.p1.y + dy, r: r1 },
            { x: PARKS_DEFAULT.p2.x - dx, y: PARKS_DEFAULT.p2.y - dy, r: r2 });
        }
      }
    }
  }
}

/* ---------- 第四层：视图切换总数保持（A3） ---------- */
{
  const parks = { p1: { ...PARKS_DEFAULT.p1 }, p2: { ...PARKS_DEFAULT.p2 } };
  const both1 = Model.computeState(MAP, { view: 'both', parks });
  const p1s = Model.computeState(MAP, { view: 'p1', parks });
  const p2s = Model.computeState(MAP, { view: 'p2', parks });
  const both2 = Model.computeState(MAP, { view: 'both', parks });
  if (both1.totals.union !== both2.totals.union) fail('MISMATCH view-switch: 返回双园视图后 union 变化');
  if (both1.totals.once !== p1s.totals.once + p2s.totals.once - 2 * both1.totals.twice) {
    fail('MISMATCH view-switch: once(both) != once(p1)+once(p2)-2*|p1∩p2|');
  }
  if (both1.totals.union !== p1s.totals.union + p2s.totals.union - both1.totals.twice) {
    fail('MISMATCH view-switch: |union| != |p1|+|p2|-|p1∩p2|');
  }
  if (JSON.stringify(both1) !== JSON.stringify(both2)) fail('MISMATCH view-switch: 切换视图往返后状态不可重现');
  const unsorted = Model.computeState({ ...MAP, cells: MAP.cells.slice().reverse() }, { view: 'both', parks });
  if (JSON.stringify(unsorted.once) !== JSON.stringify(both1.once)) fail('MISMATCH order: 输出依赖 cells 输入顺序');
}

/* ---------- 汇总 ---------- */
console.log(JSON.stringify({
  tool: 'verify.cjs',
  node: process.version,
  fixturesFile: path.relative(ROOT, FIXTURE_PATH).replace(/\\/g, '/'),
  fixtures: fixtures.length,
  fixtureTotals: fixtureSummary,
  sweepStates,
  comparisons,
  invariantChecks,
  pass: true
}));
