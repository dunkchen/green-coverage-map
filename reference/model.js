/* 青禾街区 · 覆盖模型（纯函数，不触碰 DOM）
 * 口径：网格中心点到公园圆心的欧氏距离 <= 半径 即算覆盖（边界算入）。
 * 浏览器加载后暴露 globalThis.CoverageModel；Node 环境 require 直接取得同一 API。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CoverageModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PARKS = ['p1', 'p2'];
  var VIEWS = ['p1', 'p2', 'both'];
  // 坐标与半径取 0.5 / 整数刻度，平方距在 IEEE-754 下精确，容差只用来兜底 0.1px 级表示误差
  var EPS = 1e-9;

  function clamp(value, lo, hi) {
    return value < lo ? lo : value > hi ? hi : value;
  }

  function assertView(view) {
    if (VIEWS.indexOf(view) === -1) {
      throw new RangeError('unknown view: ' + view + ' (expected p1 | p2 | both)');
    }
    return view;
  }

  function activeParks(view) {
    assertView(view);
    return view === 'both' ? ['p1', 'p2'] : [view];
  }

  function assertMap(map) {
    if (!map || !map.world || !map.limits || !Array.isArray(map.cells)) {
      throw new TypeError('computeState(map, cfg): map must be the QINGHE_MAP object');
    }
  }

  /* 单个网格是否被单个公园覆盖（边界算入）。cell/park 都只读 x、y、r。 */
  function covers(cell, park) {
    var dx = cell.x - park.x;
    var dy = cell.y - park.y;
    return dx * dx + dy * dy <= park.r * park.r + EPS;
  }

  function distance(cell, park) {
    return Math.hypot(cell.x - park.x, cell.y - park.y);
  }

  /* 网格恰好落在服务圈边界上（距离等于半径，1e-6 容差只用于读数展示）。 */
  function isBoundary(cell, park) {
    return Math.abs(distance(cell, park) - park.r) <= 1e-6;
  }

  /* 把任意输入规整成合法配置：坐标夹在世界矩形内，半径夹在 limits 内。 */
  function normalizeConfig(map, cfg) {
    var view = assertView(cfg && cfg.view);
    var parks = {};
    PARKS.forEach(function (id) {
      var fallback = map.parks && map.parks.filter(function (p) { return p.id === id; })[0];
      var src = (cfg.parks && cfg.parks[id]) || {};
      var x = Number.isFinite(Number(src.x)) ? Number(src.x) : (fallback ? fallback.x : 0);
      var y = Number.isFinite(Number(src.y)) ? Number(src.y) : (fallback ? fallback.y : 0);
      var r = Number.isFinite(Number(src.r)) ? Number(src.r) : (fallback ? fallback.r : 0);
      parks[id] = {
        x: clamp(x, 0, map.world.w),
        y: clamp(y, 0, map.world.h),
        r: clamp(r, map.limits.rMin, map.limits.rMax)
      };
    });
    return { view: view, active: activeParks(view), parks: parks };
  }

  /* 核心入口。
   * cfg = { view: 'p1' | 'p2' | 'both', parks: { p1: {x, y, r}, p2: {x, y, r} } }
   * 返回：
   *   view       当前视图
   *   active     参与统计的公园 id 数组
   *   parks      规整后的两园参数 { p1:{x,y,r}, p2:{x,y,r} }
   *   coveredBy  每个公园自身覆盖的网格编号（与视图无关）{ p1:[...], p2:[...] }
   *   once       当前视图下恰好被一处覆盖的网格编号（升序）
   *   twice      当前视图下同时被两处覆盖的网格编号（升序；单园视图恒为空）
   *   union      当前视图下被至少一处覆盖的网格编号（升序，去重）
   *   totals     { once, twice, union, p1, p2 } 计数；once + twice === union
   */
  function computeState(map, cfg) {
    assertMap(map);
    var norm = normalizeConfig(map, cfg);

    var hitsById = {};
    var coveredBy = { p1: [], p2: [] };
    PARKS.forEach(function (pid) {
      map.cells.forEach(function (cell) {
        if (covers(cell, norm.parks[pid])) {
          coveredBy[pid].push(cell.id);
          hitsById[cell.id] = (hitsById[cell.id] || 0) + (norm.active.indexOf(pid) !== -1 ? 1 : 0);
        }
      });
    });

    var once = [];
    var twice = [];
    var union = [];
    map.cells.forEach(function (cell) {
      var hits = hitsById[cell.id] || 0;
      if (hits <= 0) return;
      union.push(cell.id);
      if (hits === 1) once.push(cell.id);
      else twice.push(cell.id);
    });

    // 输出与 cells 的输入顺序无关
    once.sort();
    twice.sort();
    union.sort();
    coveredBy.p1.sort();
    coveredBy.p2.sort();

    return {
      view: norm.view,
      active: norm.active.slice(),
      parks: norm.parks,
      coveredBy: coveredBy,
      once: once,
      twice: twice,
      union: union,
      totals: {
        once: once.length,
        twice: twice.length,
        union: union.length,
        p1: coveredBy.p1.length,
        p2: coveredBy.p2.length
      }
    };
  }

  return {
    PARKS: PARKS,
    VIEWS: VIEWS,
    clamp: clamp,
    activeParks: activeParks,
    covers: covers,
    distance: distance,
    isBoundary: isBoundary,
    normalizeConfig: normalizeConfig,
    computeState: computeState
  };
});
