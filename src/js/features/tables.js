import { state } from '../core/state.js';
import { LVN, LVC, LVCLS } from '../core/constants.js';
import { $, pad } from '../core/dom.js';
import { openDetail } from './detail.js';

export function renderDataTable(){
  const tb = $('dataTable');
  if(!state.currentDevices.length){ tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#7fa8d4;padding:20px">等待数据...</td></tr>'; syncTableClone(tb); return; }
  // 只展示在线点位；离线点位统一在“实时离线点位”面板查看
  const list = state.currentDevices.filter(d => d.online);
  if(!list.length){ tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#7fa8d4;padding:20px">暂无在线点位</td></tr>'; syncTableClone(tb); return; }
  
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
    tr.querySelector('.tp').textContent = d.temperature != null ? Number(d.temperature).toFixed(1) + '℃' : '--';
    tr.querySelector('.hm').textContent = d.humidity != null ? Number(d.humidity).toFixed(1) + '%' : '--';
    const ts = d.ts || Date.now();
    const dt = new Date(ts);
    tr.querySelector('.tm').textContent = `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  });
  syncTableClone(tb);
}

// 内容超出一屏时复制一份行到表尾，配合自动滚动实现“跑马灯”式无缝循环（滚到原内容末尾时减去原内容高度）
function syncTableClone(tbody){
  const table = tbody.closest('table');
  const box = tbody.closest('.panel-body');
  if(!table || !box) return;
  let clone = table.querySelector('tbody.grid-clone');
  if(box._noClone){ if(clone) clone.remove(); box._wrapAt = 0; return; }  // 手动滚动时只保留真实的一组数据
  if(clone) clone.style.display = 'none';            // 先隐藏，避免复制体高度影响溢出判断
  const need = tbody.rows.length > 0 && table.offsetHeight > box.clientHeight;
  if(!need){
    if(clone) clone.remove();
    box._wrapAt = 0;
    return;
  }
  if(!clone){
    clone = document.createElement('tbody');
    clone.className = 'grid-clone';
    // 复制的行没有绑定 JS 事件，用事件委托接住点击
    clone.addEventListener('click', e => {
      const tr = e.target.closest('tr');
      if(tr && tr.dataset.id) openDetail(tr.dataset.id);
    });
    table.appendChild(clone);
  }
  clone.style.display = '';
  clone.innerHTML = tbody.innerHTML;
  box._wrapAt = tbody.offsetHeight;                  // 原内容高度 = 无缝循环的回绕点
}

export function renderOfflineTable(){
  // waiting = 链路重启后尚未读到过的点位，暂不当作离线，避免切换模拟模式时闪出一批“离线点位”
  const off = state.currentDevices.filter(d => !d.online && !d.waiting);
  const tb = $('offlineTable');
  const cnt = $('offlineCount');
  cnt.textContent = off.length;
  if(!off.length){
    const waiting = state.currentDevices.some(d => d.waiting);
    const tip = waiting ? (state.isCollecting ? '正在连接点位...' : '等待采集数据...') : '✓ 全部点位在线';
    tb.innerHTML = `<tr><td colspan="5" style="text-align:center;color:${waiting ? '#7fa8d4' : '#28d17c'};padding:20px">${tip}</td></tr>`;
    syncTableClone(tb); return;
  }
  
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
  syncTableClone(tb);
}

// 底部点位表自动滚动：鼠标移入暂停；滚到复制体入口时回绕，形成无缝跑马灯
export function initTableAutoScroll(){
  const SPEED = 0.024;        // 像素/毫秒（约 24px/秒）
  document.querySelectorAll('.bottom-row .panel-body').forEach(box => {
    let hover = false;
    let acc = 0;              // 亚像素累计：scrollTop 会被取整，直接赋 0.4px 会原地不动
    let last = 0;
    const tbody = box.querySelector('tbody:not(.grid-clone)');
    box.addEventListener('mouseenter', () => {
      hover = true;
      box._noClone = true;    // 手动查看期间移除复制体，只留真实数据
      if(tbody) syncTableClone(tbody);
      acc = 0;
    });
    box.addEventListener('mouseleave', () => {
      hover = false;
      box._noClone = false;   // 恢复复制体，继续无缝循环
      if(tbody) syncTableClone(tbody);
      acc = 0;
    });
    box.addEventListener('scroll', () => { if(hover) acc = 0; });
    const step = (ts) => {
      if(!last) last = ts;
      const dt = Math.min(100, ts - last);
      last = ts;
      const max = box.scrollHeight - box.clientHeight;
      if(!hover && max > 0){
        const wrapAt = box._wrapAt || 0;
        if(wrapAt > 0 && box.scrollTop >= wrapAt){
          box.scrollTop -= wrapAt;   // 复制体与原内容一致，回绕后画面无缝衔接
          acc = 0;
        } else {
          acc += dt * SPEED;
          const add = Math.floor(acc);
          if(add > 0){ acc -= add; box.scrollTop = Math.min(max, box.scrollTop + add); }
        }
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
