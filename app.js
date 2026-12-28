/*
 * Copyright (c) 2026 foster-hearable
 * Licensed under the MIT License. See LICENSE for details.
 */
'use strict';
// ---- 定数 ----
const MAX_SPAN = 10 * 3600 * 1000; // 最大表示時間 10時間
const MIN_SPAN = 1000;             // 最小表示時間 1秒
const COLORS = ['#e6194b','#3cb44b','#4363d8','#f58231','#911eb4','#008080','#9a6324','#808000','#800000','#000075','#f032e6','#555'];
const ML = 70, MR = 14, MT = 8, MB = 22; // プロット余白（全段で共通）

// ---- ファイル名による加工設定 ----
// ファイル名: robin22_<種別>_<YYYYMMDD>_<HHMMSS>.csv
const TYPES = [
  {key:'compass', label:'compass', exclude:[], visible:null},
  {key:'gyro', label:'gyro/accl', exclude:['Position'], visible:null},
  {key:'heart_rate', label:'heart_rate', exclude:['Flags'], visible:null},
  {key:'ppg', label:'ppg', exclude:[], visible:null},
  {key:'temperature', label:'temperature', exclude:['Temperature Raw', 'VThm Raw', 'Vref ADC Reading Value'], visible:null},
  {key:'touch', label:'touch', exclude:[], visible:null, events:['Earbud Proximity State', 'Peer State']},
  {key:'device', label:'device', exclude:[], visible:null, table:true},
];
const NAME_RE = /^robin22_(gyro|compass|ppg|heart_rate|temperature|touch|device)_(\d{8})_(\d{6})\.csv$/i;
function detectType(name){
  const m = name.match(NAME_RE);
  if (m) return TYPES.find(t => t.key === m[1].toLowerCase());
  const n = name.toLowerCase();
  return TYPES.find(t => n.includes('_' + t.key + '_')) ||
    {key:'generic', label:'その他', exclude:[], visible:null};
}

// ---- 状態 ----
const panels = [];
let gMin = Infinity, gMax = -Infinity;
let vStart = 0, vEnd = 0;
const $ = id => document.getElementById(id);

// ---- 時刻 ----
// "YYYY-MM-DD HH:MM:SS.mmm" を壁時計時刻のままUTCとして保持し、表示もUTCで行う
function parseTs(s){
  if (s.length < 19) return NaN;
  const c = i => s.charCodeAt(i) - 48;
  const y = c(0)*1000 + c(1)*100 + c(2)*10 + c(3), mo = c(5)*10 + c(6), d = c(8)*10 + c(9);
  const h = c(11)*10 + c(12), mi = c(14)*10 + c(15), se = c(17)*10 + c(18);
  let ms = 0;
  if (s.charCodeAt(19) === 46) ms = +s.slice(20, 23).padEnd(3, '0');
  return Date.UTC(y, mo - 1, d, h, mi, se, ms);
}
const p2 = n => String(n).padStart(2, '0');
function fmtTime(t, withMs){
  const d = new Date(t);
  let s = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
  if (withMs) s += '.' + String(d.getUTCMilliseconds()).padStart(3, '0');
  return s;
}
function fmtDateTime(t){
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${fmtTime(t, true)}`;
}

// ---- CSV読み込み(ストリーミング) ----
async function loadCsv(file, type, onProgress){
  const reader = file.stream().getReader();
  const dec = new TextDecoder('utf-8');
  let rest = '', header = null, ncol = 0, numIdx = null;
  let cap = 1 << 16, n = 0;
  let times = new Float64Array(cap), cols = [];
  const rows = [];
  const events = (type.events || []).map(name => ({name, col: -1, idx: [], val: [], last: null}));
  const grow = () => {
    cap *= 2;
    const t = new Float64Array(cap); t.set(times); times = t;
    cols = cols.map(a => { const b = new Float32Array(cap); b.set(a); return b; });
  };
  const addRow = line => {
    if (!line) return;
    const parts = line.split(',');
    if (type.table) { rows.push(parts); return; }
    const t = parseTs(parts[0]);
    if (isNaN(t)) return;
    if (numIdx === null) { // 最初のデータ行で数値列を判定
      numIdx = [];
      for (let i = 1; i < ncol; i++) {
        if (header[i] === '' || type.exclude.includes(header[i])) continue;
        if (!isNaN(parseFloat(parts[i]))) numIdx.push(i);
      }
      cols = numIdx.map(() => new Float32Array(cap));
    }
    if (n >= cap) grow();
    for (const ev of events) {
      if (ev.col < 0) ev.col = header.indexOf(ev.name);
      if (ev.col < 0) continue;
      const v = (parts[ev.col] || '').trim();
      if (v !== ev.last) { ev.idx.push(n); ev.val.push(v); ev.last = v; }
    }
    times[n] = t;
    for (let k = 0; k < numIdx.length; k++) cols[k][n] = parseFloat(parts[numIdx[k]]);
    n++;
  };
  const handleLine = line => {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (header === null) {
      // ヘッダー行末尾に最初のデータ行が連結されているファイルへの対応
      const m = line.match(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?,.*$/);
      let head = line, data = null;
      if (m && m.index > 0) { head = line.slice(0, m.index); data = m[0]; }
      header = head.split(',').map(s => s.trim());
      ncol = header.length;
      if (data !== null) addRow(data);
      return;
    }
    addRow(line);
  };
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    rest += dec.decode(value, {stream: true});
    let s = 0, i;
    while ((i = rest.indexOf('\n', s)) >= 0) { handleLine(rest.slice(s, i)); s = i + 1; }
    rest = rest.slice(s);
    onProgress(total / file.size);
    await new Promise(r => setTimeout(r));
  }
  rest += dec.decode();
  if (rest) handleLine(rest);
  numIdx = numIdx || [];
  // 時刻は、データ数とタイムスタンプから求めたサンプリングレートで最初のタイムスタンプに積算して再構成する
  let rateHz = NaN;
  if (n > 1 && times[n - 1] > times[0]) {
    const t0 = times[0], rate = (n - 1) / (times[n - 1] - t0); // samples/ms
    rateHz = rate * 1000;
    for (let i = 1; i < n; i++) times[i] = t0 + i / rate;
  }
  const names = numIdx.map(i => header[i]);
  return {header, names, times: times.subarray(0, n), cols: cols.map(a => a.subarray(0, n)), n, rows, events, rateHz};
}

// ---- パネル ----
// ファイル1つ = group。groupは1〜2個のchart(段)を持つ。deviceは表示枠のみ。
function makeChart(group, spec, data){
  const el = document.createElement('section');
  el.className = 'panel';
  const p = {group, el, spec, lw: 1, auto: true, ymin: 0, ymax: 1, visible: new Set(spec.names), cur: null,
             data: {times: data.times, n: data.n, names: spec.names, cols: spec.cols}};

  const head = document.createElement('div'); head.className = 'ph';
  const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = group.file.name;
  const ty = document.createElement('span'); ty.className = 'type';
  const setTy = () => { ty.textContent = `[${spec.title}] 単位: ${spec.unit || '-'}　${data.n.toLocaleString()}行　サンプリングレート: ${isNaN(data.rateHz) ? '-' : data.rateHz.toFixed(2) + ' Hz'}`; };
  setTy();
  // 並べ替え用のハンドル。グラフ内のドラッグは時間軸の移動に使うため、ハンドルからのみドラッグできる
  const handle = document.createElement('span');
  handle.className = 'handle'; handle.textContent = '⠿'; handle.title = 'ドラッグして並べ替え';
  handle.draggable = true;
  handle.addEventListener('dragstart', ev => {
    dragPanel = el; el.classList.add('dragging');
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', group.file.name);
    ev.dataTransfer.setDragImage(el, 20, 10);
  });
  handle.addEventListener('dragend', () => { el.classList.remove('dragging'); dragPanel = null; });
  head.append(handle, nm, ty);

  if (spec.coef) { // temperature: coefficient 入力枠(Core Body を再計算)
    const lb = document.createElement('label'); lb.textContent = 'coefficient ';
    const inp = document.createElement('input'); inp.type = 'number'; inp.step = '0.1'; // 0.1単位で増減
    inp.style.width = '70px'; inp.value = spec.coef.value;
    inp.oninput = () => {
      const v = parseFloat(inp.value);
      if (!isNaN(v)) { spec.coef.onChange(v, p); draw(); }
    };
    lb.appendChild(inp); head.append(lb);
  }

  if (spec.modes) { // touch: Useful / Diff の切り替え
    const sel = document.createElement('select');
    spec.modes.forEach((m, i) => sel.add(new Option(m.label, i)));
    sel.onchange = () => {
      const m = spec.modes[+sel.value];
      spec.title = m.title;
      p.data.names = m.names; p.data.cols = m.cols;
      p.visible = new Set(m.names);
      renderSeries(); setTy(); draw();
    };
    head.append(sel);
  }

  if (spec.toggle) { // gyro 生データ/積算値の切り替え
    const sel = document.createElement('select');
    sel.innerHTML = '<option value="raw">生データ (rad/s)</option><option value="int">積算値 (rad)</option>';
    sel.onchange = () => spec.toggle(sel.value, p, setTy);
    head.append(sel);
  }

  const ser = document.createElement('span'); ser.className = 'series';
  const renderSeries = () => {
    ser.textContent = '';
    p.data.names.forEach((name, k) => {
      const lb = document.createElement('label');
      const cb = document.createElement('input'); cb.type = 'checkbox';
      cb.checked = p.visible.has(name);
      cb.onchange = () => { cb.checked ? p.visible.add(name) : p.visible.delete(name); draw(); };
      const sw = document.createElement('span'); sw.textContent = '■'; sw.style.color = COLORS[k % COLORS.length];
      lb.append(cb, sw, ' ' + name); ser.appendChild(lb);
    });
  };
  if (spec.initVisible) p.visible = new Set(spec.names.filter(x => spec.initVisible.includes(x)));
  renderSeries();
  head.appendChild(ser);
  if (spec.events) head.appendChild(eventLegend(spec));

  const yc = document.createElement('span');
  const auto = document.createElement('input'); auto.type = 'checkbox'; auto.checked = true;
  const mn = document.createElement('input'); mn.type = 'number'; mn.step = 'any'; mn.disabled = true;
  const mx = document.createElement('input'); mx.type = 'number'; mx.step = 'any'; mx.disabled = true;
  yc.append('縦軸: ', auto, ' 自動  最小 ', mn, ' 最大 ', mx);
  auto.onchange = () => {
    p.auto = auto.checked;
    if (!p.auto && p.cur) {
      p.ymin = p.cur[0]; p.ymax = p.cur[1];
      mn.value = +p.ymin.toPrecision(6); mx.value = +p.ymax.toPrecision(6);
    }
    mn.disabled = mx.disabled = p.auto; draw();
  };
  const manual = () => {
    const a = parseFloat(mn.value), b = parseFloat(mx.value);
    if (!isNaN(a) && !isNaN(b) && a < b) { p.ymin = a; p.ymax = b; draw(); }
  };
  mn.oninput = mx.oninput = manual;
  head.appendChild(yc);
  const lwl = document.createElement('label'); lwl.append('線の太さ ');
  const lws = document.createElement('select');
  for (let w = 1; w <= 10; w++) lws.add(new Option(w + ' px', w));
  lws.onchange = () => { p.lw = parseInt(lws.value, 10); draw(); };
  lwl.appendChild(lws); head.appendChild(lwl);
  addRemove(head, group, p);
  el.appendChild(head);

  const cv = document.createElement('div'); cv.className = 'cv';
  p.canvas = document.createElement('canvas'); cv.appendChild(p.canvas); el.appendChild(cv);
  attachInteraction(p);
  return p;
}
// chart指定時はそのグラフ(1段)だけ、未指定(deviceの表示枠)はその枠だけを削除する
function addRemove(head, group, chart){
  const sp = document.createElement('span'); sp.className = 'sp';
  const b = document.createElement('button'); b.textContent = '削除';
  b.onclick = () => {
    if (chart) {
      chart.el.remove();
      panels.splice(panels.indexOf(chart), 1);
      group.charts.splice(group.charts.indexOf(chart), 1);
      group.els.splice(group.els.indexOf(chart.el), 1);
    } else {
      group.els.forEach(e => e.remove());
      group.els.length = 0;
    }
    recalcExtent(); draw();
  };
  head.append(sp, b);
}

// deviceファイル: 設定値の抽出表示枠(時系列グラフ枠の下)
// 抽出項目は名前(ヘッダー名)または列番号(1始まり)で指定
const DEVICE_FIELDS = [
  ['FW Version', {name: 'FW Version'}],
  ['BDA', {name: 'BDA'}],
  ['L/R Position', {name: 'L/R Position'}],
  ['Temperature Coefficient', {name: 'Temperature Coefficient'}],
  ['Temperature Offset', {name: 'Temperature Offset'}],
  ['PPG Cutoff (column21)', {col: 21}],
  ['Proximity Sensor Control', {name: 'Proximity Sensor Control'}],
  ['Handover(Role-Swap)', {name: 'Handover(Role-Swap)'}],
];
function addDevice(group, data){
  const el = document.createElement('section'); el.className = 'panel';
  const head = document.createElement('div'); head.className = 'ph';
  const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = group.file.name;
  const ty = document.createElement('span'); ty.className = 'type'; ty.textContent = '[device 設定]';
  head.append(nm, ty); addRemove(head, group); el.appendChild(head);
  const info = document.createElement('div'); info.className = 'info';
  const row = data.rows[data.rows.length - 1];
  if (!row) info.textContent = '設定データがありません。';
  else {
    const hdr = data.header.map(h => h.trim());
    const tb = document.createElement('table');
    for (const [label, key] of DEVICE_FIELDS) {
      const i = key.col ? key.col - 1 : hdr.indexOf(key.name);
      const tr = document.createElement('tr');
      const th = document.createElement('th'); th.textContent = label;
      const td = document.createElement('td');
      td.textContent = (i >= 0 && row[i] !== undefined) ? row[i].trim() : '(なし)';
      tr.append(th, td); tb.appendChild(tr);
    }
    info.appendChild(tb);
  }
  el.appendChild(info);
  $('devices').appendChild(el); group.els.push(el);
}

const GYRO_SCALE = 1.063 / 1000, GYRO_FS = 25, ACC_SCALE = 1 / 8192;
function scaled(arr, k){ const o = new Float32Array(arr.length); for (let i = 0; i < arr.length; i++) o[i] = arr[i] * k; return o; }
function integrated(arr, k){ // 換算後の角速度(rad/s)を 1/25 秒ごとに積算(rad)
  const o = new Float32Array(arr.length); let s = 0;
  for (let i = 0; i < arr.length; i++) { const v = arr[i]; if (!isNaN(v)) s += v * k / GYRO_FS; o[i] = s; }
  return o;
}

function addFile(file, type, data){
  const group = {file, charts: [], els: []};
  if (type.table) { addDevice(group, data); return; }
  const col = nm => data.cols[data.names.indexOf(nm)];
  let specs = null;
  if (type.key === 'gyro') {
    const gn = ['Gyro_X', 'Gyro_Y', 'Gyro_Z'], an = ['Accel_X', 'Accel_Y', 'Accel_Z'];
    if (gn.concat(an).every(x => data.names.includes(x))) {
      const raw = gn.map(x => col(x));
      const g = {title: 'gyro', unit: 'rad/s', names: gn, cols: raw.map(a => scaled(a, GYRO_SCALE)),
        toggle: (mode, p, refresh) => {
          p.spec.unit = mode === 'int' ? 'rad' : 'rad/s';
          p.data.cols = mode === 'int' ? raw.map(a => integrated(a, GYRO_SCALE)) : raw.map(a => scaled(a, GYRO_SCALE));
          refresh(); draw();
        }};
      const ac = an.map(x => scaled(col(x), ACC_SCALE));
      const norm = new Float32Array(data.n); // ノルム = sqrt(X^2 + Y^2 + Z^2)
      for (let i = 0; i < data.n; i++) norm[i] = Math.sqrt(ac[0][i] ** 2 + ac[1][i] ** 2 + ac[2][i] ** 2);
      const a = {title: 'accl', unit: 'g', names: ['Accl_X', 'Accl_Y', 'Accl_Z', 'Accl_Norm'], cols: [...ac, norm], initVisible: ['Accl_X', 'Accl_Y', 'Accl_Z']};
      specs = [g, a];
    }
  }
  if (type.key === 'touch') {
    // 実ファイルの列名は 'PH0 Useful Register Value' のため、前方一致で列を特定する
    const find = nm => data.names.find(x => x === nm) || data.names.find(x => x.startsWith(nm + ' '));
    const mk = (title, labels) => {
      const found = labels.map(l => [l, find(l)]).filter(([, c]) => c);
      return {title, unit: '', names: found.map(([l]) => l), cols: found.map(([, c]) => col(c)), events: data.events};
    };
    // 1段で、タイトル行のプルダウンにより Useful / Diff を切り替える
    const useful = mk('touch: Useful', ['PH2 Useful', 'PH0 Useful']);
    const diff = mk('touch: Diff', ['PH2 Diff', 'PH0 Diff']);
    const modes = [
      {label: 'Useful', title: useful.title, names: useful.names, cols: useful.cols},
      {label: 'Diff', title: diff.title, names: diff.names, cols: diff.cols},
    ].filter(m => m.names.length);
    if (modes.length) {
      specs = [{title: modes[0].title, unit: '', names: modes[0].names, cols: modes[0].cols,
                events: data.events, modes}];
    }
  }
  if (type.key === 'temperature') {
    const tn = ['Temperature', 'VThm', 'Core Body', 'coefficient'];
    if (tn.every(x => data.names.includes(x))) {
      const temp = col('Temperature'), vthm = col('VThm'), coefCol = col('coefficient');
      const calc = c => { // Core Body = VThm + (VThm - temperature) * coefficient
        const o = new Float32Array(data.n);
        for (let i = 0; i < data.n; i++) o[i] = vthm[i] + (vthm[i] - temp[i]) * c;
        return o;
      };
      specs = [{title: 'temperature', unit: '', names: ['Temperature', 'VThm', 'Core Body'],
        cols: [temp, vthm, col('Core Body')],
        coef: {value: coefCol.length ? coefCol[0] : 1,
               onChange: (c, p) => { p.data.cols[2] = calc(c); }}}];
    }
  }
  if (type.key === 'compass') { // 0.15 倍で換算 (uT)
    specs = [{title: 'compass', unit: 'uT', names: data.names, cols: data.cols.map(a => scaled(a, 0.15))}];
  }
  if (!specs) {
    specs = [{title: type.label, unit: '', names: data.names, cols: data.cols, initVisible: type.visible}];
  }
  for (const s of specs) {
    const p = makeChart(group, s, data);
    group.charts.push(p); group.els.push(p.el); panels.push(p);
    $('panels').appendChild(p.el);
  }
}

// ---- 範囲 ----
function recalcExtent(){
  gMin = Infinity; gMax = -Infinity;
  for (const p of panels) if (p.data.n) {
    gMin = Math.min(gMin, p.data.times[0]);
    gMax = Math.max(gMax, p.data.times[p.data.n - 1]);
  }
  if (!isFinite(gMin)) { vStart = vEnd = 0; return; }
  if (vEnd <= vStart || vEnd < gMin || vStart > gMax) { vStart = gMin; vEnd = gMin + MAX_SPAN; }
  setView(vStart, vEnd);
}
function setView(s, e){
  let span = Math.max(MIN_SPAN, Math.min(MAX_SPAN, e - s));
  const ext = gMax - gMin;
  if (span > ext && ext >= MIN_SPAN) span = ext;
  const mid = (s + e) / 2;
  s = mid - span / 2; e = mid + span / 2;
  if (s < gMin) { s = gMin; e = s + span; }
  if (e > gMax) { e = gMax; s = e - span; }
  vStart = s; vEnd = e;
  draw();
}
function zoom(f, center){
  const c = center ?? (vStart + vEnd) / 2;
  const r = (c - vStart) / (vEnd - vStart);
  const span = (vEnd - vStart) * f;
  const s = c - span * r;
  setView(s, s + span);
}

let drag = null;
window.addEventListener('mouseup', () => { drag = null; document.body.style.cursor = ''; });
window.addEventListener('mousemove', ev => {
  if (!drag) return;
  const dt = -(ev.clientX - drag.x) / drag.w * (drag.e - drag.s);
  setView(drag.s + dt, drag.e + dt);
});
function attachInteraction(p){
  const cv = p.canvas;
  cv.addEventListener('mousedown', ev => {
    drag = {x: ev.clientX, s: vStart, e: vEnd, w: cv.getBoundingClientRect().width - ML - MR};
    document.body.style.cursor = 'grabbing';
  });
  cv.addEventListener('mousemove', ev => {
    p.hoverX = ev.clientX - cv.getBoundingClientRect().left;
    if (!drag) drawPanel(p);
  });
  cv.addEventListener('mouseleave', () => { p.hoverX = null; drawPanel(p); });
}

// ---- 描画 ----
let pending = false;
function draw(){
  if (pending) return; pending = true;
  requestAnimationFrame(() => {
    pending = false;
    $('rangeText').textContent = vEnd > vStart
      ? `${fmtDateTime(vStart)} ～ ${fmtDateTime(vEnd)}（${fmtSpan(vEnd - vStart)}）` : '';
    const ext = gMax - gMin, span = vEnd - vStart;
    const nav = $('nav');
    nav.disabled = !(ext > span);
    if (ext > span) nav.value = Math.round((vStart - gMin) / (ext - span) * 1000);
    panels.forEach(drawPanel);
  });
}
function fmtSpan(ms){
  const s = ms / 1000;
  if (s >= 3600) return (s / 3600).toFixed(2) + '時間';
  if (s >= 60) return (s / 60).toFixed(1) + '分';
  return s.toFixed(1) + '秒';
}
function lowerBound(t, x, n){
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; t[m] < x ? lo = m + 1 : hi = m; }
  return lo;
}
function niceStep(raw){
  const e = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / e;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * e;
}
const TSTEPS = [1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200].map(x => x * 1000);

function drawPanel(p){
  const cv = p.canvas; if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const pw = W - ML - MR, ph = H - MT - MB;
  const {times, cols, names, n} = p.data;
  const i0 = Math.max(0, lowerBound(times, vStart, n) - 1);
  const i1 = Math.min(n, lowerBound(times, vEnd, n) + 1);
  const active = names.map((nm, k) => p.visible.has(nm) ? k : -1).filter(k => k >= 0);
  const span = vEnd - vStart;

  // 縦軸範囲
  let lo = Infinity, hi = -Infinity;
  if (p.auto) {
    const stride = Math.max(1, Math.floor((i1 - i0) / 200000));
    for (const k of active) {
      const c = cols[k];
      for (let i = i0; i < i1; i += stride) { const v = c[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
  } else { lo = p.ymin; hi = p.ymax; }
  p.cur = [lo, hi];

  const X = t => ML + (t - vStart) / span * pw;
  const Y = v => MT + (1 - (v - lo) / (hi - lo)) * ph;

  // グリッドと軸
  g.font = '11px sans-serif'; g.lineWidth = 1;
  g.strokeStyle = '#e5e7eb'; g.fillStyle = '#555';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  const ys = niceStep((hi - lo) / 5);
  for (let v = Math.ceil(lo / ys) * ys; v <= hi; v += ys) {
    const y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(ML, y); g.lineTo(ML + pw, y); g.stroke();
    g.fillText(String(+v.toPrecision(7)), ML - 5, y);
  }
  const ts = TSTEPS.find(s => span / s <= 10) || TSTEPS[TSTEPS.length - 1];
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (let t = Math.ceil(vStart / ts) * ts; t <= vEnd; t += ts) {
    const x = Math.round(X(t)) + 0.5;
    g.beginPath(); g.moveTo(x, MT); g.lineTo(x, MT + ph); g.stroke();
    g.fillText(fmtTime(t, ts < 1000), x, MT + ph + 4);
  }
  g.strokeStyle = '#999'; g.strokeRect(ML + 0.5, MT + 0.5, pw, ph);
  if (p.spec && p.spec.unit) {
    g.fillStyle = '#555'; g.textAlign = 'right'; g.textBaseline = 'top';
    g.fillText(`[${p.spec.unit}]`, ML + pw - 4, MT + 3);
  }

  // データ
  g.save(); g.beginPath(); g.rect(ML, MT, pw, ph); g.clip();
  const cnt = i1 - i0;
  for (const k of active) {
    const c = cols[k];
    g.strokeStyle = COLORS[k % COLORS.length]; g.lineWidth = p.lw; g.lineJoin = 'round';
    g.beginPath();
    if (cnt <= pw * 2) {
      let started = false;
      for (let i = i0; i < i1; i++) {
        const v = c[i];
        if (isNaN(v)) { started = false; continue; }
        const x = X(times[i]), y = Y(v);
        if (started) g.lineTo(x, y); else { g.moveTo(x, y); started = true; }
      }
    } else { // ピクセル列ごとの最小・最大で描画
      let i = i0, started = false;
      for (let px = 0; px < pw && i < i1; px++) {
        const tEnd = vStart + (px + 1) / pw * span;
        let mn = Infinity, mx = -Infinity;
        while (i < i1 && times[i] < tEnd) { const v = c[i++]; if (v < mn) mn = v; if (v > mx) mx = v; }
        if (mn === Infinity) continue;
        const x = ML + px + 0.5;
        // 前の列と線でつなぐ。変化が小さい信号でも太さが反映される
        if (!started) { g.moveTo(x, Y(mn)); started = true; } else g.lineTo(x, Y(mn));
        g.lineTo(x, Y(mx));
      }
    }
    g.stroke();
  }
  g.restore();
  if (p.spec && p.spec.events) drawEvents(p, g, X, pw, ph, times);

  // ホバー値
  if (p.hoverX != null && p.hoverX >= ML && p.hoverX <= ML + pw && n) {
    const t = vStart + (p.hoverX - ML) / pw * span;
    let i = Math.min(n - 1, lowerBound(times, t, n));
    if (i > 0 && t - times[i - 1] < times[i] - t) i--;
    g.strokeStyle = '#888'; g.beginPath();
    g.moveTo(p.hoverX + 0.5, MT); g.lineTo(p.hoverX + 0.5, MT + ph); g.stroke();
    const txt = fmtDateTime(times[i]) + '  ' + active.map(k => `${names[k]}=${cols[k][i]}`).join('  ');
    g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillStyle = 'rgba(255,255,255,0.9)'; g.fillRect(ML + 4, MT + 2, g.measureText(txt).width + 8, 16);
    g.fillStyle = '#000'; g.fillText(txt, ML + 8, MT + 5);
  }
}

// ---- イベント ----
$('file').addEventListener('change', async ev => {
  const files = [...ev.target.files]; ev.target.value = '';
  document.querySelector('.hint')?.remove();
  for (const f of files) {
    const type = detectType(f.name);
    try {
      $('status').textContent = `読み込み中: ${f.name} 0%`;
      const data = await loadCsv(f, type, r => { $('status').textContent = `読み込み中: ${f.name} ${Math.round(r * 100)}%`; });
      addFile(f, type, data);
      recalcExtent();
      $('status').textContent = '';
    } catch (e) { $('status').textContent = `${f.name}: 読み込みに失敗しました (${e.message})`; }
  }
});
$('zoomIn').onclick = () => zoom(0.5);
$('zoomOut').onclick = () => zoom(2);
$('nav').oninput = e => {
  const span = vEnd - vStart, s = gMin + (gMax - gMin - span) * e.target.value / 1000;
  setView(s, s + span);
};
window.addEventListener('resize', draw);

// ---- Earbud Proximity State / Peer State の発生箇所マーカー ----
const STATE_COLORS = {'In-Ear': '#1a9850', 'In-Ear (Unstable)': '#f58231', 'Out-Ear': '#d73027', 'Otherwise': '#4575b4'};
function drawEvents(p, g, X, pw, ph, times){
  g.save(); g.beginPath(); g.rect(ML - 6, MT, pw + 12, ph); g.clip();
  p.spec.events.forEach((ev, e) => {
    const top = e === 0; // 1つ目は上端(▼)、2つ目は下端(▲)
    for (let j = 0; j < ev.idx.length; j++) {
      const t = times[ev.idx[j]];
      if (t < vStart || t > vEnd) continue;
      const x = X(t), col = STATE_COLORS[ev.val[j]] || '#7b3294';
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.setLineDash([3, 3]); g.globalAlpha = 0.5;
      g.beginPath(); g.moveTo(x, MT); g.lineTo(x, MT + ph); g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
      const y = top ? MT : MT + ph;
      g.beginPath();
      if (top) { g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.lineTo(x, y + 9); }
      else { g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.lineTo(x, y - 9); }
      g.closePath(); g.fill();
    }
  });
  g.restore();
}
function eventLegend(spec){
  const el = document.createElement('span'); el.className = 'legend';
  const names = spec.events.map(e => e.name);
  const states = new Set(); spec.events.forEach(e => e.val.forEach(v => states.add(v)));
  el.append(`▼${names[0]} / ▲${names[1]}: `);
  for (const st of states) {
    const sp = document.createElement('span'); sp.textContent = '■'; sp.style.color = STATE_COLORS[st] || '#7b3294';
    el.append(sp, st + ' ');
  }
  return el;
}

// ---- PWA: Service Worker の登録 (https または localhost で有効) ----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service Worker registration failed:', err));
  });
}

// ---- グラフの並べ替え (ドラッグアンドドロップ) ----
let dragPanel = null;
$('panels').addEventListener('dragover', ev => {
  if (!dragPanel) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  const target = ev.target.closest && ev.target.closest('.panel');
  if (!target || target === dragPanel || target.parentNode !== $('panels')) return;
  const r = target.getBoundingClientRect();
  const after = ev.clientY > r.top + r.height / 2;
  const ref = after ? target.nextSibling : target;
  if (ref !== dragPanel) $('panels').insertBefore(dragPanel, ref);
});
$('panels').addEventListener('drop', ev => { if (dragPanel) ev.preventDefault(); });
