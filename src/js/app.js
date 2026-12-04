import { state } from './core/state.js';
import { LVN, LVC, LVCLS, MAX_TREND } from './core/constants.js';
import { $, pad } from './core/dom.js';
import { api } from './core/api.js';

// ---------- 时钟 ----------
function updateClock(){
  const d = new Date();
  $('clock').textContent = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
updateClock();
setInterval(updateClock, 1000);

// ---------- 采集状态 ----------
$('startBtn').onclick = () => {
  if(state.isCollecting){ api.stopCollect(); $('startBtn').textContent='▶ 开始采集'; $('startBtn').classList.remove('running'); $('startBtn').classList.add('primary'); }
  else{ api.startCollect(); $('startBtn').textContent='■ 停止采集'; $('startBtn').classList.add('running'); $('startBtn').classList.remove('primary'); }
};
$('floatBtn').onclick = () => api.toggleFloat();
$('configBtn').onclick = () => openConfig();

// ---------- 主数据 ----------

// ---------- 实时播报跑马灯 ----------
// 取当前报警点位（等级降序、电压降序），内容不变时不重排避免动画重启
function updateTicker(){
  const track = $('tickerTrack');
  if(!track) return;
  const alarms = (state.currentDevices||[]).filter(d => d.online && (d.grade||0) >= 1)
    .sort((a,b) => ((b.grade||0)-(a.grade||0)) || (Math.abs(b.value||0)-Math.abs(a.value||0)));
  let html;
  if(!alarms.length){
    const onlineCnt = (state.currentDevices||[]).filter(d => d.online).length;
    html = onlineCnt > 0
      ? `<span>各点位运行正常，无报警 · 当前 ${onlineCnt} 个点位实时监测中</span>`
      : '<span>静电监控系统就绪 · 点击"开始采集"获取实时点位数据</span>';
  } else {
    const lvName = ['','一级报警（黄色）','二级预警（橙色）','三级报警（红色）'];
    const lvCls = ['','lv-yellow','lv-orange','lv-red'];
    html = alarms.slice(0,6).map(d => {
      const v = (d.value||0)*1000;
      return `<span>${d.label||d.deviceId} 静电值 <em class="${lvCls[d.grade]}">${v>=0?'+':''}${v.toFixed(1)} V</em> · ${lvName[d.grade]}</span>`;
    }).join('');
  }
  if(track.dataset.k !== html){ track.dataset.k = html; track.innerHTML = html; }
}

// ---------- 蜂鸣报警（Web Audio） ----------
function getAudioCtx(){
  if(!state.audioCtx){
    const AC = window.AudioContext || window.webkitAudioContext;
    if(AC) state.audioCtx = new AC();
  }
  if(state.audioCtx && state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(()=>{});
  return state.audioCtx;
}
// 浏览器自动播放策略：首次用户交互时解锁音频
document.addEventListener('click', () => { getAudioCtx(); }, { once:true });

function beepOnce(freq, startOffset, duration){
  const ctx = getAudioCtx();
  if(!ctx) return;
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain); gain.connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + duration + 0.02);
}
// level: 1缓(4s周期单声) 2急(2s周期双声) 3连续急促(1s周期三声)
function playBuzzPattern(level){
  if(level === 1){ beepOnce(880, 0, 0.28); }
  else if(level === 2){ beepOnce(1200, 0, 0.16); beepOnce(1200, 0.24, 0.16); }
  else if(level === 3){ beepOnce(1600, 0, 0.12); beepOnce(1600, 0.18, 0.12); beepOnce(1600, 0.36, 0.12); }
}
function maybeBuzz(lvArr){
  if(!state.buzzCfg.enabled) return;
  let level = 0;
  if(lvArr[3] > 0 && state.buzzCfg.lv3) level = 3;
  else if(lvArr[2] > 0 && state.buzzCfg.lv2) level = 2;
  else if(lvArr[1] > 0 && state.buzzCfg.lv1) level = 1;
  if(!level) return;
  const period = level === 3 ? 1000 : level === 2 ? 2000 : 4000;
  const now = Date.now();
  if(now - state.lastBuzzTs >= period){
    state.lastBuzzTs = now;
    playBuzzPattern(level);
  }
}
function updateBuzzerBtn(){
  $('buzzerBtn').innerHTML = state.buzzCfg.enabled ? '🔊 蜂鸣' : '🔇 已静音';
  $('buzzerBtn').style.opacity = state.buzzCfg.enabled ? '1' : '.55';
}
api.getConfig().then(c => {
  if(c && c.buzzer) state.buzzCfg = Object.assign(state.buzzCfg, c.buzzer);
  updateBuzzerBtn();
}).catch(()=>{});
$('buzzerBtn').onclick = async () => {
  state.buzzCfg.enabled = !state.buzzCfg.enabled;
  updateBuzzerBtn();
  try{
    const c = await api.getConfig();
    c.buzzer = state.buzzCfg;
    state.cfgCurrent = c;
    window.currentConfig = c;
    await api.setConfig(c);
  }catch(e){ console.error('蜂鸣开关保存失败', e); }
};

// ---------- 接收入屏数据 ----------
api.onData(d => {
  state.currentDevices = d.devices || [];
  const stats = d.stats || {};
  
  // 左列上：实时概况
  const online = stats.online || 0;
  const offline = stats.offline || 0;
  const total = online + offline;
  $('kOnline').textContent = online;
  $('kOffline').textContent = offline;
  $('kNodes').textContent = total;
  // 正常点位率 = 正常点位(在线且无报警) / 接入点位（离线计入分母）
  const lv = [0,0,0,0];
  state.currentDevices.forEach(x => { lv[x.grade||0]++; });
  const normalCount = state.currentDevices.filter(x => x.online && (x.grade||0) === 0).length;
  const rateNum = total > 0 ? normalCount * 100 / total : 0;
  const rateText = total > 0 ? rateNum.toFixed(2) + '%' : '--';
  $('kNormalRate').textContent = rateText;
  $('glsRateText').textContent = rateText;
  $('glsBar').style.width = rateNum + '%';

  // 左列下：静电报警统计（峰值 = 全场近 2 分钟滚动窗口内的最大绝对电压；窗口空时保底用当前瞬时值）
  $('kLv1').textContent = lv[1];
  $('kLv2').textContent = lv[2];
  $('kLv3').textContent = lv[3];
  maybeBuzz(lv);  // 一/二/三级报警触发蜂鸣（受开关控制）
  let peakV = 0;
  state.currentDevices.forEach(d => {
    const cur = Math.abs((d.value||0)*1000);
    peakV = Math.max(peakV, cur);
    const td = state.trendData[d.deviceId];
    if(td) td.forEach(p => { peakV = Math.max(peakV, Math.abs(p.v||0)); });
  });
  $('kPeak').textContent = peakV > 0 ? Math.round(peakV).toLocaleString('en-US') : '--';
  
  // 更新趋势缓冲
  state.currentDevices.forEach(x => {
    if(x.online && x.value != null){
      const arr = state.trendData[x.deviceId] = state.trendData[x.deviceId] || [];
      arr.push({ t: x.ts || Date.now(), v: Math.round((x.value||0)*1000), grade: x.grade || 0 });
      if(arr.length > MAX_TREND) arr.shift();
    }
  });
  
  state.lastLinks = d.links || [];
  renderLinkStatus(state.lastLinks);
  renderDataTable();
  renderOfflineTable();
  drawMainTrend();
  drawFactoryBar();
  updateTicker();

  // 如果详情弹窗打开，实时更新
  if(state.activeDeviceId){
    const dev = state.currentDevices.find(x => x.deviceId === state.activeDeviceId);
    if(dev) updateRealtimeDetail(dev);
  }
});

api.onCollectState(s => {
  state.isCollecting = s.collecting;
  $('startBtn').textContent = s.collecting ? '■ 停止采集' : '▶ 开始采集';
  $('startBtn').classList.toggle('running', s.collecting);
  $('startBtn').classList.toggle('primary', !s.collecting);
});

// ---------- 链路状态（顶栏状态灯 + 弹窗） ----------
function renderLinkStatus(links){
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

function renderLinkModal(links){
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
    const lastErr = l.lastError || '--';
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

    return `<div style="border:1px solid rgba(56,189,248,.18);border-radius:8px;background:rgba(8,28,56,.35);overflow:hidden">
      <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(8,28,56,.5);border-bottom:1px solid rgba(56,189,248,.12)">
        <span style="color:${color};font-weight:700;font-size:13px">${l.linkId}</span>
        <span style="color:#7fa8d4;font-size:11px;font-variant-numeric:tabular-nums">${l.host}:${l.port}</span>
        ${cfg.mock ? '<span style="color:#a78bfa;font-size:10px;background:rgba(168,85,247,.12);border:1px solid rgba(168,85,247,.3);padding:1px 6px;border-radius:3px">模拟模式</span>' : ''}
        <span style="margin-left:auto;display:flex;align-items:center;gap:8px">
          <span style="color:#7fa8d4;font-size:11px">最后数据 <b style="color:#a5edff;margin-left:3px">${lastTs}</b></span>
          <span style="color:${color};font-weight:600;font-size:12px">${l.connected?'● 在线':'○ 离线'}</span>
        </span>
      </div>
      <div style="display:flex;gap:14px;padding:10px 14px">
        <div style="flex:1;min-width:0">
          <div style="color:#7fa8d4;font-size:11px;margin-bottom:6px">链路指标</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;font-size:11px">
            <div style="color:#7fa8d4">采集间隔</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${cfg.interval||1000} ms</div>
            <div style="color:#7fa8d4">超时设置</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${cfg.timeout||1000} ms</div>
            <div style="color:#7fa8d4">从站总数</div><div style="color:#a5edff;font-variant-numeric:tabular-nums">${slaveCount}</div>
            <div style="color:#7fa8d4">成功/失败</div><div>${okCount>0?`<span style="color:#28d17c">${okCount}</span>`:`<span style="color:#5f7691">0</span>`}<span style="color:#5f7691">/</span>${failCount>0?`<span style="color:#ff6273">${failCount}</span>`:`<span style="color:#5f7691">0</span>`}</div>
            <div style="color:#7fa8d4">最近错误</div><div style="color:#ff6273;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${lastErr}">${lastErr}</div>
          </div>
        </div>
        <div class="link-slave-list" data-link-id="${l.linkId}" style="flex:1;min-width:0;max-height:160px;overflow-y:auto">
          <div style="color:#7fa8d4;font-size:11px;margin-bottom:6px">从站通道 ${slaveCount>0?`(${okCount}在线)`:''}</div>
          ${slaveList || '<div style="color:#5f7691;font-size:11px">暂无从站</div>'}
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

function openLinkModal(){
  $('linkModal').classList.add('show');
  renderLinkModal(state.lastLinks);
}
function closeLinkModal(){ $('linkModal').classList.remove('show'); }

$('linkBtn').onclick = openLinkModal;
$('linkClose').onclick = closeLinkModal;
$('linkModal').onclick = e => { if(e.target.id === 'linkModal') closeLinkModal(); };

// ---------- 数据表格 ----------
function renderDataTable(){
  const tb = $('dataTable');
  if(!state.currentDevices.length){ tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#7fa8d4;padding:20px">等待数据...</td></tr>'; return; }
  
  // 复用行 DOM
  const rows = tb.children;
  const needRebuild = rows.length !== state.currentDevices.length || 
    [...rows].some((tr,i) => tr.dataset.id !== state.currentDevices[i].deviceId);
  
  if(needRebuild){
    tb.innerHTML = '';
    state.currentDevices.forEach(d => {
      const tr = document.createElement('tr');
      tr.dataset.id = d.deviceId;
      tr.innerHTML = `<td class="name"></td><td class="id"></td><td class="val"></td><td class="st"></td><td class="tp"></td><td class="hm"></td><td class="tm"></td>`;
      tr.onclick = () => openDetail(d.deviceId);
      tb.appendChild(tr);
    });
  }
  
  state.currentDevices.forEach((d,i) => {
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

function renderOfflineTable(){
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

// ---------- 主趋势图（多路叠加） ----------
function drawMainTrend(){
  if(!state.mainChartCanvas) state.mainChartCanvas = $('mainChart');
  const cv = state.mainChartCanvas;
  const ctx = cv.getContext('2d');
  // 使用 canvas 实际内容区，不能把父容器的 padding 计入绘图尺寸，否则坐标轴会偏移
  const pw = Math.floor(cv.clientWidth), ph = Math.floor(cv.clientHeight);
  if(pw < 10 || ph < 10) return;
  const DPR = window.devicePixelRatio || 1;
  const bw = Math.round(pw * DPR), bh = Math.round(ph * DPR);
  if(cv.width !== bw || cv.height !== bh){ cv.width = bw; cv.height = bh; }
  ctx.setTransform(DPR,0,0,DPR,0,0);
  ctx.clearRect(0,0,pw,ph);

  // ---- 数据聚合：8 个时间槽，每槽 15 秒（覆盖最近 120 秒）----
  const SLOTS = 8, SLOT_MS = 15000;
  const now = Date.now();
  const t0 = now - SLOTS * SLOT_MS;
  const a = new Array(SLOTS).fill(0);  // 采样记录数：所有在线点位的有效样本，不去重
  const b = new Array(SLOTS).fill(0);  // 告警记录数：上述样本中 grade>=1 的记录，不去重
  Object.values(state.trendData).forEach(arr => {
    if(!arr) return;
    arr.forEach(p => {
      if(p.t < t0 || p.t > now) return;
      const idx = Math.min(SLOTS-1, Math.floor((p.t - t0) / SLOT_MS));
      a[idx]++;
      if((p.grade||0) >= 1) b[idx]++;
    });
  });
  const cats = [];
  for(let i=0; i<SLOTS; i++){
    const d = new Date(t0 + (i+1)*SLOT_MS);
    cats.push(pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()));
  }

  // ---- 传感器信息条：当前最高电压点位 ----
  let topDev = null, topV = -1;
  (state.currentDevices||[]).forEach(d => {
    if(!d.online) return;
    const v = Math.abs((d.value||0)*1000);
    if(v > topV){ topV = v; topDev = d; }
  });
  if(topDev){
    $('msPoint').textContent = topDev.label || topDev.deviceId;
    const sv = $('msValue');
    sv.textContent = ((topDev.value||0) >= 0 ? '+' : '') + ((topDev.value||0)*1000).toFixed(1) + ' V';
    sv.style.color = LVC[topDev.grade||0] || '#38bdf8';
    $('msTemp').textContent = topDev.temperature != null ? topDev.temperature.toFixed(1) + ' ℃' : '--';
    $('msHum').textContent = topDev.humidity != null ? topDev.humidity.toFixed(1) + ' %' : '--';
  }

  // ---- 布局 ----
  const m = { l: Math.max(36, Math.round(pw*0.05)), r: Math.max(12, Math.round(pw*0.018)), t: 12, b: 30 };
  const fs = Math.max(9, Math.min(11, Math.round(pw/80)));
  const cw = pw - m.l - m.r, ch = ph - m.t - m.b;
  const dataMax = Math.max(1, ...a, ...b);
  const maxY = Math.max(5, Math.ceil(dataMax / 5) * 5);

  // 网格 + Y 刻度（6 条横线）
  ctx.font = fs + 'px sans-serif';
  for(let i=0; i<=5; i++){
    const y = m.t + ch - ch*i/5;
    ctx.strokeStyle = 'rgba(125,211,252,.14)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(m.l,y); ctx.lineTo(m.l+cw,y); ctx.stroke();
    ctx.fillStyle = '#6f9bb3'; ctx.textAlign = 'right';
    ctx.fillText(Math.round(maxY*i/5), m.l-6, y+3);
  }
  // 基线
  ctx.strokeStyle = 'rgba(125,211,252,.4)';
  ctx.beginPath(); ctx.moveTo(m.l,m.t+ch); ctx.lineTo(m.l+cw,m.t+ch); ctx.stroke();

  // 成对柱子
  const slot = cw / SLOTS;
  const groupW = Math.min(30, slot * .58);
  const barW = Math.max(3, groupW/2 - 2);
  const gCyan = ctx.createLinearGradient(0,m.t,0,m.t+ch);
  gCyan.addColorStop(0,'#67e8f9'); gCyan.addColorStop(1,'#0284c7');
  const gOrange = ctx.createLinearGradient(0,m.t,0,m.t+ch);
  gOrange.addColorStop(0,'#fdba74'); gOrange.addColorStop(1,'#ea580c');

  for(let i=0; i<SLOTS; i++){
    const x = m.l + slot*(i+.5);
    const h1 = Math.min(a[i],maxY)/maxY*ch, h2 = Math.min(b[i],maxY)/maxY*ch;
    const y1 = m.t+ch-h1, y2 = m.t+ch-h2;
    if(a[i] > 0){ ctx.fillStyle = gCyan; ctx.fillRect(x-groupW/2, y1, barW, Math.max(h1,2)); }
    if(b[i] > 0){ ctx.fillStyle = gOrange; ctx.fillRect(x+2, y2, barW, Math.max(h2,2)); }
    if(a[i] > 0){
      ctx.fillStyle = '#d9f3ff'; ctx.textAlign = 'center';
      ctx.fillText(a[i], x-groupW/2+barW/2, y1-4);
    }
    if(b[i] > 0){
      ctx.fillStyle = '#fdba74'; ctx.textAlign = 'center';
      ctx.fillText(b[i], x+2+barW/2, y2-4);
    }
    ctx.fillStyle = '#7fa9c0'; ctx.textAlign = 'center';
    ctx.fillText(cats[i], x, ph-8);
  }
}

// ---------- 详情弹窗 ----------

// 与 esd-desktop 一致：指针角度按 ±3000V 映射，颜色随报警等级变化
function setGaugeNeedle(id, volts, level){
  const needle = $(id);
  if(!needle) return;
  const ang = Math.max(-90, Math.min(90, volts / 3000 * 90));
  const color = LVC[level || 0];
  needle.setAttribute('transform', `rotate(${ang},165,185)`);
  needle.querySelector('line').setAttribute('stroke', color);
  needle.querySelector('circle').setAttribute('fill', color);
}

$('dClose').onclick = () => closeDetail();
document.querySelectorAll('.modal-tab').forEach(tab => tab.onclick = () => switchTab(tab.dataset.tab));

// 每次打开/切换点位前，把详情弹窗所有展示位清空到中立状态，避免残留上一个点位的信息
function resetDetailView(){
  $('dValue').textContent = '--';
  $('dValue').style.color = '#00d9ff';
  $('dLevel').textContent = '等待数据...';
  $('dLevel').style.color = '#00d9ff';
  setGaugeNeedle('needle', 0, 0);
  $('dTemp').textContent = '--';
  $('dHum').textContent = '--';
  $('dRaw').textContent = '--';
  $('dTime').textContent = '--';
  $('sCount').textContent = '--';
  $('sMax').textContent = '--';
  $('sMin').textContent = '--';
  $('sAvg').textContent = '--';
  $('sMaxGrade').textContent = '正常';
  // 历史 Tab 上方（hValue/hNeedle/hTemp/hHum/hTotal 是独立 DOM，之前漏清）
  const hVal = $('hValue'); if(hVal){ hVal.textContent = '--'; hVal.style.color = '#00d9ff'; }
  const hLv = $('hLevel'); if(hLv){ hLv.textContent = '选择时间后加载'; hLv.style.color = '#00d9ff'; }
  setGaugeNeedle('hNeedle', 0, 0);
  const hT = $('hTemp'); if(hT){ hT.textContent = '--'; }
  const hH = $('hHum'); if(hH){ hH.textContent = '--'; }
  const hTot = $('hTotal'); if(hTot){ hTot.textContent = '--'; }
  // 图表不清：各自的 draw 函数会根据当前点位数据重绘，用 clear 会导致 echarts 丢失坐标配置
}

function openDetail(deviceId){
  state.activeDeviceId = deviceId;
  const dev = state.currentDevices.find(x => x.deviceId === deviceId);
  if(!dev) return;

  // 先全部清空，再加载当前点位信息，杜绝上一个点位残留
  resetDetailView();

  $('dDeviceName').textContent = dev.label || deviceId;
  $('dDeviceSub').textContent = `${dev.deviceId} · ${dev.host||'无链路'} · 从站${dev.slave||'?'}`;
  
  // 初始化历史回放日期
  const now = new Date();
  const then = new Date(now.getTime() - 3600*1000);
  $('hEndDate').value = now.toISOString().slice(0,10);
  $('hStartTime').value = `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  $('hStartDate').value = then.toISOString().slice(0,10);
  $('hEndTime').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  // 每次重新打开弹窗：清空历史回放结果，默认回到实时监测 Tab
  resetHistoryView();
  $('detailModal').classList.add('show');
  switchTab('realtime');
  updateRealtimeDetail(dev);
  redrawActiveDetailChart();
  
  // 加载统计（异步：若用户已切换到其它点位，丢弃本次结果，避免覆盖成别的点位数据）
  api.queryStats({deviceId, rangeDays: 1}).then(s => {
    if(state.activeDeviceId !== deviceId) return;
    $('sCount').textContent = s.count || '--';
    // queryStats 已将数据库的 kV 换算为 V，这里直接显示，禁止再次乘 1000
    $('sMax').textContent = s.max != null ? Math.round(s.max) + ' V' : '--';
    $('sMin').textContent = s.min != null ? Math.round(s.min) + ' V' : '--';
    $('sAvg').textContent = s.avg != null ? Math.round(s.avg) + ' V' : '--';
    $('sMaxGrade').textContent = s.maxGrade ? LVN[s.maxGrade] : '正常';
  }).catch(() => {});
}

function closeDetail(){
  state.activeDeviceId = null;
  $('detailModal').classList.remove('show');
  if(state.historyPlayTimer){ clearInterval(state.historyPlayTimer); state.historyPlayTimer = null; }
}

// 清空历史回放的查询结果与播放状态（每次重新打开弹窗时调用）
function resetHistoryView(){
  if(state.historyPlayTimer){ clearInterval(state.historyPlayTimer); state.historyPlayTimer = null; }
  state.historyData = [];
  state.historySorted = [];
  state.historyPage = 1;
  state.historyPlayIdx = -1;
  $('hRangeInfo').classList.remove('range-warn');
  $('hRangeInfo').textContent = '支持查询近三年数据；单次最多返回 5000 条，超出时仅显示最新部分，请缩小时间范围分段查询';
  $('hPlayBtn').textContent = '▶ 自动播放';
  const tb = $('histTableBody');
  if(tb) tb.innerHTML = '';
  updateHistPager();
  // 历史 Tab 上方数值也一并复位到中立状态（避免空结果时残留上次查询）
  const hVal = $('hValue'); if(hVal){ hVal.textContent = '--'; hVal.style.color = '#00d9ff'; }
  const hLv = $('hLevel'); if(hLv){ hLv.textContent = '选择时间后加载'; hLv.style.color = '#00d9ff'; }
  setGaugeNeedle('hNeedle', 0, 0);
  const hT = $('hTemp'); if(hT){ hT.textContent = '--'; }
  const hH = $('hHum'); if(hH){ hH.textContent = '--'; }
  const hTot = $('hTotal'); if(hTot){ hTot.textContent = '--'; }
  // 图表不清：drawHistChart 会用空 state.historyData 重新 setOption，标题自动显示"暂无历史数据"
}

function switchTab(tab){
  document.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab===tab));
  $('tab-realtime').style.display = tab==='realtime' ? '' : 'none';
  $('tab-history').style.display = tab==='history' ? '' : 'none';
  if(tab==='history') renderHistTable();
  redrawActiveDetailChart();
}

function redrawActiveDetailChart(){
  requestAnimationFrame(() => {
    if(!state.activeDeviceId) return;
    if($('tab-realtime').style.display !== 'none') drawRealtimeChart(state.activeDeviceId);
    if($('tab-history').style.display !== 'none') drawHistChart();
  });
}
window.addEventListener('resize', redrawActiveDetailChart);

function updateRealtimeDetail(dev){
  if(!dev) return;
  const v = dev.value != null ? Math.round(dev.value*1000) : null;
  if(v == null){
    // 离线：全部复位为中立状态，不能残留上一个点位/上一帧的数据
    $('dValue').textContent = '--'; $('dValue').style.color = '#94a3b8';
    $('dLevel').textContent = '离线'; $('dLevel').style.color = '#94a3b8';
    setGaugeNeedle('needle', 0, 0);
    $('dTemp').textContent = '--'; $('dHum').textContent = '--'; $('dRaw').textContent = '--'; $('dTime').textContent = '--';
    drawRealtimeChart(dev.deviceId);
    return;
  }
  $('dValue').textContent = (v>0?'+':'') + v;
  const lv = dev.grade || 0;
  $('dValue').style.color = LVC[lv];
  $('dLevel').textContent = LVN[lv] + (lv?'报警':'');
  $('dLevel').style.color = LVC[lv];
  setGaugeNeedle('needle', v, lv);
  
  $('dTemp').textContent = dev.temperature != null ? dev.temperature : '--';
  $('dHum').textContent = dev.humidity != null ? dev.humidity : '--';
  $('dRaw').textContent = dev.raw != null ? dev.raw : '--';
  const dt = new Date(dev.ts || Date.now());
  $('dTime').textContent = `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  
  // 实时趋势
  drawRealtimeChart(dev.deviceId);
}

// 实时趋势：复用 esd-desktop 的 ECharts 样式与更新方式，保留本系统 120 秒窗口
function initRealtimeChart(){
  if(state.rtChart) return;
  const el = $('rtChart');
  if(!window.echarts){ el.textContent = '图表组件加载失败'; return; }
  state.rtChart = echarts.init(el, null, {renderer:'canvas'});
  state.rtChart.setOption({
    backgroundColor:'transparent', animation:false,
    title:{show:false,text:'等待实时数据...',left:'center',top:'middle',textStyle:{color:'#4a6b85',fontSize:14,fontWeight:400}},
    grid:{left:52,right:18,top:30,bottom:28},
    tooltip:{trigger:'axis',confine:true,
      axisPointer:{type:'line',lineStyle:{color:'rgba(0,217,255,.35)',type:'dashed'}},
      backgroundColor:'rgba(6,20,42,.94)',borderColor:'#1d5b9e',borderWidth:1,
      textStyle:{color:'#d8ecff',fontSize:11},
      formatter:p=>{const it=p[0];if(!it)return '';return it.name+'<br/>静电压 '+Number(it.value).toLocaleString('en-US')+' V';}},
    xAxis:{type:'category',data:[],axisLine:{lineStyle:{color:'#1d5b9e'}},
      axisLabel:{color:'#7fa8d4',fontSize:10,hideOverlap:true},splitLine:{show:false}},
    yAxis:{type:'value',scale:true,name:'V',nameTextStyle:{color:'#7fa8d4',fontSize:10},nameGap:12,
      axisLine:{show:true,lineStyle:{color:'#1d5b9e'}},
      splitLine:{lineStyle:{color:'rgba(30,134,201,.18)'}},
      axisLabel:{color:'#7fa8d4',fontSize:10,formatter:v=>Number(v).toLocaleString('en-US')}},
    series:[{type:'line',data:[],showSymbol:false,smooth:true,smoothMonotone:'x',
      lineStyle:{color:'#00d9ff',width:2},areaStyle:{color:'rgba(0,217,255,.12)'}}]
  });
}
function drawRealtimeChart(deviceId){
  const el = $('rtChart');
  const pw = Math.floor(el.clientWidth), ph = Math.floor(el.clientHeight);
  if(pw < 100 || ph < 60) return;
  initRealtimeChart();
  if(!state.rtChart) return;
  if(pw !== state.rtChartW || ph !== state.rtChartH){
    state.rtChartW = pw; state.rtChartH = ph;
    state.rtChart.resize();
  }
  const arr = state.trendData[deviceId] || [];
  // 与参考项目一致：类目轴始终铺满；达到 120 条后 onData 已 shift，曲线整体向左滚动
  const labels = arr.map(p => new Date(p.t || Date.now()).toLocaleTimeString('zh-CN',{hour12:false}));
  const values = arr.map(p => p.v);
  state.rtChart.setOption({
    title:{show:!arr.length},
    xAxis:{data:labels},
    series:[{data:values}]
  });
}

// ---------- 历史回放 ----------
$('hLoadBtn').onclick = loadHistory;
$('hQuickBtn').onclick = () => {
  const now = new Date();
  const then = new Date(now.getTime() - 3600*1000);
  $('hStartDate').value = then.toISOString().slice(0,10);
  $('hStartTime').value = `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  $('hEndDate').value = now.toISOString().slice(0,10);
  $('hEndTime').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  loadHistory();
};
$('hPlayBtn').onclick = toggleHistoryPlay;

// 历史明细表分页
document.querySelectorAll('#histPager .pager-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const pages = histTotalPages();
    if(!state.historySorted.length) return;
    const act = btn.dataset.page;
    if(act === 'first') state.historyPage = 1;
    else if(act === 'prev') state.historyPage = Math.max(1, state.historyPage - 1);
    else if(act === 'next') state.historyPage = Math.min(pages, state.historyPage + 1);
    else if(act === 'last') state.historyPage = pages;
    renderHistTable();
  });
});
$('histPageSize').addEventListener('change', e => {
  state.historyPageSize = parseInt(e.target.value, 10) || 20;
  state.historyPage = 1;   // 切换每页条数后回到首页，避免越界空白页
  renderHistTable();
});

function loadHistory(){
  if(!state.activeDeviceId){ alert('请先选择点位'); return; }
  const sd = $('hStartDate').value + 'T' + $('hStartTime').value;
  const ed = $('hEndDate').value + 'T' + $('hEndTime').value;
  const startTs = new Date(sd).getTime();
  const endTs = new Date(ed).getTime();
  if(isNaN(startTs)||isNaN(endTs)||startTs>=endTs){ alert('时间范围无效'); return; }
  const did = state.activeDeviceId;  // 记录发起查询时的点位，异步返回时校验，防止切换点位后被旧结果覆盖

  $('hRangeInfo').classList.remove('range-warn');
  $('hRangeInfo').textContent = '加载中...';
  const rangeStr = `${new Date(startTs).toLocaleString('zh-CN',{hour12:false})} → ${new Date(endTs).toLocaleString('zh-CN',{hour12:false})}`;
  const spanH = (endTs - startTs) / 3600000;
  const spanText = spanH < 24 ? `${spanH.toFixed(1)} 小时` : `${(spanH/24).toFixed(1)} 天`;

  // 并行取「记录」与「区间总数」，判断是否被单次 5000 条上限截断
  Promise.all([
    api.queryHistory({deviceId: state.activeDeviceId, startTs, endTs, limit: 5000}),
    api.queryHistoryCount({deviceId: state.activeDeviceId, startTs, endTs})
  ]).then(([rows, total]) => {
    if(state.activeDeviceId !== did) return;  // 已切换点位，丢弃本次结果
    state.historyData = rows || [];
    const totalCount = (typeof total === 'number' && !isNaN(total)) ? total : state.historyData.length;
    const truncated = totalCount > state.historyData.length;
    state.historySorted = state.historyData.map((r,idx) => ({r,idx})).sort((a,b) => b.r.timestamp - a.r.timestamp);
    state.historyPage = 1;
    if(truncated){
      $('hRangeInfo').classList.add('range-warn');
      $('hRangeInfo').innerHTML = `⚠ 该区间共 <b>${totalCount.toLocaleString()}</b> 条，单次查询上限 5000 条，已显示最新 <b>${state.historyData.length}</b> 条，请缩小时间范围查看完整明细（跨度 ${spanText}）`;
    } else {
      $('hRangeInfo').textContent = `查询到 ${totalCount.toLocaleString()} 条记录（跨度 ${spanText}），明细最新在前（${rangeStr}）`;
    }
    
    if(!state.historyData.length){
      // 空数据：历史 Tab 上方全部复位，不能残留上一次查询的数值
      $('hValue').textContent = '--'; $('hValue').style.color = '#00d9ff';
      $('hLevel').textContent = '该时间段无数据'; $('hLevel').style.color = '#94a3b8';
      setGaugeNeedle('hNeedle', 0, 0);
      $('hTemp').textContent = '--'; $('hHum').textContent = '--'; $('hTotal').textContent = '0';
      $('hPlayBtn').textContent = '▶ 自动播放';
      drawHistChart();
      renderHistTable();
      return;
    }
    
    drawHistChart();
    renderHistTable();
    // 默认展示最新一帧：在倒序明细表里最新就是第 1 页，表格不再被翻到末页
    showHistoryFrame(state.historyData.length - 1);
  }).catch(err => {
    $('hRangeInfo').textContent = '查询失败: ' + (err.message || err);
  });
}

// 历史回放与实时监测共用 ECharts 视觉风格，保留当前帧联动标记
function initHistoryChart(){
  if(state.histChart) return;
  const el = $('histChart');
  if(!window.echarts){ el.textContent = '图表组件加载失败'; return; }
  state.histChart = echarts.init(el, null, {renderer:'canvas'});
  state.histChart.setOption({
    backgroundColor:'transparent', animation:false,
    title:{show:true,text:'暂无历史数据，请选择时间查询',left:'center',top:'middle',textStyle:{color:'#4a6b85',fontSize:13,fontWeight:400}},
    grid:{left:52,right:18,top:30,bottom:28},
    tooltip:{trigger:'axis',confine:true,
      axisPointer:{type:'line',lineStyle:{color:'rgba(0,217,255,.35)',type:'dashed'}},
      backgroundColor:'rgba(6,20,42,.94)',borderColor:'#1d5b9e',borderWidth:1,
      textStyle:{color:'#d8ecff',fontSize:11},
      formatter:p=>{const it=p[0];if(!it)return '';return it.name+'<br/>静电压 '+Number(it.value).toLocaleString('en-US')+' V';}},
    xAxis:{type:'category',data:[],axisLine:{lineStyle:{color:'#1d5b9e'}},
      axisLabel:{color:'#7fa8d4',fontSize:10,hideOverlap:true},splitLine:{show:false}},
    yAxis:{type:'value',scale:true,name:'V',nameTextStyle:{color:'#7fa8d4',fontSize:10},nameGap:12,
      axisLine:{show:true,lineStyle:{color:'#1d5b9e'}},
      splitLine:{lineStyle:{color:'rgba(30,134,201,.18)'}},
      axisLabel:{color:'#7fa8d4',fontSize:10,formatter:v=>Number(v).toLocaleString('en-US')}},
    series:[{type:'line',data:[],showSymbol:false,smooth:true,smoothMonotone:'x',
      lineStyle:{color:'#00d9ff',width:2},areaStyle:{color:'rgba(0,217,255,.12)'}}]
  });
}
function drawHistChart(){
  const el = $('histChart');
  const pw = Math.floor(el.clientWidth), ph = Math.floor(el.clientHeight);
  if(pw < 100 || ph < 60) return;
  initHistoryChart();
  if(!state.histChart) return;
  if(pw !== state.histChartW || ph !== state.histChartH){
    state.histChartW = pw; state.histChartH = ph;
    state.histChart.resize();
  }

  // 用 state.historySorted（倒序，最新在前）来画，和明细表时间排序完全对齐
  // 明细表序号1 = state.historySorted[0] = 图左第1点；markLine/markPoint 也跟着倒序定位
  const pts = state.historySorted.map(item => ({ t: item.r.timestamp, v: item.r.value * 1000 }));
  const labels = pts.map(p => new Date(p.t).toLocaleTimeString('zh-CN',{hour12:false}));
  const values = pts.map(p => Math.round(p.v));
  // state.historyPlayIdx 存的是 state.historyData 的原始索引；需换算为 state.historySorted 里的位置
  const playPos = state.historyPlayIdx >= 0
    ? state.historySorted.findIndex(item => item.idx === state.historyPlayIdx)
    : -1;

  state.histChart.setOption({
    title:{show:!pts.length},
    xAxis:{data:labels},
    series:[{
      data:values,
      markPoint:{symbol:'circle',symbolSize:10,label:{show:false},
        itemStyle:{color:'#fbbf24',borderColor:'#fff3c4',borderWidth:2,shadowBlur:10,shadowColor:'#fbbf24'},
        data:playPos >= 0 ? [{coord:[playPos, values[playPos]]}] : []},
      markLine:{symbol:['none','none'],silent:true,label:{show:false},
        lineStyle:{color:'rgba(251,191,36,.5)',type:'dashed',width:1},
        data:playPos >= 0 ? [{xAxis:playPos}] : []}
    }]
  });
}

function histTotalPages(){ return Math.max(1, Math.ceil(state.historySorted.length / state.historyPageSize)); }

// 某原始帧 idx 在倒序列表中的显示序号（从1开始）
function histDisplayNo(idx){
  const pos = state.historySorted.findIndex(item => item.idx === idx);
  return pos < 0 ? idx + 1 : pos + 1;
}
// 某原始帧 idx 所在页码（1-based），播放时自动翻到当前行所在页
function pageOfHistIdx(idx){
  const pos = state.historySorted.findIndex(item => item.idx === idx);
  if(pos < 0) return 1;
  return Math.floor(pos / state.historyPageSize) + 1;
}

function updateHistPager(){
  const total = state.historySorted.length;
  const pages = histTotalPages();
  if(state.historyPage > pages) state.historyPage = pages;
  if(state.historyPage < 1) state.historyPage = 1;
  $('histPageInfo').textContent = total ? `共 ${total} 条 · 第 ${state.historyPage}/${pages} 页` : '共 0 条 · 第 0/0 页';
  document.querySelectorAll('#histPager .pager-btn').forEach(btn => {
    const act = btn.dataset.page;
    let disabled = !total;
    if(act === 'first' || act === 'prev') disabled = disabled || state.historyPage <= 1;
    if(act === 'next' || act === 'last') disabled = disabled || state.historyPage >= pages;
    btn.disabled = disabled;
  });
}

function renderHistTable(){
  const tb = $('histTableBody');
  // state.historyData 保持时间正序供趋势图/播放使用；state.historySorted 按最新时间倒序，仅渲染当前页
  const pages = histTotalPages();
  if(state.historyPage > pages) state.historyPage = pages;
  if(state.historyPage < 1) state.historyPage = 1;
  const start = (state.historyPage - 1) * state.historyPageSize;
  const pageRows = state.historySorted.slice(start, start + state.historyPageSize);
  tb.innerHTML = pageRows.map(({r,idx}, i) => {
    const v = r.value*1000;
    const lv = r.grade || 0;
    const dt = new Date(r.timestamp);
    const fullTime = dt.toLocaleString('zh-CN',{hour12:false});
    const shortTime = `${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
    const selected = state.historyPlayIdx===idx;
    return `<tr data-idx="${idx}" style="cursor:pointer;${selected?'background:rgba(251,191,36,.1)':''}" onclick="showHistoryFrame(${idx})">
      <td>${start + i + 1}${selected?' ★':''}</td>
      <td title="${fullTime}">${shortTime}</td>
      <td class="${LVCLS[lv]}">${(v>0?'+':'')+Math.round(v)}</td>
      <td>${LVN[lv]}</td>
      <td>${r.temperature||'--'}</td>
      <td>${r.humidity||'--'}</td>
    </tr>`;
  }).join('');
  updateHistPager();
}

// 播放时只更新前后两个选中行，避免每200ms整表重建及滚动位置复位
function updateHistTableSelection(prevIdx){
  const tb = $('histTableBody');
  [prevIdx, state.historyPlayIdx].forEach(idx => {
    if(idx == null || idx < 0) return;
    const tr = tb.querySelector(`tr[data-idx="${idx}"]`);
    if(!tr) return;
    const selected = idx === state.historyPlayIdx;
    tr.cells[0].textContent = histDisplayNo(idx) + (selected ? ' ★' : '');
    tr.style.background = selected ? 'rgba(251,191,36,.1)' : '';
  });
}

function showHistoryFrame(idx){
  if(idx < 0 || idx >= state.historyData.length) return;
  const prevIdx = state.historyPlayIdx;
  state.historyPlayIdx = idx;
  const r = state.historyData[idx];
  const v = r.value*1000;
  const lv = r.grade || 0;
  
  $('hValue').textContent = (v>0?'+':'') + Math.round(v);
  $('hValue').style.color = LVC[lv];
  $('hLevel').textContent = `${LVN[lv]} · ${new Date(r.timestamp).toLocaleString('zh-CN',{hour12:false})}`;
  $('hLevel').style.color = LVC[lv];
  
  setGaugeNeedle('hNeedle', v, lv);
  
  $('hTemp').textContent = r.temperature || '--';
  $('hHum').textContent = r.humidity || '--';
  $('hTotal').textContent = state.historyData.length;
  
  drawHistChart();
  // 当前帧不在当前页时自动翻页并高亮；在当前页时只更新选中行，避免整表重绘
  const targetPage = pageOfHistIdx(state.historyPlayIdx);
  if(targetPage !== state.historyPage){
    state.historyPage = targetPage;
    renderHistTable();
  } else {
    updateHistTableSelection(prevIdx);
  }
}

function toggleHistoryPlay(){
  if(state.historyPlayTimer){
    clearInterval(state.historyPlayTimer); state.historyPlayTimer = null;
    $('hPlayBtn').textContent = '▶ 自动播放';
  } else {
    if(!state.historyData.length){ alert('请先查询历史数据'); return; }
    if(state.historyPlayIdx < 0) state.historyPlayIdx = 0;
    $('hPlayBtn').textContent = '⏸ 暂停';
    state.historyPlayTimer = setInterval(() => {
      state.historyPlayIdx = (state.historyPlayIdx + 1) % state.historyData.length;
      showHistoryFrame(state.historyPlayIdx);
    }, 200);  // 每200ms播放1帧
  }
}

// 暴露到全局（表格 onclick 调用）
window.openDetail = openDetail;
window.showHistoryFrame = showHistoryFrame;

// ---------- 存储概览弹窗 ----------
function openStorage(){
  $('storageModal').classList.add('show');
  refreshStorage();
}
function closeStorage(){ $('storageModal').classList.remove('show'); }

function refreshStorage(){
  ['sTotalRows','sSizeMB','sDays','sDevices','sLatest','sEarliest','sBuffered','sInterval','sDailyRows','sEstYearRows','sEst3Year','sPath'].forEach(id => { const el = $(id); if(el) el.textContent = '...'; });
  $('sFileList').innerHTML = '<div style="color:#5f7691;font-size:12px;padding:10px 4px">读取中...</div>';
  api.getStorageInfo().then(info => {
    const activePath = info.dbPath || '';
    const configuredPath = info.configuredDbPath || activePath;
    const normalizePath = p => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
    const pathPending = activePath && configuredPath && normalizePath(activePath) !== normalizePath(configuredPath);
    $('sPathNotice').textContent = pathPending
      ? '新目录（重启软件后生效）：' + configuredPath
      : '可自行更改存储目录，重启软件后生效；已有数据不会自动迁移。';
    $('sPathNotice').style.color = pathPending ? '#fbbf24' : '#5f7691';
    if(!info.available){
      $('sTotalRows').textContent = '0';
      $('sSizeMB').textContent = '0';
      $('sDays').textContent = info.days || 0;
      $('sDevices').textContent = info.deviceCount || 0;
      $('sLatest').textContent = info.latestTime || '--';
      $('sEarliest').textContent = '--';
      $('sBuffered').textContent = '--';
      $('sInterval').textContent = '--';
      $('sDailyRows').textContent = '--';
      $('sEstYearRows').textContent = '--';
      $('sEst3Year').textContent = '--';
      $('sPath').textContent = info.dbPath || '(数据库未初始化)';
      $('sFileList').innerHTML = '<div style="color:#5f7691;font-size:12px;padding:10px 4px">暂无数据文件，开始采集后自动生成</div>';
      return;
    }
    $('sTotalRows').textContent = (info.totalRows || 0).toLocaleString('en-US');
    $('sSizeMB').textContent = (info.totalSizeMB || 0).toLocaleString('en-US');
    $('sDays').textContent = info.days || 0;
    $('sDevices').textContent = info.deviceCount || 0;
    $('sLatest').textContent = info.latestTime || '--';
    $('sEarliest').textContent = info.earliestTime || '--';
    $('sBuffered').textContent = (info.buffered || 0) + ' 条';
    $('sInterval').textContent = ((info.writeIntervalMs || 0) / 1000) + ' 秒';
    $('sDailyRows').textContent = info.dailyRows ? info.dailyRows.toLocaleString('en-US') + ' 条/天' : '--';
    $('sEstYearRows').textContent = info.estimatedYearRows ? info.estimatedYearRows.toLocaleString('en-US') + ' 条' : '--';
    $('sEst3Year').textContent = info.estimated3YearMB != null
      ? (info.estimated3YearMB >= 1024 ? (info.estimated3YearMB/1024).toFixed(2) + ' GB' : info.estimated3YearMB + ' MB')
      : '--';
    $('sPath').textContent = info.dbPath || '--';

    // 年度文件明细
    const tables = info.tables || [];
    if(!tables.length){
      $('sFileList').innerHTML = '<div style="color:#5f7691;font-size:12px;padding:10px 4px">暂无数据文件，开始采集后自动生成</div>';
    } else {
      const maxRows = Math.max(1, ...tables.map(t => t.rows));
      $('sFileList').innerHTML = tables.map(t => {
        const pct = Math.round(t.rows / maxRows * 100);
        return `<div style="display:grid;grid-template-columns:70px 1fr 110px 100px 130px;gap:8px;align-items:center;font-size:12px;padding:7px 4px;border-bottom:1px solid rgba(56,189,248,.06)">
          <span style="color:#a5edff;font-weight:600">${t.year}</span>
          <span style="color:#7fa8d4;font-family:Consolas,monospace">${t.table}</span>
          <span style="color:#d9f3ff;text-align:right;font-variant-numeric:tabular-nums">${t.rows.toLocaleString('en-US')}</span>
          <span style="color:#4ade80;text-align:right;font-variant-numeric:tabular-nums">${t.sizeMB} MB</span>
          <span style="display:flex;align-items:center;gap:6px"><span style="flex:1;height:5px;background:rgba(255,255,255,.07);border-radius:3px;overflow:hidden"><span style="display:block;height:100%;width:${pct}%;background:linear-gradient(90deg,#22d3ee,#4ade80)"></span></span><span style="color:#5f7691;font-size:10px;width:32px;text-align:right">${pct}%</span></span>
        </div>`;
      }).join('');
    }
  }).catch(() => {
    $('sTotalRows').textContent = '--';
    $('sPath').textContent = '(读取失败)';
    $('sFileList').innerHTML = '<div style="color:#ff6273;font-size:12px;padding:10px 4px">读取存储信息失败</div>';
  });
}

$('storageOpenFolder').onclick = () => api.openDbFolder();
$('storageChooseFolder').onclick = async () => {
  if(!confirm('更改后，新数据将在软件重启后写入新目录。\n已有历史数据仍保留在原目录，不会自动迁移。\n\n是否继续选择目录？')) return;
  const btn = $('storageChooseFolder');
  btn.disabled = true;
  try{
    const r = await api.chooseDbFolder();
    if(r && r.ok){
      $('sPathNotice').textContent = '新目录（重启软件后生效）：' + r.path;
      $('sPathNotice').style.color = '#fbbf24';
      alert('存储目录已保存：\n' + r.path + '\n\n请通过托盘右键“退出程序”，再重新启动软件。\n旧目录中的历史数据不会被删除或自动迁移。');
    }else if(r && !r.canceled){
      alert('更改存储目录失败：' + (r.msg || '未知错误'));
    }
  }catch(e){ alert('更改存储目录失败：' + e.message); }
  btn.disabled = false;
};

// 一键清空（真实接入前清理演示数据）
$('storageClear').onclick = async () => {
  if(!confirm('⚠️ 确定要清空全部历史数据吗？\n\n将删除所有年度数据文件（esd_*.json），不可恢复！\n当前采集配置（链路/点位/阈值）不受影响。')) return;
  if(!confirm('再次确认：清空后大屏与历史回放将从零开始记录。\n确定继续？')) return;
  const btn = $('storageClear');
  btn.disabled = true; btn.textContent = '清空中...';
  try{
    const r = await api.clearDb();
    if(r && r.ok){
      alert(`✅ 已清空全部数据（删除 ${r.deleted} 个数据文件）\n历史趋势与回放已重置，新数据将继续写入。`);
      state.historyData = []; state.historySorted = []; state.historyPage = 1; state.historyPlayIdx = -1;
      renderHistTable();
      Object.keys(state.trendData).forEach(k => delete state.trendData[k]);
    } else {
      alert('清空失败：' + ((r && r.msg) || '未知错误'));
    }
  }catch(e){ alert('清空失败：' + e.message); }
  btn.disabled = false; btn.textContent = '🗑 清空全部数据';
  refreshStorage();
};

$('storageBtn').onclick = openStorage;
$('storageClose').onclick = closeStorage;
$('storageRefresh').onclick = refreshStorage;
$('storageModal').onclick = e => { if(e.target.id === 'storageModal') closeStorage(); };

// ---------- 初始化 ----------
// KPI 卡片自适应缩放：圆环54 + 数字22 + 标签14 + 间距 ≈ 94px，按实际行高等比缩放
function fitStatCards(){
  document.querySelectorAll('.kpi-grid').forEach(grid => {
    const rowH = grid.clientHeight / 2 - 2;
    const scale = Math.max(0.32, Math.min(1, (rowH - 3) / 94));
    grid.style.setProperty('--cs', scale.toFixed(3));
  });
}
window.addEventListener('resize', () => { fitStatCards(); drawMainTrend(); drawFactoryBar(); if(state.activeDeviceId) drawRealtimeChart(state.activeDeviceId); });
fitStatCards();
setTimeout(fitStatCards, 300);
// 预加载配置（链路弹窗 renderLinkModal 依赖 window.currentConfig）
api.getConfig().then(c => { window.currentConfig = c; state.cfgCurrent = c; }).catch(() => {});

// ========== 各厂区静电值对比柱状图 ==========
// 按 label 前缀分组：BY- / CELL- / ARRAY- / CF- / PV- / DET- / TEST- / RSC- / 默认Lx
function drawFactoryBar(){
  const canvas = $('factoryBar'); if(!canvas) return;
  const emptyHint = $('factoryBarEmpty'); if(emptyHint) emptyHint.style.display = 'none';
  const parent = canvas.parentElement;
  const rect = parent.getBoundingClientRect();
  if(rect.width < 10 || rect.height < 10) return;
  const W = Math.max(200, rect.width), H = Math.max(150, rect.height);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,W,H);

  if(!state.currentDevices || state.currentDevices.length === 0){
    ctx.fillStyle='#5f7691'; ctx.font='11px sans-serif'; ctx.textAlign='center';
    ctx.fillText('等待采集启动...', W/2, H/2); return;
  }

  // 分组
  const groups = new Map();
  const prefixes = ['BY-','CELL-','ARRAY-','CF-','PV-','DET-','TEST-','RSC-'];
  state.currentDevices.forEach(d => {
    const lbl = d.label || d.deviceId || '?';
    let key = '其他';
    for(const p of prefixes){ if(lbl.startsWith(p)){ key = p.replace('-',''); break; } }
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  });
  const names = [...groups.keys()];

  // 每厂区聚合：a=当前最高电压(所有点位当前电压绝对值的最大值) b=近2分钟峰值(所有点位近2分钟电压绝对值的最大值)
  // 多点位厂区用“台数 + 当前报警点位数”表达规模与严重程度，避免单根柱子被误解为厂区整体电压
  const a = [], b = [], counts = [], alarmCounts = [];
  names.forEach(name => {
    const arr = groups.get(name) || [];
    let cur = 0, peak = 0, alarm = 0;
    arr.forEach(d => {
      cur = Math.max(cur, Math.abs((d.value||0)*1000));
      if(d.online && (d.grade||0) >= 1) alarm++;
      const td = state.trendData[d.deviceId];
      if(td) td.forEach(p => { peak = Math.max(peak, Math.abs(p.v||0)); });
    });
    a.push(Math.round(cur)); b.push(Math.round(Math.max(peak, cur)));
    counts.push(arr.length);
    alarmCounts.push(alarm);
  });

  const m = { l: 40, r: 12, t: 14, b: 42 };
  const fs = Math.max(9, Math.min(11, Math.round(W/60)));
  const cw = W - m.l - m.r, ch = H - m.t - m.b;
  const dataMax = Math.max(100, ...a, ...b);
  const maxY = Math.ceil(dataMax / 500) * 500 || 500;

  // 网格 + Y 刻度（6 条）
  ctx.font = fs + 'px sans-serif';
  for(let i=0; i<=5; i++){
    const y = m.t + ch - ch*i/5;
    ctx.strokeStyle = 'rgba(125,211,252,.14)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(m.l,y); ctx.lineTo(m.l+cw,y); ctx.stroke();
    ctx.fillStyle = '#6f9bb3'; ctx.textAlign = 'right';
    ctx.fillText(Math.round(maxY*i/5).toLocaleString('en-US'), m.l-6, y+3);
  }
  // 基线
  ctx.strokeStyle = 'rgba(125,211,252,.4)';
  ctx.beginPath(); ctx.moveTo(m.l,m.t+ch); ctx.lineTo(m.l+cw,m.t+ch); ctx.stroke();

  // 成对柱子
  const n = names.length;
  const slot = cw / n;
  const groupW = Math.min(34, slot * .58);
  const barW = Math.max(4, groupW/2 - 2);
  const gCyan = ctx.createLinearGradient(0,m.t,0,m.t+ch);
  gCyan.addColorStop(0,'#67e8f9'); gCyan.addColorStop(1,'#0284c7');
  const gOrange = ctx.createLinearGradient(0,m.t,0,m.t+ch);
  gOrange.addColorStop(0,'#fdba74'); gOrange.addColorStop(1,'#ea580c');

  for(let i=0; i<n; i++){
    const x = m.l + slot*(i+.5);
    const h1 = Math.min(a[i],maxY)/maxY*ch, h2 = Math.min(b[i],maxY)/maxY*ch;
    const y1 = m.t+ch-h1, y2 = m.t+ch-h2;
    if(a[i] > 0){ ctx.fillStyle = gCyan; ctx.fillRect(x-groupW/2, y1, barW, Math.max(h1,2)); }
    if(b[i] > 0){ ctx.fillStyle = gOrange; ctx.fillRect(x+2, y2, barW, Math.max(h2,2)); }
    // 柱顶数值
    if(a[i] > 0){ ctx.fillStyle = '#d9f3ff'; ctx.textAlign = 'center'; ctx.font = (fs-1) + 'px sans-serif'; ctx.fillText(a[i].toLocaleString('en-US'), x-groupW/2+barW/2, y1-4); }
    if(b[i] > a[i]){ ctx.fillStyle = '#fdba74'; ctx.textAlign = 'center'; ctx.font = (fs-1) + 'px sans-serif'; ctx.fillText(b[i].toLocaleString('en-US'), x+2+barW/2, y2-4); }
    // 厂区名 + 台数 + 当前报警点位数（多点位厂区的规模与严重程度）
    ctx.fillStyle = '#a5edff'; ctx.textAlign = 'center'; ctx.font = 'bold ' + fs + 'px sans-serif';
    ctx.fillText(names[i], x, H-24);
    ctx.fillStyle = alarmCounts[i] > 0 ? '#fb7185' : '#5f7691'; ctx.font = (fs-2) + 'px sans-serif';
    ctx.fillText(`${counts[i]}台 · ${alarmCounts[i]}报警`, x, H-10);
  }
}

// ========== 配置弹窗 ==========

function cfgFieldLabel(el){ return el.dataset.field || '该字段'; }
function showCfgHint(el, msg, persistent){
  const hint = $('cfgFormHint');
  hint.textContent = msg;
  hint.dataset.field = cfgFieldLabel(el);
  hint.dataset.persistent = persistent ? '1' : '0';
  clearTimeout(state.cfgHintTimer);
  if(!persistent){
    state.cfgHintTimer = setTimeout(() => {
      el.classList.remove('cfg-warn');
      if(hint.dataset.field === cfgFieldLabel(el) && hint.dataset.persistent === '0') hint.textContent = '';
    }, 2600);
  }
}
function clearCfgInvalid(el){
  el.classList.remove('cfg-invalid');
  const hint = $('cfgFormHint');
  if(hint && hint.dataset.field === cfgFieldLabel(el) && hint.dataset.persistent === '1') hint.textContent = '';
}
function cfgValidationMessage(el){
  if(el.disabled) return '';
  const name = cfgFieldLabel(el), value = el.value.trim();
  if(el.dataset.required === 'true' && !value) return name + '不能为空';
  if(!value) return '';
  const maxLen = parseInt(el.getAttribute('maxlength'), 10);
  if(maxLen > 0 && Array.from(value).length > maxLen) return `${name}最长${maxLen}个字符`;
  const digits = parseInt(el.dataset.digits, 10);
  if(digits > 0 && !/^\d+$/.test(value)) return name + '只能输入整数数字';
  if(el.type === 'number' && value){
    const n = Number(value);
    if(!Number.isFinite(n)) return name + '不是有效数字';
    if(el.min !== '' && n < Number(el.min)) return `${name}不能小于${el.min}`;
    if(el.max !== '' && n > Number(el.max)) return `${name}不能大于${el.max}`;
  }
  return '';
}
function validateCfgField(el, notify){
  const msg = cfgValidationMessage(el);
  if(msg){
    el.classList.add('cfg-invalid');
    if(notify) showCfgHint(el, msg, true);
    return false;
  }
  clearCfgInvalid(el);
  return true;
}
function warnCfgInput(el, msg){
  el.classList.add('cfg-warn');
  showCfgHint(el, msg, false);
}
function validateConfigForm(){
  const fields = Array.from(document.querySelectorAll('#configModal input[data-field]:not(:disabled)'));
  for(const el of fields){
    if(!validateCfgField(el, true)){
      el.focus();
      alert('请检查配置：' + cfgValidationMessage(el));
      return false;
    }
  }
  const groups = [{name:'全局默认',t1:$('cfgT1'),t2:$('cfgT2'),t3:$('cfgT3')}];
  document.querySelectorAll('#cfgLinkList .cfg-slave').forEach((row,i) => {
    if(row.querySelector('.indChk') && row.querySelector('.indChk').checked){
      groups.push({name:`第${i+1}行独立`,t1:row.querySelector('[data-lv="t1"]'),t2:row.querySelector('[data-lv="t2"]'),t3:row.querySelector('[data-lv="t3"]')});
    }
  });
  for(const g of groups){
    if(!(Number(g.t1.value) < Number(g.t2.value) && Number(g.t2.value) < Number(g.t3.value))){
      const msg = g.name + '报警阈值必须满足：一级 < 二级 < 三级';
      showCfgHint(g.t1, msg, true);
      g.t1.classList.add('cfg-invalid'); g.t2.classList.add('cfg-invalid'); g.t3.classList.add('cfg-invalid');
      g.t1.focus(); alert(msg); return false;
    }
  }
  return true;
}

// 文本输入在超限前拦截；数字输入在input事件中截回超长位数（type=number不支持maxlength）
document.addEventListener('beforeinput', e => {
  const el = e.target;
  if(!el.matches || !el.matches('#configModal input[maxlength]') || el.type === 'number' || e.isComposing) return;
  if(e.inputType.startsWith('delete') || e.inputType === 'insertCompositionText' || !e.data) return;
  const max = parseInt(el.getAttribute('maxlength'), 10);
  const start = el.selectionStart == null ? el.value.length : el.selectionStart;
  const end = el.selectionEnd == null ? start : el.selectionEnd;
  const nextLen = Array.from(el.value).length - (end - start) + Array.from(e.data).length;
  if(nextLen > max){ e.preventDefault(); warnCfgInput(el, `${cfgFieldLabel(el)}最长${max}个字符，超出内容已禁止输入`); }
});
document.addEventListener('input', e => {
  const el = e.target;
  if(!el.matches || !el.matches('#configModal input[data-field]')) return;
  el.classList.remove('cfg-warn');
  let limitMsg = '';
  const maxLen = parseInt(el.getAttribute('maxlength'), 10);
  if(maxLen > 0 && Array.from(el.value).length > maxLen){
    el.value = Array.from(el.value).slice(0, maxLen).join('');
    limitMsg = `${cfgFieldLabel(el)}最长${maxLen}个字符，超出内容已去除`;
  }
  const digits = parseInt(el.dataset.digits, 10);
  if(digits > 0 && el.value.replace(/\D/g,'').length > digits){
    el.value = el.value.replace(/\D/g,'').slice(0, digits);
    limitMsg = `${cfgFieldLabel(el)}最多${digits}位数字，超出位数已禁止输入`;
  }
  validateCfgField(el, true);
  if(limitMsg) warnCfgInput(el, limitMsg);
});

async function openConfig(){
  state.cfgCurrent = await api.getConfig();
  window.currentConfig = state.cfgCurrent;
  const lv = state.cfgCurrent.globalLevels || {level1:500, level2:1000, level3:2500};
  $('cfgT1').value = lv.level1;
  $('cfgT2').value = lv.level2;
  $('cfgT3').value = lv.level3;
  const bz = state.cfgCurrent.buzzer || {enabled:true,lv1:true,lv2:true,lv3:true};
  state.buzzCfg = Object.assign({enabled:true,lv1:true,lv2:true,lv3:true}, bz);
  $('cfgBuzzEn').checked = state.buzzCfg.enabled;
  $('cfgBuzzL1').checked = state.buzzCfg.lv1;
  $('cfgBuzzL2').checked = state.buzzCfg.lv2;
  $('cfgBuzzL3').checked = state.buzzCfg.lv3;
  updateBuzzerBtn();
  renderConfigLinks(state.cfgCurrent.links || []);
  $('cfgFormHint').textContent = '';
  document.querySelectorAll('#configModal .cfg-invalid,#configModal .cfg-warn').forEach(el => el.classList.remove('cfg-invalid','cfg-warn'));
  $('configModal').classList.add('show');
}
function closeConfig(){ $('configModal').classList.remove('show'); }

$('cfgClose').onclick = closeConfig;
$('configModal').onclick = e => { if(e.target.id === 'configModal') closeConfig(); };

$('cfgAddLink').onclick = () => {
  // 校验：最新链路（列表顶部）的点位信息未填完整时，禁止继续新增
  const firstLink = $('cfgLinkList').querySelector('.cfg-link');
  if(firstLink){
    const rows = firstLink.querySelectorAll('.cfg-slave');
    if(!rows.length){
      alert(`链路 ${firstLink.dataset.id} 还没有从站通道。\n请先点"＋ 添加从站通道"并填写点位信息，再新增链路。`);
      return;
    }
    for(const row of rows){
      const fields = [
        { key:'slave',    name:'从站地址', el: row.querySelector('[data-sk="slave"]') },
        { key:'label',    name:'点位名称', el: row.querySelector('[data-sk="label"]') },
        { key:'deviceId', name:'通道ID',   el: row.querySelector('[data-sk="deviceId"]') }
      ];
      const missing = fields.find(f => !f.el.value.trim());
      if(missing){
        alert(`链路 ${firstLink.dataset.id} 有点位未填写完整：【${missing.name}】为空。\n\n请先完善该链路的点位信息（从站地址 / 点位名称 / 通道ID 均必填），再新增链路。`);
        missing.el.focus();
        missing.el.style.borderColor = '#fb7185';
        missing.el.style.boxShadow = '0 0 8px rgba(251,113,133,.5)';
        setTimeout(() => { missing.el.style.borderColor = ''; missing.el.style.boxShadow = ''; }, 2500);
        return;
      }
    }
  }

  const links = [...(state.cfgCurrent.links || [])];
  const maxIdx = links.reduce((m,l) => Math.max(m, parseInt((l.linkId||'').replace(/\D/g,''),10) || 0), 0);
  const idx = maxIdx + 1;
  links.unshift({ linkId: 'L'+idx, host:'192.168.1.174', port:4001, interval:1000, timeout:1000, mock:true, slaves:[{slave:1,label:'',deviceId:''}] });
  state.cfgCurrent.links = links;
  renderConfigLinks(links);
};

$('cfgSave').onclick = async () => {
  if(!validateConfigForm()) return;
  state.cfgCurrent.globalLevels = {
    level1: parseInt($('cfgT1').value) || 500,
    level2: parseInt($('cfgT2').value) || 1000,
    level3: parseInt($('cfgT3').value) || 2500
  };
  state.cfgCurrent.buzzer = {
    enabled: $('cfgBuzzEn').checked,
    lv1: $('cfgBuzzL1').checked,
    lv2: $('cfgBuzzL2').checked,
    lv3: $('cfgBuzzL3').checked
  };
  state.buzzCfg = state.cfgCurrent.buzzer;
  updateBuzzerBtn();
  const links = [];
  document.querySelectorAll('.cfg-link').forEach(el => {
    const link = { linkId: el.dataset.id, slaves: [] };
    el.querySelectorAll('[data-lk]').forEach(i => link[i.dataset.lk] = i.type==='checkbox' ? i.checked : (i.type==='number'?parseInt(i.value,10):i.value));
    el.querySelectorAll('.cfg-slave').forEach(s => {
      const sl = {};
      s.querySelectorAll('[data-sk]').forEach(i => sl[i.dataset.sk] = i.type==='checkbox' ? i.checked : (i.type==='number'?parseInt(i.value,10):i.value));
      delete sl.hasLevels;  // 清理旧版字段
      // 勾选独立阈值：生成 levels 对象覆盖全局（主进程 levelsFor 读取）
      if(s.querySelector('.indChk') && s.querySelector('.indChk').checked){
        const gv = k => parseInt(s.querySelector(`[data-lv="${k}"]`).value, 10);
        const gl = state.cfgCurrent.globalLevels || {level1:500,level2:1000,level3:1500};
        sl.levels = {
          level1: gv('t1') || gl.level1,
          level2: gv('t2') || gl.level2,
          level3: gv('t3') || gl.level3
        };
      }
      link.slaves.push(sl);
    });
    // 保留旧配置中的模拟演示字段（mockBase/mockAmp/mockOffline），DOM 不编辑这些，避免保存时丢失
    const oldLink = (state.cfgCurrent.links || []).find(x => x.linkId === link.linkId);
    link.slaves.forEach(sl => {
      const os = oldLink && (oldLink.slaves || []).find(o => o.deviceId === sl.deviceId && String(o.slave) === String(sl.slave));
      if(os) ['mockBase','mockAmp','mockOffline'].forEach(k => { if(os[k] != null) sl[k] = os[k]; });
    });
    links.push(link);
  });
  state.cfgCurrent.links = links;
  await api.setConfig(state.cfgCurrent);
  window.currentConfig = state.cfgCurrent;
  closeConfig();
};

$('cfgReset').onclick = openConfig;

// 试听：按当前勾选的最高等级播放一组蜂鸣
$('cfgBuzzTest').onclick = () => {
  const lv = $('cfgBuzzL3').checked ? 3 : $('cfgBuzzL2').checked ? 2 : 1;
  playBuzzPattern(lv);
};

function renderConfigLinks(links){
  const list = $('cfgLinkList');
  if(!links.length){ list.innerHTML = '<div style="color:#7fa8d4;text-align:center;padding:30px">暂无链路，点右上角 ＋ 添加</div>'; return; }
  const gl = (state.cfgCurrent && state.cfgCurrent.globalLevels) || {level1:500, level2:1000, level3:1500};
  list.innerHTML = links.map((l) => `
    <div class="cfg-link" data-id="${l.linkId}" style="border:1px solid rgba(56,189,248,.2);border-radius:8px;padding:12px 16px;background:rgba(8,28,56,.3)">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <span style="color:#22d3ee;font-weight:600">${l.linkId}</span>
        <label style="color:#a5edff;font-size:12px">IP <input data-lk="host" data-field="${l.linkId} IP地址" data-required="true" maxlength="45" title="IPv4/IPv6地址，最长45个字符" value="${l.host||''}" style="width:110px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.2);border-radius:3px;color:#a5edff;font-size:12px"></label>
        <label style="color:#a5edff;font-size:12px">端口 <input type="number" data-lk="port" data-field="${l.linkId} 端口" data-digits="5" data-required="true" title="1～65535，最多5位数字" min="1" max="65535" step="1" value="${l.port||4001}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px">间隔ms <input type="number" data-lk="interval" data-field="${l.linkId} 采集间隔" data-digits="6" data-required="true" title="200～600000ms，最多6位数字" min="200" max="600000" step="1" value="${l.interval||1000}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px">超时ms <input type="number" data-lk="timeout" data-field="${l.linkId} 超时时间" data-digits="5" data-required="true" title="200～60000ms，最多5位数字" min="200" max="60000" step="1" value="${l.timeout||1000}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px"><input type="checkbox" data-lk="mock" ${l.mock?'checked':''}> 模拟模式</label>
        <button data-action="testLink" data-id="${l.linkId}" style="padding:3px 10px;background:rgba(34,211,238,.12);border:1px solid rgba(34,211,238,.35);border-radius:3px;color:#22d3ee;cursor:pointer;font-size:11px">测试连接</button>
        <button data-action="rmLink" data-id="${l.linkId}" style="padding:3px 10px;background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.3);border-radius:3px;color:#fb7185;cursor:pointer;font-size:11px">删除链路</button>
      </div>
      <div style="padding-left:8px;border-left:2px solid rgba(56,189,248,.12)">
        ${(l.slaves||[]).map((s,si) => `
        <div class="cfg-slave" data-idx="${si}" style="display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap">
          <span style="color:#5f7691;font-size:11px;min-width:36px">从站</span>
          <input type="number" data-sk="slave" data-field="${l.linkId} 第${si+1}行从站地址" data-digits="3" data-required="true" title="1～247，最多3位数字" min="1" max="247" step="1" value="${s.slave||1}" style="width:50px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          <input data-sk="label" data-field="${l.linkId} 第${si+1}行点位名称" data-required="true" maxlength="32" title="最长32个字符" value="${s.label||''}" placeholder="点位名称（≤32字符）" style="flex:1;min-width:80px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          <input data-sk="deviceId" data-field="${l.linkId} 第${si+1}行通道ID" data-required="true" maxlength="32" title="最长32个字符" value="${s.deviceId||''}" placeholder="通道ID（≤32字符）" style="width:96px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          <label style="color:#a5edff;font-size:11px;display:flex;align-items:center;gap:3px"><input type="checkbox" class="indChk" ${s.levels?'checked':''}> 独立阈值</label>
          <span class="lvSet" style="${s.levels?'':'display:none'};display:${s.levels?'flex':'none'};align-items:center;gap:3px">
            <input type="number" data-lv="t1" data-field="${l.linkId} 第${si+1}行一级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="一级(黄)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level1:gl.level1}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,191,36,.4);border-radius:3px;color:#fbbf24;font-size:12px">
            <input type="number" data-lv="t2" data-field="${l.linkId} 第${si+1}行二级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="二级(橙)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level2:gl.level2}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,146,60,.4);border-radius:3px;color:#fb923c;font-size:12px">
            <input type="number" data-lv="t3" data-field="${l.linkId} 第${si+1}行三级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="三级(红)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level3:gl.level3}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,113,133,.4);border-radius:3px;color:#fb7185;font-size:12px">
          </span>
          <button data-action="rmSlave" data-id="${l.linkId}" data-si="${si}" title="删除此从站通道" style="padding:3px 0;background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.35);border-radius:4px;color:#fb7185;cursor:pointer;font-size:11px">删除</button>
        </div>`).join('')}
        <button data-action="addSlave" data-id="${l.linkId}" style="padding:4px 12px;background:rgba(56,189,248,.08);border:1px dashed rgba(56,189,248,.25);border-radius:3px;color:#7fa8d4;cursor:pointer;font-size:11px;margin-top:6px">＋ 添加从站通道</button>
      </div>
    </div>
  `).join('');

  // 独立阈值勾选：展开/收起三个阈值输入框
  list.querySelectorAll('.indChk').forEach(chk => {
    chk.onchange = () => {
      const lvSet = chk.closest('.cfg-slave').querySelector('.lvSet');
      lvSet.style.display = chk.checked ? 'flex' : 'none';
      lvSet.querySelectorAll('input').forEach(input => { input.disabled = !chk.checked; clearCfgInvalid(input); });
    };
  });

  // 绑定按钮
  list.querySelectorAll('[data-action]').forEach(btn => {
    btn.onclick = () => {
      const lid = btn.dataset.id;
      const link = state.cfgCurrent.links.find(x => x.linkId === lid);
      if(!link) return;
      if(btn.dataset.action === 'addSlave'){
        link.slaves = link.slaves || [];
        link.slaves.push({slave: link.slaves.length+1, label:'', deviceId:''});
      } else if(btn.dataset.action === 'rmLink'){
        state.cfgCurrent.links = state.cfgCurrent.links.filter(x => x.linkId !== lid);
      } else if(btn.dataset.action === 'rmSlave'){
        link.slaves.splice(parseInt(btn.dataset.si),1);
      } else if(btn.dataset.action === 'testLink'){
        btn.textContent='测试中...'; btn.disabled=true;
        if(api.testLink){ api.testLink(lid).then(r => { btn.textContent=r.ok?'✓ 成功':'✗ 失败'; setTimeout(()=>{ btn.textContent='测试连接'; btn.disabled=false; }, 1500); }).catch(()=>{ btn.textContent='✗ 超时'; setTimeout(()=>{ btn.textContent='测试连接'; btn.disabled=false; }, 1500); }); }
        else { btn.textContent='仅模拟模式'; setTimeout(()=>{ btn.textContent='测试连接'; btn.disabled=false; }, 1500); }
        return;
      }
      renderConfigLinks(state.cfgCurrent.links);
    };
  });
}

window.openDetail = openDetail;
window.showHistoryFrame = showHistoryFrame;

