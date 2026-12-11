import { state } from '../core/state.js';
import { $ } from '../core/dom.js';
import { groupByLink, areaOf, areaCode, tally } from './areas.js';
import { openDetail } from './detail.js';
import { initPointCurve, resetPointCurve, syncPointCurve } from './point-curve.js';

// 等级 → 卡片配色（等级由整卡底色表达，不再写文字胶囊）const GRADE_CLS = ['', 'y', 'or', 'a'];

function devicesOf(scope){
  if(scope.mode === 'link') return state.currentDevices.filter(d => (d.linkId || '--') === scope.key);
  return state.currentDevices.filter(d => areaOf(d.label || d.deviceId) === scope.key);
}

function fmtVolt(v){
  return (v >= 0 ? '+' : '') + Math.round((v || 0) * 1000);
}

function pointCard(d){
  const off = !d.online && !d.waiting;
  const hasVal = !off && d.value != null;
  const el = document.createElement('div');
  el.className = 'pcard' + (off ? ' o' : (GRADE_CLS[d.grade || 0] ? ' ' + GRADE_CLS[d.grade || 0] : '')) +
    (state.activeDeviceId === d.deviceId ? ' sel' : '');
  el.dataset.id = d.deviceId;
  el.title = off ? '离线点位，点击查看详情' : '点击查看点位详情';

  const name = document.createElement('div'); name.className = 'pc-name';
  name.textContent = d.label || d.deviceId;
  const dev = document.createElement('div'); dev.className = 'pc-dev';
  dev.textContent = `${d.deviceId} · 从站 ${d.slave != null ? d.slave : '--'}`;
  const val = document.createElement('div'); val.className = 'pc-val';
  const b = document.createElement('b');
  b.textContent = hasVal ? fmtVolt(d.value) : '--';
  val.appendChild(b);
  if(hasVal) val.appendChild(document.createTextNode('V'));

  el.append(name, dev, val);
  return el;
}

function groupHeader(gr){
  const h = document.createElement('div'); h.className = 'pgh';
  const l = document.createElement('span'); l.className = 'pgl';
  l.textContent = `链路 ${gr.key} · ${gr.host || '--'}:${gr.port || '--'}`;
  const n = document.createElement('span'); n.className = 'pgn';
  n.textContent = `${gr.devices.length} 个点位`;
  h.append(l, n);
  const bad = tally(gr.devices).abnormal;
  if(bad > 0){
    const a = document.createElement('span'); a.className = 'pga'; a.textContent = `${bad} 项异常`;
    h.appendChild(a);
  }
  return h;
}

export function renderAreaDetail(){
  const scope = state.areaDetail;
  if(!scope) return;
  const list = devicesOf(scope);
  const first = list[0] || {};
  $('adTitle').textContent = scope.mode === 'link'
    ? `链路 ${scope.key}`
    : `${scope.key}（${areaCode(scope.key)}）`;
  $('adSub').textContent = scope.mode === 'link'
    ? `${first.host || '--'}:${first.port || '--'} · ${list.length} 个点位`
    : `厂区编码 ${areaCode(scope.key)} · ${list.length} 个点位`;

  // KPI 六卡：点位数 / 正常 / 一级 / 二级 / 三级 / 离线
  const t = tally(list);
  const lv = [0, 0, 0, 0];
  list.forEach(d => { if(d.online) lv[d.grade || 0]++; });
  $('adKpiTotal').textContent = t.total;
  $('adKpiNormal').textContent = t.normal;
  $('adKpi1').textContent = lv[1];
  $('adKpi2').textContent = lv[2];
  $('adKpi3').textContent = lv[3];
  $('adKpiOff').textContent = t.offline;

  // 点位卡片：按链路分组，只有一条链路时不显示组标题
  const groups = groupByLink(list);
  const box = $('adCards');
  box.textContent = '';
  groups.forEach(gr => {
    const wrap = document.createElement('div'); wrap.className = 'pgroup';
    if(groups.length > 1) wrap.appendChild(groupHeader(gr));
    const cards = document.createElement('div'); cards.className = 'pgcards';
    gr.devices.forEach(d => cards.appendChild(pointCard(d)));
    wrap.appendChild(cards);
    box.appendChild(wrap);
  });

  syncPointCurve();
}

export function openAreaDetail(scope){
  state.areaDetail = scope;
  resetPointCurve();
  $('areaDetailModal').classList.add('show');
  renderAreaDetail();
}

export function closeAreaDetail(){
  state.areaDetail = null;
  $('areaDetailModal').classList.remove('show');
}

export function initAreaDetail(){
  $('adClose').onclick = closeAreaDetail;
  const mask = $('areaDetailModal');
  mask.addEventListener('click', e => { if(e.target === mask) closeAreaDetail(); });
  $('adCards').addEventListener('click', e => {
    const c = e.target.closest('.pcard');
    if(!c || !c.dataset.id) return;
    $('adCards').querySelectorAll('.pcard.sel').forEach(x => x.classList.remove('sel'));
    c.classList.add('sel');
    openDetail(c.dataset.id);
  });
}
