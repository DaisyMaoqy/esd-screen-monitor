import { state } from '../core/state.js';
import { $ } from '../core/dom.js';
import { api } from '../core/api.js';
import { showToast } from '../core/toast.js';
import { areaList, areaOf } from './areas.js';

// 报警记录：事件表查询（厂区 / 链路 / 等级多选 / 时间范围），分页 + CSV 导出
const LEVEL_NAME = { 1: '一级', 2: '二级', 3: '三级', 4: '离线' };
const LEVEL_COLOR = { 1: '#fbc63c', 2: '#fb923c', 3: '#fb7185', 4: '#94a3b8' };
const LEVEL_BG = { 1: 'rgba(251,198,60,.18)', 2: 'rgba(251,146,60,.2)', 3: 'rgba(251,113,133,.2)', 4: 'rgba(148,163,184,.22)' };

const F = { area: '', linkId: '', levels: [], hours: 1, page: 1, pageSize: 10, total: 0 };

const pad2 = (n) => String(n).padStart(2, '0');
const dt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

function timeText(ts, spanMs){
  const d = new Date(ts);
  const hms = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return spanMs > 86400000 ? `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hms}` : hms;
}

function durationText(ms){
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  if(s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if(m < 60) return `${m} 分 ${pad2(s % 60)} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

const voltText = (v) => (v == null ? '--' : (v > 0 ? '+' : '') + Math.round(v) + 'V');

function csvCell(v){
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadBlob(blob, filename){
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// 当前筛选条件下的时间窗
function range(){
  const endTs = Date.now();
  return { startTs: endTs - F.hours * 3600 * 1000, endTs };
}

async function load(){
  const modal = $('alertModal');
  if(!modal || !modal.classList.contains('show')) return;
  const { startTs, endTs } = range();
  try{
    const r = await api.queryEvents({
      startTs, endTs, area: F.area, linkId: F.linkId,
      levels: F.levels, page: F.page, pageSize: F.pageSize
    });
    F.total = r.total || 0;
    renderFacets(r.facets || {});
    renderRows(r.rows || [], endTs - startTs);
    renderPager();
    $('alTotal').textContent = `共 ${F.total} 条 · 按时间倒序`;
  }catch(e){
    console.error('报警记录查询失败', e);
    showToast('报警记录查询失败');
  }
}

function renderFacets(facets){
  $('alChips').querySelectorAll('span[data-lvl]').forEach(s => {
    const lv = s.dataset.lvl;
    if(lv === 'all') return;
    const i = s.querySelector('i');
    if(i) i.textContent = facets[lv] || 0;
  });
}

function renderRows(rows, span){
  const tb = $('alRows');
  tb.textContent = '';
  if(!rows.length){
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 9;
    td.className = 'al-empty';
    td.textContent = '当前筛选条件下没有报警记录';
    tr.appendChild(td);
    tb.appendChild(tr);
    return;
  }
  rows.forEach(r => {
    const tr = document.createElement('tr');
    const cell = (text) => {
      const td = document.createElement('td');
      td.textContent = text;
      return td;
    };
    tr.appendChild(cell(timeText(r.startTs, span)));
    tr.appendChild(cell(r.area || '其他'));
    tr.appendChild(cell(r.linkId || '--'));
    tr.appendChild(cell(r.label || r.deviceId));
    tr.appendChild(cell(r.deviceId));

    const lvTd = document.createElement('td');
    const tag = document.createElement('span');
    tag.textContent = LEVEL_NAME[r.level] || '--';
    tag.style.cssText = `display:inline-block;padding:0 7px;border-radius:3px;font-size:9.5px;font-weight:600;` +
      `color:${LEVEL_COLOR[r.level] || '#94a3b8'};background:${LEVEL_BG[r.level] || 'rgba(148,163,184,.22)'}`;
    lvTd.appendChild(tag);
    tr.appendChild(lvTd);

    tr.appendChild(cell(voltText(r.value)));
    tr.appendChild(cell(durationText(r.durationMs)));
    const st = cell(r.ongoing ? '持续中' : '已消退');
    st.style.color = r.ongoing ? '#fb8296' : '#7fa8d4';
    tr.appendChild(st);
    tb.appendChild(tr);
  });
}

function renderPager(){
  const box = $('alPager');
  box.textContent = '';
  const pages = Math.max(1, Math.ceil(F.total / F.pageSize));

  const nav = (label, page, disabled) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.disabled = !!disabled;
    b.onclick = () => { F.page = page; load(); };
    return b;
  };
  const num = (p) => {
    const b = document.createElement('b');
    b.textContent = p;
    return b;
  };
  const gap = () => {
    const s = document.createElement('span');
    s.className = 'gap';
    s.textContent = '…';
    return s;
  };

  box.appendChild(nav('‹', F.page - 1, F.page <= 1));
  // 首页 / 当前页附近 / 末页
  const shown = new Set([1, pages, F.page - 1, F.page, F.page + 1].filter(p => p >= 1 && p <= pages));
  const list = [...shown].sort((a, b) => a - b);
  list.forEach((p, i) => {
    if(i > 0 && p - list[i - 1] > 1) box.appendChild(gap());
    box.appendChild(p === F.page ? num(p) : nav(String(p), p, false));
  });
  box.appendChild(nav('›', F.page + 1, F.page >= pages));

  const size = document.createElement('select');
  [10, 20, 50].forEach(n => {
    const o = document.createElement('option');
    o.value = String(n); o.textContent = `每页 ${n} 条`;
    if(n === F.pageSize) o.selected = true;
    size.appendChild(o);
  });
  size.onchange = () => { F.pageSize = Number(size.value) || 10; F.page = 1; load(); };
  box.appendChild(size);
}

// 厂区下拉：厂区管理里配置的厂区 + 「其他」
function fillAreaOptions(){
  const sel = $('alArea');
  sel.textContent = '';
  sel.appendChild(new Option('全部厂区', ''));
  const names = areaList().map(a => a.name || a.prefix);
  if(!names.includes('其他')) names.push('其他');
  names.forEach(n => sel.appendChild(new Option(n, n)));
  sel.value = F.area;
}

// 链路下拉：按当前厂区过滤（厂区下的链路才列出）
function linkIdsOfArea(area){
  const ids = [];
  (state.currentDevices || []).forEach(d => {
    if(area && areaOf(d.label || d.deviceId) !== area) return;
    if(d.linkId && !ids.includes(d.linkId)) ids.push(d.linkId);
  });
  const cfgLinks = (window.currentConfig && Array.isArray(window.currentConfig.links)) ? window.currentConfig.links : [];
  ids.sort((x, y) => {
    const ix = cfgLinks.findIndex(l => l.linkId === x), iy = cfgLinks.findIndex(l => l.linkId === y);
    return (ix < 0 ? 1e6 : ix) - (iy < 0 ? 1e6 : iy);
  });
  return ids;
}

function fillLinkOptions(){
  const sel = $('alLink');
  sel.textContent = '';
  sel.appendChild(new Option('全部链路', ''));
  linkIdsOfArea(F.area).forEach(id => sel.appendChild(new Option(`链路 ${id}`, id)));
  if(!linkIdsOfArea(F.area).includes(F.linkId)) F.linkId = '';
  sel.value = F.linkId;
}

function syncChips(){
  $('alChips').querySelectorAll('span[data-lvl]').forEach(s => {
    const lv = s.dataset.lvl;
    s.classList.toggle('on', lv === 'all' ? !F.levels.length : F.levels.includes(Number(lv)));
  });
}

export function openAlerts(){
  F.page = 1;
  fillAreaOptions();
  fillLinkOptions();
  syncChips();
  $('alTime').value = String(F.hours);
  $('alertModal').classList.add('show');
  load();
}

async function exportCsv(){
  const endTs = Date.now();
  const startTs = endTs - F.hours * 3600 * 1000;
  try{
    const r = await api.queryEvents({
      startTs, endTs, area: F.area, linkId: F.linkId,
      levels: F.levels, page: 1, pageSize: 2000
    });
    const rows = r.rows || [];
    if(!rows.length){ showToast('当前筛选条件下没有记录可导出'); return; }
    const head = ['时间', '厂区', '链路', '点位', '通道', '等级', '触发值(V)', '持续时长', '状态'];
    const body = rows.map(x => [
      dt(new Date(x.startTs)),
      x.area || '其他',
      x.linkId || '--',
      x.label || x.deviceId,
      x.deviceId,
      LEVEL_NAME[x.level] || '',
      x.value == null ? '' : Math.round(x.value),
      durationText(x.durationMs),
      x.ongoing ? '持续中' : '已消退'
    ]);
    const csv = [head, ...body].map(cols => cols.map(csvCell).join(',')).join('\r\n');
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), `报警记录_${stamp}.csv`);
  }catch(e){
    console.error('报警记录导出失败', e);
    showToast('导出失败');
  }
}

export function initAlertModal(){
  const modal = $('alertModal');
  $('alClose').onclick = () => modal.classList.remove('show');
  modal.addEventListener('click', e => { if(e.target === modal) modal.classList.remove('show'); });

  $('alArea').onchange = () => {
    F.area = $('alArea').value;
    F.page = 1;
    fillLinkOptions();
    load();
  };
  $('alLink').onchange = () => { F.linkId = $('alLink').value; F.page = 1; load(); };
  $('alTime').onchange = () => { F.hours = Number($('alTime').value) || 1; F.page = 1; load(); };
  $('alExport').onclick = exportCsv;
  $('alChips').addEventListener('click', e => {
    const s = e.target.closest('span[data-lvl]');
    if(!s) return;
    if(s.dataset.lvl === 'all'){
      F.levels = [];
    } else {
      const lv = Number(s.dataset.lvl);
      const i = F.levels.indexOf(lv);
      if(i >= 0) F.levels.splice(i, 1); else F.levels.push(lv);
    }
    F.page = 1;
    syncChips();
    load();
  });
}
