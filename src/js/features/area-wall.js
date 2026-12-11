import { state } from '../core/state.js';
import { $ } from '../core/dom.js';
import { groupByArea, groupByLink, tally } from './areas.js';
import { openAreaDetail } from './area-detail.js';

// 卡片里的一个放大数字（四数之一）
function num(cls, value, label){
  const box = document.createElement('div');
  box.className = 'an ' + cls + (value === 0 ? ' zero' : '');
  const b = document.createElement('b'); b.textContent = value;
  const s = document.createElement('span'); s.textContent = label;
  box.append(b, s);
  return box;
}

function card(g){
  const t = tally(g.devices);
  const bad = t.abnormal > 0;
  const el = document.createElement('div');
  el.className = 'acard' + (bad ? ' bad' : '');
  el.dataset.key = g.key;
  el.title = `${g.name} · ${t.total} 个点位，点击查看点位卡片`;

  const head = document.createElement('div'); head.className = 'ac-head';
  const name = document.createElement('span'); name.className = 'ac-name'; name.textContent = g.name;
  const code = document.createElement('span'); code.className = 'ac-code'; code.textContent = g.code || '--';
  head.append(name, code);
  if(bad){
    const flag = document.createElement('span');
    flag.className = 'ac-flag';
    flag.textContent = `${t.abnormal} 项异常`;
    head.appendChild(flag);
  }

  const nums = document.createElement('div'); nums.className = 'ac-nums';
  nums.append(
    num('t', t.total, '设备总数'),
    num('g', t.normal, '正常'),
    num('r', t.abnormal, '异常'),
    num('o', t.offline, '离线')
  );

  const hint = document.createElement('div'); hint.className = 'click-hint'; hint.textContent = '详情 ›';
  el.append(head, nums, hint);
  return el;
}

// 中列卡片墙：按厂区 / 按链路两种口径复用同一套卡片
export function initAreaWall(){
  const tabs = $('wallTabs');
  if(tabs) tabs.addEventListener('click', e => {
    const s = e.target.closest('span[data-wall]');
    if(!s || s.classList.contains('on')) return;
    tabs.querySelectorAll('span').forEach(x => x.classList.toggle('on', x === s));
    state.wallMode = s.dataset.wall;
    renderAreaWall();
  });
  const wall = $('areaWall');
  if(wall) wall.addEventListener('click', e => {
    const c = e.target.closest('.acard');
    if(c && c.dataset.key) openAreaDetail({ mode: state.wallMode, key: c.dataset.key });
  });
}

export function renderAreaWall(){
  const track = $('areaTrack');
  if(!track) return;
  const mode = state.wallMode === 'link' ? 'link' : 'area';
  const groups = mode === 'link' ? groupByLink(state.currentDevices) : groupByArea(state.currentDevices);

  let normal = 0, abnormal = 0, offline = 0;
  groups.forEach(g => {
    const t = tally(g.devices);
    normal += t.normal; abnormal += t.abnormal; offline += t.offline;
  });
  const sum = $('wallSummary');
  if(sum) sum.textContent = `正常 ${normal} · 异常 ${abnormal} · 离线 ${offline}`;

  track.textContent = '';
  if(!groups.length){
    const empty = document.createElement('div');
    empty.className = 'wall-empty';
    empty.textContent = '等待采集启动...';
    track.appendChild(empty);
    return;
  }
  groups.forEach(g => track.appendChild(card(g)));
}
