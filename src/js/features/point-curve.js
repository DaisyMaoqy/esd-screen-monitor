import { state } from '../core/state.js';
import { $ } from '../core/dom.js';
import { showToast } from '../core/toast.js';
import { areaOf } from './areas.js';
import { fmtDateTime, fmtStamp, toCsv, downloadBlob } from '../core/download.js';

// 厂区弹窗内「多点位曲线对比」：勾选本厂区点位（上限 8 条）叠加最近 60 个采样点
const CMP_MAX = 8;
const CMP_N = 60;
const CMP_COLORS = ['#fb7185', '#fb923c', '#fbbf24', '#22d3ee', '#34d399', '#a78bfa', '#f472b6', '#60a5fa'];
const GRADE_BAR = { '-1': '#94a3b8', 0: '#3ee0a6', 1: '#fbc63c', 2: '#fca04f', 3: '#fb7185' };
const GRADE_ORDER = { 3: 0, 2: 1, 1: 2, '-1': 3, 0: 4 };

let selected = [];
let keyword = '';
let pane = 'cards';

const gradeKey = (d) => (d.online ? (d.grade || 0) : -1);
const devOf = (id) => state.currentDevices.find(d => d.deviceId === id);

function scopeList(){
  const scope = state.areaDetail;
  if(!scope) return [];
  if(scope.mode === 'link') return state.currentDevices.filter(d => (d.linkId || '--') === scope.key);
  return state.currentDevices.filter(d => areaOf(d.label || d.deviceId) === scope.key);
}

function seriesOf(deviceId){
  const arr = state.trendData[deviceId] || [];
  return arr.slice(-CMP_N).map(p => ({ t: p.t, v: p.v }));
}

const voltText = (v) => (v == null ? '--' : (v > 0 ? '+' : '') + Math.round(v * 1000) + 'V');

function colorOf(id){
  const i = selected.indexOf(id);
  return i >= 0 ? CMP_COLORS[i % CMP_COLORS.length] : null;
}

// ---------- 右侧勾选清单 ----------
function renderList(){
  const box = $('clList');
  const head = $('clHead');
  $('clCount').textContent = selected.length;
  if(head) head.classList.toggle('full', selected.length >= CMP_MAX);

  box.textContent = '';
  const kw = keyword.trim().toUpperCase();
  const list = scopeList()
    .filter(d => !kw || `${d.label || ''} ${d.deviceId || ''}`.toUpperCase().includes(kw))
    .sort((a, b) => (GRADE_ORDER[gradeKey(a)] - GRADE_ORDER[gradeKey(b)]) || ((b.value || 0) - (a.value || 0)));

  if(!list.length){
    const empty = document.createElement('div');
    empty.className = 'cl-empty';
    empty.textContent = '该厂区暂无可对比点位';
    box.appendChild(empty);
    return;
  }

  list.forEach(d => {
    const on = selected.includes(d.deviceId);
    const item = document.createElement('label');
    item.className = 'cl-item' + (on ? ' on' : '');
    item.dataset.id = d.deviceId;
    item.title = '点击' + (on ? '取消' : '加入') + '对比';

    const ck = document.createElement('span'); ck.className = 'ck';
    const bar = document.createElement('i');
    bar.style.background = on ? colorOf(d.deviceId) : (GRADE_BAR[gradeKey(d)] || '#3ee0a6');
    const name = document.createElement('b'); name.textContent = d.label || d.deviceId;
    const val = document.createElement('em');
    val.textContent = d.online && d.value != null ? voltText(d.value) : '--';
    val.style.color = on ? colorOf(d.deviceId) : (GRADE_BAR[gradeKey(d)] || '#8db5c9');
    const sub = document.createElement('s');
    sub.textContent = `${d.deviceId} · 从站 ${d.slave != null ? d.slave : '--'}`;

    item.append(ck, bar, name, val, sub);
    box.appendChild(item);
  });
}

// ---------- 曲线（SVG） ----------
function drawChart(){
  const svg = $('cmpSvg');
  if(!svg) return;
  const NS = 'http://www.w3.org/2000/svg';
  const W = 700, H = 190, m = { l: 42, r: 10, t: 10, b: 18 };
  const cw = W - m.l - m.r, ch = H - m.t - m.b;
  svg.textContent = '';

  const els = selected.map((id, i) => ({ id, color: CMP_COLORS[i % CMP_COLORS.length], pts: seriesOf(id) }));
  let maxAbs = 1500;
  els.forEach(s => s.pts.forEach(p => { maxAbs = Math.max(maxAbs, Math.abs(p.v || 0)); }));
  const top = Math.ceil(maxAbs / 500) * 500;
  const yOf = (v) => m.t + ch - ((v + top) / (2 * top)) * ch;
  const xOf = (k, n) => m.l + (n <= 1 ? cw / 2 : (k / (n - 1)) * cw);

  const add = (tag, attrs, text) => {
    const el = document.createElementNS(NS, tag);
    for(const k in attrs) el.setAttribute(k, attrs[k]);
    if(text != null) el.textContent = text;
    svg.appendChild(el);
    return el;
  };

  // 横向参考线：量程边界 / ±1500 / ±1000 / ±500 / 0
  const lines = [top, 1500, 1000, 500, 0, -500, -1000, -1500, -top]
    .filter((v, i, arr) => Math.abs(v) <= top && arr.indexOf(v) === i);
  lines.forEach(v => {
    const main = v === 0;
    add('line', {
      x1: m.l, y1: yOf(v), x2: m.l + cw, y2: yOf(v),
      stroke: main ? 'rgba(125,211,252,.45)' : 'rgba(125,211,252,.16)',
      'stroke-width': 1,
      'stroke-dasharray': v === 0 ? '' : '4 4'
    });
    add('text', {
      x: m.l - 5, y: yOf(v) + 3, fill: '#6f9bb3', 'font-size': 9, 'text-anchor': 'end'
    }, v);
  });

  if(!els.length){
    add('text', { x: W / 2, y: H / 2, fill: '#5f7691', 'font-size': 11, 'text-anchor': 'middle' },
      '请在右侧勾选点位（最多 8 条）');
    return;
  }

  let hasData = false;
  els.forEach(s => {
    if(!s.pts.length) return;
    hasData = true;
    const n = s.pts.length;
    const points = s.pts.map((p, k) => `${xOf(k, n).toFixed(1)},${yOf(p.v || 0).toFixed(1)}`).join(' ');
    add('polyline', {
      points, fill: 'none', stroke: s.color, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round'
    });
    const last = s.pts[n - 1];
    add('circle', {
      cx: xOf(n - 1, n).toFixed(1), cy: yOf(last.v || 0).toFixed(1), r: 3, fill: s.color
    });
  });
  if(!hasData){
    add('text', { x: W / 2, y: H / 2, fill: '#5f7691', 'font-size': 11, 'text-anchor': 'middle' },
      '等待采样数据...');
  }
}

function renderCurve(){
  renderList();
  drawChart();
}

function setPane(p){
  pane = p;
  const cards = $('adCards'), curve = $('adCurve');
  if(!cards || !curve) return;
  cards.classList.toggle('hide', p === 'curve');
  curve.classList.toggle('on', p === 'curve');
  const tabs = $('adTabs');
  if(tabs) tabs.querySelectorAll('span').forEach(s => s.classList.toggle('on', s.dataset.pane === p));
  if(p === 'curve') renderCurve();
}

// 数据推送后刷新（弹窗打开且停在曲线页签时才有意义）
export function syncPointCurve(){
  if(state.areaDetail && pane === 'curve') renderCurve();
}

// 切换厂区时清空勾选，回到点位卡片页签
export function resetPointCurve(){
  selected = [];
  keyword = '';
  const s = $('clSearch');
  if(s) s.value = '';
  setPane('cards');
}

export function initPointCurve(){
  const tabs = $('adTabs');
  if(tabs) tabs.addEventListener('click', e => {
    const s = e.target.closest('span[data-pane]');
    if(s && s.dataset.pane !== pane) setPane(s.dataset.pane);
  });

  $('clSearch').addEventListener('input', e => {
    keyword = e.target.value || '';
    renderList();
  });

  $('clClear').onclick = () => {
    selected = [];
    renderCurve();
  };

  $('clList').addEventListener('click', e => {
    const item = e.target.closest('.cl-item');
    if(!item) return;
    const id = item.dataset.id;
    const i = selected.indexOf(id);
    if(i >= 0) selected.splice(i, 1);
    else {
      if(selected.length >= CMP_MAX) { showToast(`最多同时对比 ${CMP_MAX} 条曲线`); return; }
      selected.push(id);
    }
    renderCurve();
  });

  $('cmpPng').onclick = exportPng;
  $('cmpCsv').onclick = exportCsv;
}

// ---------- 导出 ----------
function exportPng(){
  const svg = $('cmpSvg');
  if(!svg || !selected.length){ showToast('请先勾选要导出的点位'); return; }
  const W = 1400, H = 380;
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', W);
  clone.setAttribute('height', H);
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '700');
  bg.setAttribute('height', '190');
  bg.setAttribute('fill', '#0c2237');
  clone.insertBefore(bg, clone.firstChild);

  const xml = new XMLSerializer().serializeToString(clone);
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#0c2237';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    cv.toBlob(b => { if(b) downloadBlob(b, `多点位曲线对比_${fmtStamp(Date.now())}.png`); }, 'image/png');
  };
  img.onerror = () => showToast('图片导出失败');
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
}

function exportCsv(){
  const ids = selected.slice();
  if(!ids.length){ showToast('请先勾选要导出的点位'); return; }
  const series = ids.map(id => seriesOf(id));
  const n = Math.max(0, ...series.map(s => s.length));
  if(!n){ showToast('暂无采样数据可导出'); return; }

  // 各点位推送节奏一致，按「距最新一条的序号」对齐，时间列取点数最多的一条序列
  let ref = series[0];
  series.forEach(s => { if(s.length > ref.length) ref = s; });

  const head = ['时间', ...ids.map(id => {
    const d = devOf(id) || {};
    return `${d.label || id}(${id} · 从站 ${d.slave != null ? d.slave : '--'}) 静电压(V)`;
  })];
  const rows = [];
  for(let i = 0; i < n; i++){
    const refPt = ref[ref.length - n + i];
    const row = [refPt ? fmtDateTime(refPt.t) : ''];
    series.forEach(s => {
      const p = s[s.length - n + i];
      row.push(p ? Math.round(p.v) : '');
    });
    rows.push(row);
  }
  downloadBlob(new Blob([toCsv(head, rows)], { type: 'text/csv;charset=utf-8' }),
    `多点位曲线对比_${fmtStamp(Date.now())}.csv`);
}
