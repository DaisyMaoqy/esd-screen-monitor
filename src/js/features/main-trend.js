import { state } from '../core/state.js';
import { LVC } from '../core/constants.js';
import { $, pad } from '../core/dom.js';

export function drawMainTrend(){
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
