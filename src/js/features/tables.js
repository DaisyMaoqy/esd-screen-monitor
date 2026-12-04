import { state } from '../core/state.js';
import { LVN, LVC, LVCLS } from '../core/constants.js';
import { $, pad } from '../core/dom.js';
import { openDetail } from './detail.js';

export function renderDataTable(){
  const tb = $('dataTable');
  if(!state.currentDevices.length){ tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#7fa8d4;padding:20px">等待数据...</td></tr>'; return; }
  // 只展示在线点位；离线点位统一在“实时离线点位”面板查看
  const list = state.currentDevices.filter(d => d.online);
  if(!list.length){ tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#7fa8d4;padding:20px">暂无在线点位</td></tr>'; return; }
  
  // 复用行 DOM
  const rows = tb.children;
  const needRebuild = rows.length !== list.length || 
    [...rows].some((tr,i) => tr.dataset.id !== list[i].deviceId);
  
  if(needRebuild){
    tb.innerHTML = '';
    list.forEach(d => {
      const tr = document.createElement('tr');
      tr.dataset.id = d.deviceId;
      tr.innerHTML = `<td class="name"></td><td class="id"></td><td class="val"></td><td class="st"></td><td class="tp"></td><td class="hm"></td><td class="tm"></td>`;
      tr.onclick = () => openDetail(d.deviceId);
      tb.appendChild(tr);
    });
  }
  
  list.forEach((d,i) => {
    const tr = tb.children[i]; if(!tr) return;
    tr.querySelector('.name').textContent = d.label || d.deviceId;
    tr.querySelector('.id').textContent = d.deviceId;
    const v = d.value != null ? Math.round(d.value*1000) : null;
    if(v == null || !d.online){
      tr.querySelector('.val').textContent = '--';
      tr.querySelector('.val').className = 'val lv-blue';
      tr.querySelector('.st').innerHTML = '<span class="status-pill" style="background:#3a4a5a;color:#b7d5e3">离线</span>';
    } else {
      tr.querySelector('.val').textContent = (v>0?'+':'') + v;
      tr.querySelector('.val').className = 'val ' + LVCLS[d.grade || 0];
      tr.querySelector('.st').innerHTML = `<span class="status-pill" style="background:${LVC[d.grade||0]}">${LVN[d.grade||0]}</span>`;
    }
    tr.querySelector('.tp').textContent = d.temperature != null ? d.temperature + '℃' : '--';
    tr.querySelector('.hm').textContent = d.humidity != null ? d.humidity + '%' : '--';
    const ts = d.ts || Date.now();
    const dt = new Date(ts);
    tr.querySelector('.tm').textContent = `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  });
}

export function renderOfflineTable(){
  const off = state.currentDevices.filter(d => !d.online);
  const tb = $('offlineTable');
  const cnt = $('offlineCount');
  cnt.textContent = off.length;
  if(!off.length){ tb.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#28d17c;padding:20px">✓ 全部点位在线</td></tr>'; return; }
  
  tb.innerHTML = off.slice(0,20).map(d => {
    const time = d.ts ? new Date(d.ts) : null;
    const timeStr = time ? `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}` : '--';
    return `<tr onclick="openDetail('${d.deviceId}')">
      <td style="color:#f0fdff;font-weight:600">${d.label || d.deviceId}</td>
      <td style="color:#7fa8d4;font-variant-numeric:tabular-nums">${d.deviceId}</td>
      <td><span class="status-pill" style="background:#ff6273">● 离线</span></td>
      <td>${timeStr}</td>
      <td style="color:#7fa8d4">${d.linkId || '--'}</td>
    </tr>`;
  }).join('');
}
