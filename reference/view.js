/* 青禾街区 · 视图与交互（原生 SVG / Pointer Events / rAF，无第三方依赖）
 * 所有覆盖数字都来自 CoverageModel.computeState；本文件只负责把状态画到 DOM 上。
 */
(function () {
  'use strict';

  var MAP = window.QINGHE_MAP;
  var Model = window.CoverageModel;
  if (!MAP || !Model) throw new Error('需要先加载 ../inputs/map.js 与 model.js');

  var NS = 'http://www.w3.org/2000/svg';
  var W = MAP.world.w;
  var H = MAP.world.h;
  var LIMITS = MAP.limits;
  var PARKS = Model.PARKS;
  var HIT = 4.4;                // 手柄命中半径（地图单位）
  var TILE = 7;                 // 网格方块边长
  var DIAG = Math.SQRT1_2;      // 半径手柄放在服务圈东北 45° 处，避开网格中心点
  var DEFAULT_DETAIL = '悬停网格查看距离，点击可把详情固定在这里。';

  var svg = document.getElementById('map');
  var stage = document.getElementById('map-stage');
  var tip = document.getElementById('tip');
  var detailEl = document.getElementById('cell-detail');

  var blockName = {};
  MAP.blocks.forEach(function (b) { blockName[b.id] = b.name; });
  var cellById = {};
  MAP.cells.forEach(function (c) { cellById[c.id] = c; });
  var parkMeta = {};
  MAP.parks.forEach(function (p) { parkMeta[p.id] = p; });

  /* ---------- 状态 ---------- */
  var state = {
    view: 'both',
    parks: {
      p1: { x: MAP.parks[0].x, y: MAP.parks[0].y, r: MAP.parks[0].r },
      p2: { x: MAP.parks[1].x, y: MAP.parks[1].y, r: MAP.parks[1].r }
    },
    zoom: { x: 0, y: 0, w: W, h: H },   // 当前 viewBox
    anim: null,                          // { startedAt, phase, active, to, raf }
    drag: null,                          // { kind, park, startX, startY, startView, moved }
    ignoreClick: false,
    selected: null,                      // 固定的网格 id
    hover: null                          // 正在悬停的网格 id
  };
  var lastState = null;                  // 最近一次 paint 的模型输出
  var els = { cells: {}, service: {}, centerHandle: {}, radiusHandle: {} };

  /* ---------- 小工具 ---------- */
  function svgEl(name, attrs, parent) {
    var node = document.createElementNS(NS, name);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(node);
    return node;
  }
  function fmt(n) { return String(Math.round(n * 1000) / 1000); }
  function snap(v) { return Math.round(v * 2) / 2; }
  function px(id) { var n = document.getElementById(id); return n ? n.textContent.trim() : ''; }
  function isActive(pid) { return lastState ? lastState.active.indexOf(pid) !== -1 : true; }

  /* ---------- 构建 SVG 骨架 ---------- */
  function buildMap() {
    svgEl('rect', { 'class': 'map-bg', x: 0, y: 0, width: W, height: H }, svg);

    var gBlocks = svgEl('g', { 'class': 'layer-blocks', 'aria-hidden': 'true' }, svg);
    MAP.blocks.forEach(function (b) {
      svgEl('polygon', {
        'class': 'block',
        points: b.points.map(function (p) { return p[0] + ',' + p[1]; }).join(' '),
        'data-block': b.id
      }, gBlocks);
    });

    var gService = svgEl('g', { 'class': 'layer-service', 'aria-hidden': 'true' }, svg);
    PARKS.forEach(function (pid) {
      var p = state.parks[pid];
      els.service[pid] = svgEl('circle', {
        'class': 'service ' + pid,
        'data-park': pid,
        cx: fmt(p.x), cy: fmt(p.y), r: fmt(p.r)
      }, gService);
    });

    var gCells = svgEl('g', { 'class': 'layer-cells' }, svg);
    MAP.cells.forEach(function (c) {
      var g = svgEl('g', {
        'class': 'cell',
        'data-id': c.id,
        'data-state': 'none',
        transform: 'translate(' + fmt(c.x) + ' ' + fmt(c.y) + ')'
      }, gCells);
      svgEl('rect', { 'class': 'cell-box', x: -TILE / 2, y: -TILE / 2, width: TILE, height: TILE, rx: 1.6 }, g);
      svgEl('circle', { 'class': 'pip', cx: 2.35, cy: -2.35, r: 0.85 }, g);
      var t = svgEl('text', { 'class': 'cell-id', x: 0, y: 0.85, 'text-anchor': 'middle' }, g);
      t.textContent = c.id;
      els.cells[c.id] = g;
    });

    var gHandles = svgEl('g', { 'class': 'layer-handles' }, svg);
    PARKS.forEach(function (pid) {
      var p = state.parks[pid];

      var hc = svgEl('g', {
        'class': 'handle center ' + pid,
        'data-handle': 'center',
        'data-park': pid,
        transform: 'translate(' + fmt(p.x) + ' ' + fmt(p.y) + ')',
        role: 'slider',
        'aria-label': parkMeta[pid].name + '圆心手柄'
      }, gHandles);
      svgEl('circle', { 'class': 'hit', cx: 0, cy: 0, r: HIT }, hc);
      svgEl('circle', { 'class': 'ring', cx: 0, cy: 0, r: 2.45 }, hc);
      svgEl('circle', { 'class': 'dot', cx: 0, cy: 0, r: 0.95 }, hc);
      els.centerHandle[pid] = hc;

      var hr = svgEl('g', {
        'class': 'handle radius ' + pid,
        'data-handle': 'radius',
        'data-park': pid,
        transform: 'translate(' + fmt(p.x + p.r * DIAG) + ' ' + fmt(p.y - p.r * DIAG) + ')',
        role: 'slider',
        'aria-label': parkMeta[pid].name + '半径手柄'
      }, gHandles);
      svgEl('circle', { 'class': 'hit', cx: 0, cy: 0, r: HIT }, hr);
      svgEl('rect', { 'class': 'grip', x: -1.6, y: -1.6, width: 3.2, height: 3.2, rx: 0.75, transform: 'rotate(45)' }, hr);
      svgEl('circle', { 'class': 'grip-dot', cx: 0, cy: 0, r: 0.55 }, hr);
      els.radiusHandle[pid] = hr;
    });
  }

  /* ---------- 覆盖状态计算（唯一真源：Model.computeState） ---------- */
  function effectiveParks() {
    var out = {};
    var a = state.anim;
    PARKS.forEach(function (pid) {
      var base = state.parks[pid];
      var r = base.r;
      if (a && a.active.indexOf(pid) !== -1) {
        var eased = 1 - Math.pow(1 - a.phase, 3);   // easeOutCubic：先快后缓
        r = a.to[pid] * eased;
      }
      out[pid] = { x: base.x, y: base.y, r: r };
    });
    return out;
  }

  /* ---------- 文案 ---------- */
  function describedCell(id) {
    var cell = cellById[id];
    var st = lastState;
    var status = st.twice.indexOf(id) !== -1 ? 'twice' : (st.once.indexOf(id) !== -1 ? 'once' : 'none');
    var label = { none: '未覆盖', once: '单园覆盖', twice: '双园共享' }[status];
    var dists = st.active.map(function (pid) {
      var park = st.parks[pid];
      var d = Model.distance(cell, park);
      return {
        pid: pid,
        name: parkMeta[pid].name,
        value: d.toFixed(1) + (Model.isBoundary(cell, park) ? '（边界）' : '')
      };
    });
    var flat = id + ' · ' + blockName[cell.block] + ' · ' + label + ' · (' + cell.x + ', ' + cell.y + ')' +
      dists.map(function (x) { return ' · ' + x.name + ' ' + x.value; }).join('');
    return { id: id, block: blockName[cell.block], label: label, status: status, dists: dists, flat: flat };
  }

  function renderDetail(id) {
    if (!detailEl) return;
    if (!id || !cellById[id] || !lastState) {
      detailEl.textContent = DEFAULT_DETAIL;
      detailEl.classList.remove('is-pinned');
      return;
    }
    detailEl.textContent = describedCell(id).flat;
    detailEl.classList.add('is-pinned');
  }

  /* ---------- 渲染 ---------- */
  var listCache = { once: '', twice: '' };

  function renderList(el, ids, cacheKey) {
    var sig = ids.join(',');
    if (listCache[cacheKey] === sig) return;
    listCache[cacheKey] = sig;
    if (!el) return;
    el.textContent = '';
    if (!ids.length) {
      var li0 = document.createElement('li');
      li0.className = 'empty';
      li0.textContent = '无';
      el.appendChild(li0);
      return;
    }
    ids.forEach(function (id) {
      var li = document.createElement('li');
      li.setAttribute('data-id', id);
      li.textContent = id;
      el.appendChild(li);
    });
  }

  function paint() {
    var eff = effectiveParks();
    var st = Model.computeState(MAP, { view: state.view, parks: eff });
    lastState = st;

    var onceSet = {}, twiceSet = {};
    st.once.forEach(function (id) { onceSet[id] = true; });
    st.twice.forEach(function (id) { twiceSet[id] = true; });

    PARKS.forEach(function (pid) {
      var active = st.active.indexOf(pid) !== -1;
      var p = st.parks[pid];
      var circle = els.service[pid];
      circle.setAttribute('cx', fmt(p.x));
      circle.setAttribute('cy', fmt(p.y));
      circle.setAttribute('r', fmt(p.r));
      circle.classList.toggle('off', !active);

      var hc = els.centerHandle[pid];
      hc.setAttribute('transform', 'translate(' + fmt(p.x) + ' ' + fmt(p.y) + ')');
      hc.classList.toggle('off', !active);

      var hr = els.radiusHandle[pid];
      hr.setAttribute('transform', 'translate(' + fmt(p.x + p.r * DIAG) + ' ' + fmt(p.y - p.r * DIAG) + ')');
      hr.classList.toggle('off', !active);

      var target = state.parks[pid];
      var centerOut = document.getElementById('center-' + pid);
      if (centerOut) centerOut.textContent = target.x.toFixed(1) + ', ' + target.y.toFixed(1);
      var rOut = document.getElementById('radius-' + pid);
      if (rOut) rOut.textContent = String(Math.round(p.r));
      var mOut = document.getElementById('radius-m-' + pid);
      if (mOut) mOut.textContent = String(Math.round(p.r) * MAP.world.unitMeters);
      var pCount = document.getElementById('park-count-' + pid);
      if (pCount) pCount.textContent = String(st.totals[pid]);

      var slider = document.getElementById('slider-' + pid);
      if (slider && state.anim === null && Number(slider.value) !== target.r) slider.value = String(target.r);
    });

    MAP.cells.forEach(function (c) {
      var g = els.cells[c.id];
      var want = twiceSet[c.id] ? 'twice' : (onceSet[c.id] ? 'once' : 'none');
      if (g.getAttribute('data-state') !== want) g.setAttribute('data-state', want);
      g.classList.toggle('selected', state.selected === c.id);
      g.classList.toggle('hover', state.hover === c.id);
    });

    setText('count-once', st.totals.once);
    setText('count-twice', st.totals.twice);
    setText('count-union', st.totals.union);
    renderList(document.getElementById('list-once'), st.once, 'once');
    renderList(document.getElementById('list-twice'), st.twice, 'twice');

    Array.prototype.forEach.call(document.querySelectorAll('.segmented button[data-view]'), function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-view') === state.view ? 'true' : 'false');
    });
    svg.setAttribute('data-view', state.view);
    if (state.anim) svg.setAttribute('data-animating', '1');
    else svg.removeAttribute('data-animating');

    renderDetail(state.selected);
  }

  function setText(id, value) {
    var n = document.getElementById(id);
    if (n) n.textContent = String(value);
  }

  /* ---------- 视口：缩放 / 平移 ---------- */
  function clampZoom(z) {
    var minW = W / LIMITS.zoomMax;
    z.w = Math.min(Math.max(z.w, minW), W);
    z.h = z.w * H / W;
    z.x = Math.min(Math.max(z.x, 0), W - z.w);
    z.y = Math.min(Math.max(z.y, 0), H - z.h);
    return z;
  }

  function applyViewBox(z) {
    state.zoom = z;
    svg.setAttribute('viewBox', fmt(z.x) + ' ' + fmt(z.y) + ' ' + fmt(z.w) + ' ' + fmt(z.h));
    setText('zoom-level', Math.round(W / z.w * 100) + '%');
  }

  function zoomAt(factor, mx, my) {
    var z = state.zoom;
    var nextW = Math.min(Math.max(z.w / factor, W / LIMITS.zoomMax), W);
    var nextH = nextW * H / W;
    var zx = mx - (mx - z.x) * (nextW / z.w);
    var zy = my - (my - z.y) * (nextH / z.h);
    applyViewBox(clampZoom({ x: zx, y: zy, w: nextW, h: nextH }));
  }

  function resetZoom() {
    applyViewBox({ x: 0, y: 0, w: W, h: H });
  }

  function toMap(clientX, clientY) {
    var pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    var m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    var q = pt.matrixTransform(m.inverse());
    return { x: q.x, y: q.y };
  }

  function toScreen(mx, my) {
    var pt = svg.createSVGPoint();
    pt.x = mx;
    pt.y = my;
    var q = pt.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }

  /* ---------- 动画：服务圈从 0 扩张到当前半径 ---------- */
  function stopAnim() {
    if (state.anim) {
      cancelAnimationFrame(state.anim.raf);
      state.anim = null;
    }
  }

  function animFrame(ts) {
    var a = state.anim;
    if (!a) return;
    if (a.startedAt === null) a.startedAt = ts;
    a.phase = Math.min(1, Math.max(0, (ts - a.startedAt) / LIMITS.animMs));
    if (a.phase < 1) {
      a.raf = requestAnimationFrame(animFrame);
    } else {
      state.anim = null;   // 下一帧按目标半径绘制，保证终值与拖动/滑块结果一致
    }
    paint();
  }

  function toggleAnim() {
    if (state.anim) { stopAnim(); paint(); return; }
    var active = Model.activeParks(state.view);
    var to = {};
    active.forEach(function (pid) { to[pid] = state.parks[pid].r; });
    state.anim = { startedAt: null, phase: 0, active: active, to: to, raf: 0 };
    paint();
    state.anim.raf = requestAnimationFrame(animFrame);
  }

  /* ---------- 工具提示 ---------- */
  function hideTip() {
    tip.hidden = true;
    if (state.hover) {
      var old = els.cells[state.hover];
      if (old) old.classList.remove('hover');
      state.hover = null;
    }
  }

  function showTip(id, clientX, clientY) {
    if (!cellById[id] || !lastState) return;
    if (state.hover !== id) {
      if (state.hover && els.cells[state.hover]) els.cells[state.hover].classList.remove('hover');
      state.hover = id;
      if (els.cells[id]) els.cells[id].classList.add('hover');
    }
    var info = describedCell(id);
    tip.innerHTML =
      '<strong>' + info.id + '</strong>' +
      '<span class="tip-state ' + info.status + '">' + info.label + '</span>' +
      '<p class="tip-meta">' + info.block + ' · 坐标 (' + cellById[id].x + ', ' + cellById[id].y + ')</p>' +
      info.dists.map(function (d) {
        return '<p class="tip-row"><i class="dot ' + d.pid + '"></i>' + d.name + ' ' + d.value + '</p>';
      }).join('');
    tip.hidden = false;

    var rect = stage.getBoundingClientRect();
    var w = tip.offsetWidth;
    var h = tip.offsetHeight;
    var left = clientX - rect.left + 16;
    var top = clientY - rect.top - h - 12;
    if (top < 8) top = clientY - rect.top + 20;
    left = Math.min(Math.max(left, 8), Math.max(8, rect.width - w - 8));
    top = Math.min(Math.max(top, 8), Math.max(8, rect.height - h - 8));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  /* ---------- 指针交互：拖圆心 / 拖半径 / 平移底图 ---------- */
  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    state.ignoreClick = false;
    var target = e.target;
    var handle = target && target.closest ? target.closest('[data-handle]') : null;
    hideTip();
    if (handle) {
      var pid = handle.getAttribute('data-park');
      var kind = handle.getAttribute('data-handle');
      if (!isActive(pid) || state.anim) return;
      state.drag = { kind: kind, park: pid, startX: e.clientX, startY: e.clientY, moved: 0 };
      svg.classList.add('is-dragging');
      return;
    }
    state.drag = {
      kind: 'pan', startX: e.clientX, startY: e.clientY, moved: 0,
      startView: { x: state.zoom.x, y: state.zoom.y, w: state.zoom.w, h: state.zoom.h }
    };
    svg.classList.add('is-panning');
  }

  function onPointerMove(e) {
    var d = state.drag;
    if (!d) return;
    var dxPx = e.clientX - d.startX;
    var dyPx = e.clientY - d.startY;
    d.moved = Math.max(d.moved, Math.hypot(dxPx, dyPx));

    if (d.kind === 'pan') {
      var rect = svg.getBoundingClientRect();
      var unitsPerPx = d.startView.w / Math.max(1, rect.width);
      applyViewBox(clampZoom({
        x: d.startView.x - dxPx * unitsPerPx,
        y: d.startView.y - dyPx * unitsPerPx,
        w: d.startView.w, h: d.startView.h
      }));
      return;
    }

    var p = toMap(e.clientX, e.clientY);
    if (d.kind === 'center') {
      state.parks[d.park].x = snap(Math.min(Math.max(p.x, 0), W));
      state.parks[d.park].y = snap(Math.min(Math.max(p.y, 0), H));
    } else if (d.kind === 'radius') {
      var c = state.parks[d.park];
      var r = Math.round(Math.hypot(p.x - c.x, p.y - c.y));
      state.parks[d.park].r = Math.min(Math.max(r, LIMITS.rMin), LIMITS.rMax);
    }
    paint();
  }

  function onPointerUp() {
    var d = state.drag;
    if (!d) return;
    state.ignoreClick = d.moved > 4;
    state.drag = null;
    svg.classList.remove('is-dragging', 'is-panning');
  }

  function onSvgPointerMove(e) {
    if (state.drag) return;
    var cell = e.target && e.target.closest ? e.target.closest('.cell') : null;
    if (cell) showTip(cell.getAttribute('data-id'), e.clientX, e.clientY);
    else if (state.hover) hideTip();
  }

  function onSvgClick(e) {
    if (state.ignoreClick) { state.ignoreClick = false; return; }
    var cell = e.target && e.target.closest ? e.target.closest('.cell') : null;
    var id = cell ? cell.getAttribute('data-id') : null;
    state.selected = (id && state.selected !== id) ? id : null;   // 同一网格再点一次取消固定
    paint();
  }

  function onWheel(e) {
    e.preventDefault();
    var p = toMap(e.clientX, e.clientY);
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, p.x, p.y);
  }

  /* ---------- 绑定控件 ---------- */
  function bind() {
    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onSvgPointerMove);
    svg.addEventListener('pointerleave', function () { if (!state.drag) hideTip(); });
    svg.addEventListener('click', onSvgClick);
    svg.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    Array.prototype.forEach.call(document.querySelectorAll('.segmented button[data-view]'), function (btn) {
      btn.addEventListener('click', function () {
        var view = btn.getAttribute('data-view');
        if (view === state.view) return;
        stopAnim();
        Model.activeParks(view);       // 非法视图直接抛错
        state.view = view;
        paint();
      });
    });

    PARKS.forEach(function (pid) {
      var slider = document.getElementById('slider-' + pid);
      if (!slider) return;
      slider.min = String(LIMITS.rMin);
      slider.max = String(LIMITS.rMax);
      slider.step = '1';
      slider.value = String(state.parks[pid].r);
      slider.addEventListener('input', function () {
        stopAnim();
        var r = Math.round(Number(slider.value));
        state.parks[pid].r = Math.min(Math.max(r, LIMITS.rMin), LIMITS.rMax);
        paint();
      });
    });

    document.getElementById('zoom-in').addEventListener('click', function () {
      var z = state.zoom;
      zoomAt(1.25, z.x + z.w / 2, z.y + z.h / 2);
    });
    document.getElementById('zoom-out').addEventListener('click', function () {
      var z = state.zoom;
      zoomAt(1 / 1.25, z.x + z.w / 2, z.y + z.h / 2);
    });
    document.getElementById('zoom-reset').addEventListener('click', resetZoom);
    document.getElementById('play-expand').addEventListener('click', toggleAnim);
  }

  /* ---------- 页内自检（#test） ---------- */
  function runSelfTest() {
    var out = document.createElement('pre');
    out.id = 'test-output';
    out.className = 'test-output';
    document.body.appendChild(out);

    var lines = [];
    var total = 0;
    var failed = 0;
    var EXPECTED = 8;

    function record(code, cond, detail) {
      total++;
      if (!cond) failed++;
      lines.push((cond ? 'PASS ' : 'FAIL ') + code + ' ' + detail);
      out.textContent = lines.join('\n') + '\n…';
      document.documentElement.removeAttribute('data-test');
    }
    function txt(sel) { var n = document.querySelector(sel); return n ? n.textContent.trim() : ''; }
    function ids(sel) {
      return Array.prototype.map.call(document.querySelectorAll(sel + ' li[data-id]'), function (li) {
        return li.getAttribute('data-id');
      });
    }
    function cellState(id) {
      var n = document.querySelector('.cell[data-id="' + id + '"]');
      return n ? n.getAttribute('data-state') : 'missing';
    }
    function click(el) { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); }
    function setSlider(pid, v) {
      var s = document.getElementById('slider-' + pid);
      s.value = String(v);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function pointer(type, target, x, y) {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y,
        pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0,
        buttons: type === 'pointerup' ? 0 : 1
      }));
    }
    function screenOf(mx, my) { return toScreen(mx, my); }
    function dragHandle(handle, from, to) {
      var a = screenOf(from[0], from[1]);
      var b = screenOf(to[0], to[1]);
      pointer('pointerdown', handle, a.x, a.y);
      pointer('pointermove', window, (a.x + b.x) / 2, (a.y + b.y) / 2);
      pointer('pointermove', window, b.x, b.y);
      pointer('pointerup', window, b.x, b.y);
    }
    function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
    function totalsAre(a, b, c) {
      return txt('#count-once') === String(a) && txt('#count-twice') === String(b) && txt('#count-union') === String(c);
    }

    async function run() {
      try {
        /* T1 默认双园状态 */
        record('T1', totalsAre(22, 2, 24) &&
          ids('#list-twice').join(',') === 'R26,R35' && ids('#list-once').length === 22 &&
          cellState('R26') === 'twice' && cellState('R35') === 'twice' &&
          cellState('R22') === 'once' && cellState('R01') === 'none' &&
          txt('#center-p1') === '42.0, 33.0' && txt('#radius-p1') === '24' &&
          txt('#radius-p2') === '24' && txt('#zoom-level') === '100%',
          '默认双园 22/2/24，交叠 R26,R35，读数 42.0, 33.0 与 24');

        /* T2 边界网格算入 */
        var boundary = ['R04', 'R22', 'R44', 'R17', 'R39', 'R57'];
        record('T2', boundary.every(function (id) { return cellState(id) === 'once'; }) &&
          cellState('R26') === 'twice' && cellState('R08') === 'none' && cellState('R30') === 'none',
          '半径 24 的 8 个边界网格均在覆盖内（含 R26 双园共享），圈外 R08/R30 未覆盖');

        /* T3 三视图切换与总数保持 */
        var btnP1 = document.querySelector('.segmented button[data-view="p1"]');
        var btnP2 = document.querySelector('.segmented button[data-view="p2"]');
        var btnBoth = document.querySelector('.segmented button[data-view="both"]');
        click(btnP1);
        var s1 = totalsAre(13, 0, 13) && txt('#list-twice') === '无' &&
          els.service.p2.classList.contains('off') && els.centerHandle.p2.classList.contains('off') &&
          btnP1.getAttribute('aria-pressed') === 'true';
        click(btnP2);
        var s2 = totalsAre(13, 0, 13) && ids('#list-once').join(',') === 'R17,R26,R27,R28,R35,R36,R37,R38,R39,R46,R47,R48,R57' &&
          els.service.p1.classList.contains('off') && !els.service.p2.classList.contains('off');
        click(btnBoth);
        var s3 = totalsAre(22, 2, 24) && ids('#list-twice').join(',') === 'R26,R35' &&
          !els.service.p1.classList.contains('off') && !els.service.p2.classList.contains('off');
        record('T3', s1 && s2 && s3, '单园各 13/0/13，双园回到 22/2/24，隐藏视图的服务圈与手柄带 off');

        /* T4 半径滑块与单侧边界变化 */
        setSlider('p1', 23);
        var s4 = totalsAre(20, 1, 21) && ids('#list-twice').join(',') === 'R35' && txt('#radius-p1') === '23';
        setSlider('p1', 24);
        record('T4', s4 && totalsAre(22, 2, 24), '梧桐 24→23：20/1/21 且仅剩 R35 共享；回到 24：22/2/24');

        /* T5 拖动圆心：移动到 (54,57) 再拖回 */
        dragHandle(els.centerHandle.p1, [42, 33], [54, 57]);
        var s5a = txt('#center-p1') === '54.0, 57.0' && totalsAre(18, 4, 22) &&
          ids('#list-twice').join(',') === 'R35,R36,R46,R47' &&
          els.service.p1.getAttribute('cx') === '54' && els.service.p1.getAttribute('cy') === '57';
        dragHandle(els.centerHandle.p1, [54, 57], [42, 33]);
        record('T5', s5a && txt('#center-p1') === '42.0, 33.0' && totalsAre(22, 2, 24),
          '拖梧桐圆心到 (54,57)：18/4/22，交叠 R35,R36,R46,R47；拖回 42,33 恢复 22/2/24');

        /* T6 拖动半径手柄：收到 12 */
        dragHandle(els.radiusHandle.p1, [42 + 24 * DIAG, 33 - 24 * DIAG], [42 + 12 * DIAG, 33 - 12 * DIAG]);
        var s6 = txt('#radius-p1') === '12' && document.getElementById('slider-p1').value === '12' &&
          totalsAre(18, 0, 18) && els.service.p1.getAttribute('r') === '12';
        setSlider('p1', 24);
        record('T6', s6 && totalsAre(22, 2, 24) && txt('#radius-p1') === '24',
          '半径手柄拖到 12：18/0/18 且滑块同步为 12；滑块回 24 恢复 22/2/24');

        /* T7 缩放 + 平移下坐标与计数 */
        click(document.getElementById('zoom-in'));
        click(document.getElementById('zoom-in'));
        var zoomed = txt('#zoom-level') === '156%' && totalsAre(22, 2, 24);
        var mid = screenOf(60, 45);
        pointer('pointerdown', svg, mid.x, mid.y);
        pointer('pointermove', window, mid.x + 60, mid.y + 30);
        pointer('pointerup', window, mid.x + 60, mid.y + 30);
        var panned = totalsAre(22, 2, 24);
        dragHandle(els.centerHandle.p1, [42, 33], [54, 57]);
        var draggedZoomed = txt('#center-p1') === '54.0, 57.0' && totalsAre(18, 4, 22);
        dragHandle(els.centerHandle.p1, [54, 57], [42, 33]);
        click(document.getElementById('zoom-reset'));
        record('T7', zoomed && panned && draggedZoomed && txt('#zoom-level') === '100%' &&
          txt('#center-p1') === '42.0, 33.0' && totalsAre(22, 2, 24),
          '156% 放大并平移 60/30px 后仍 22/2/24；放大态拖圆心到 (54,57) 得 18/4/22；重置回 100% 与 22/2/24');

        /* T8 扩张演示动画 */
        click(document.getElementById('play-expand'));
        await sleep(500);
        var animating = svg.getAttribute('data-animating') === '1';
        var midUnion = Number(txt('#count-union'));
        var waited = 0;
        while (svg.hasAttribute('data-animating') && waited < 4000) { await sleep(100); waited += 100; }
        record('T8', animating && midUnion < 24 && midUnion >= 1 && waited < 4000 &&
          !svg.hasAttribute('data-animating') && totalsAre(22, 2, 24) &&
          els.service.p1.getAttribute('r') === '24' && els.service.p2.getAttribute('r') === '24',
          '播放 0.5s 时扩张中并集 ' + midUnion + '<24；结束后回 22/2/24 且两圈半径 24');
      } catch (err) {
        total++;
        failed++;
        lines.push('FAIL Z0 unexpected error: ' + (err && err.message ? err.message : String(err)));
      }

      var pass = failed === 0 && total === EXPECTED;
      out.textContent = lines.join('\n') + '\nRESULT ' + (total - failed) + '/' + total + ' ' + (pass ? 'PASS' : 'FAIL');
      document.documentElement.dataset.test = pass ? 'pass' : 'fail';
    }

    run();
  }

  /* ---------- 启动 ---------- */
  buildMap();
  bind();
  applyViewBox({ x: 0, y: 0, w: W, h: H });
  paint();

  // 调试/取证用只读快照（不属于验收契约）
  window.QINGHE_APP = {
    snapshot: function () {
      return {
        view: state.view,
        parks: { p1: Object.assign({}, state.parks.p1), p2: Object.assign({}, state.parks.p2) },
        zoom: Object.assign({}, state.zoom),
        selected: state.selected
      };
    },
    toScreen: toScreen
  };

  if (location.hash === '#test') runSelfTest();
})();
