import { state } from '../core/state.js';
import { $ } from '../core/dom.js';

export function renderLinkStatus(links){
  links = links || [];
  // 顶栏状态灯：只要有一条链路在线就绿，全离线或无数据红
  const anyOnline = links.some(l => l.connected);
  const anyTrying = links.some(l => !l.connected);
  const dot = $('linkDot');
  dot.style.background = anyOnline ? '#28d17c' : '#ff6273';
  dot.style.boxShadow = anyOnline ? '0 0 8px #28d17c88' : '0 0 8px #ff627388';
  if(anyOnline && anyTrying){ dot.style.background = '#fbbf24'; dot.style.boxShadow = '0 0 8px #fbbf2488'; }

  // 弹窗里也实时更新（如果打开着）
  if($('linkModal').classList.contains('show')){
    renderLinkModal(links);
  }
}

export function renderLinkModal(links){
  links = links || [];
  const hostCfg = (window.currentConfig && window.currentConfig.links) || [];
  const list = $('linkModalList');
  // 实时刷新会重建 DOM，先保存滚动位置，避免用户拖动后回到顶部
  const modalBody = $('linkModal').querySelector('.modal-body');
  const bodyScrollTop = modalBody ? modalBody.scrollTop : 0;
  const slaveScrollTops = {};
  list.querySelectorAll('.link-slave-list').forEach(el => { slaveScrollTops[el.dataset.linkId] = el.scrollTop; });
  if(!links.length){
    list.innerHTML = '<div style="color:#7fa8d4;text-align:center;padding:40px 0">暂无链路，可到 ⚙ 配置 添加</div>';
    return;
  }

  list.innerHTML = links.map(l => {
    const color = l.connected ? '#28d17c' : '#ff6273';
    const cfg = hostCfg.find(c => c.linkId === l.linkId) || {};
    const slaveCount = (l.slaves || []).length;
    const okCount = (l.slaves || []).filter(s => s.ok).length;
    const failCount = slaveCount - okCount;
    const lastErr = l.lastError
      ? `${l.lastError}${l.lastErrorTs ? '（' + new Date(l.lastErrorTs).toLocaleTimeString('zh-CN',{hour12:false}) + '）' : ''}`
      : '--';
    const lastTs = l.lastDataTs ? new Date(l.lastDataTs).toLocaleTimeString('zh-CN',{hour12:false}) : '--';

    const slaveList = (l.slaves || []).map(s => {
      const sc = s.ok ? '#28d17c' : '#ff6273';
      return `<div style="display:flex;align-items:center;gap:6px;padding:3px 8px;background:rgba(8,28,56,.3);border-radius:3px;border-left:2px solid ${sc}">
        <span style="color:${sc};font-size:11px">●</span>
        <span style="color:#a5edff;font-size:11px;font-variant-numeric:tabular-nums">从站${s.slave||'?'}</span>
        <span style="color:#7fa8d4;font-size:10px">${s.label||'--'}</span>
        <span style="margin-left:auto;color:#5f7691;font-size:10px">${s.ok?'✓':'✗'}</span>
      </div>`;
    }).join('');

    return `<div style="border:1px solid rgba(56,189,248,.18);border-radius:8px;background:rgba(8,28,56,.35);overflow:hidden;display:flex;flex-direction:column;flex:1 1 0;min-height:170px">
      <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(8,28,56,.5);border-bottom:1px solid rgba(56,189,248,.12)">
        <span style="color:${color};font-weight:700;font-size:13px">${l.linkId}</span>
        <span style="color:#7fa8d4;font-size:11px;font-variant-numeric:tabular-nums">${l.host}:${l.port}</span>
        ${cfg.mock ? '<span style="color:#a78bfa;font-size:10px;background:rgba(168,85,247,.12);border:1px solid rgba(168,85,247,.3);padding:1px 6px;border-radius:3px">模拟模式</span>' : ''}
        <span style="margin-left:auto;display:flex;align-items:center;gap:8px">
          <span style="color:#7fa8d4;font-size:11px">最后数据 <b style="color:#a5edff;margin-left:3px">${lastTs}</b></span>
          <span style="color:${color};font-weight:600;font-size:12px">${l.connected?'● 在线':'○ 离线'}</span>
        </span>
      </div>
      <div style="display:flex;gap:14px;padding:10px 14px;flex:1;min-height:0">
        <div style="flex:1;min-width:0;overflow:hidden">
          <div style="color:#7fa8d4;font-size:11px;margin-bottom:6px">链路指标</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;font-size:11px">
            <div style="color:#7fa8d4">协议模式</div><div style="color:#a5edff">${cfg.protocol==='tcp'?'Modbus-TCP':'RTU 透传'}</div>
            <div style="color:#7fa8d4">采集间隔</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${cfg.interval||1000} ms</div>
            <div style="color:#7fa8d4">超时设置</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${cfg.timeout||3000} ms</div>
            <div style="color:#7fa8d4">从站总数</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${slaveCount}</div>
            <div style="color:#7fa8d4">成功/失败</div><div>${okCount>0?`<span style="color:#28d17c">${okCount}</span>`:`<span style="color:#5f7691">0</span>`}<span style="color:#5f7691">/</span>${failCount>0?`<span style="color:#ff6273">${failCount}</span>`:`<span style="color:#5f7691">0</span>`}</div>
            <div style="color:#7fa8d4">最近错误</div><div style="color:#ff6273;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${lastErr}">${lastErr}</div>
          </div>
        </div>
        <div style="flex:1;min-width:0;min-height:0;display:flex;flex-direction:column">
          <div style="color:#7fa8d4;font-size:11px;margin-bottom:6px">从站通道 ${slaveCount>0?`(${okCount}在线)`:''}</div>
          <div class="link-slave-list" data-link-id="${l.linkId}" style="flex:1;min-height:0;overflow-y:auto">
            ${slaveList || '<div style="color:#5f7691;font-size:11px">暂无从站</div>'}
          </div>
        </div>
      </div>
    </div>`;
  }).join('');

  // 与上方保存配对：在下次绘制前恢复各链路及弹窗主体的位置
  list.querySelectorAll('.link-slave-list').forEach(el => {
    const top = slaveScrollTops[el.dataset.linkId];
    if(top != null) el.scrollTop = top;
  });
  if(modalBody) modalBody.scrollTop = bodyScrollTop;
}

export function openLinkModal(){
  $('linkModal').classList.add('show');
  let links = state.lastLinks;
  // 尚未开始采集（没有实时快照）时，用配置生成占位链路，保证能看到已配置的链路结构
  if(!links || !links.length){
    const cfgLinks = (window.currentConfig && window.currentConfig.links) || [];
    links = cfgLinks.map(l => ({
      linkId: l.linkId, host: l.host, port: l.port, mock: !!l.mock,
      connected: false, lastDataTs: null, lastError: '',
      slaves: (l.slaves || []).map(s => ({
        slave: s.slave, label: s.label || s.deviceId, deviceId: s.deviceId, ok: false
      }))
    }));
  }
  renderLinkModal(links);
}

export function closeLinkModal(){ $('linkModal').classList.remove('show'); }

// 链路弹窗事件接线：顶栏入口、关闭按钮、点击遮罩关闭
export function initLinkModal(){
  $('linkBtn').onclick = openLinkModal;
  $('linkClose').onclick = closeLinkModal;
  $('linkModal').onclick = e => { if(e.target.id === 'linkModal') closeLinkModal(); };
}
