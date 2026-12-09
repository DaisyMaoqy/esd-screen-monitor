import { state } from '../core/state.js';
import { $ } from '../core/dom.js';

export function fitStatCards(){
  document.querySelectorAll('.kpi-grid').forEach(grid => {
    const rowH = grid.clientHeight / 2 - 2;
    const scale = Math.max(0.32, Math.min(1, (rowH - 3) / 94));
    grid.style.setProperty('--cs', scale.toFixed(3));
  });
}

export function drawFactoryBar(){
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

  // 分组：按「厂区管理」配置的前缀匹配（取第一个命中），未命中归「其他」
  // 配置未加载时退化为「-」前的前缀，避免首屏空窗
  const areas = (window.currentConfig && Array.isArray(window.currentConfig.areas))
    ? window.currentConfig.areas.filter(a => a && a.prefix) : [];
  const groups = new Map();
  state.currentDevices.forEach(d => {
    const lbl = d.label || d.deviceId || '?';
    let key = '';
    if(areas.length){
      for(const a of areas){ if(lbl.startsWith(a.prefix)){ key = a.name || a.prefix; break; } }
      if(!key) key = '其他';
    } else {
      const i = lbl.indexOf('-');
      key = i > 0 ? lbl.slice(0, i) : '其他';
    }
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  });
  const names = [...groups.keys()];
  // 按厂区管理的配置顺序排列，未配置的（含「其他」）排在后面
  if(areas.length){
    const order = areas.map(a => a.name || a.prefix);
    names.sort((x, y) => {
      const ix = order.indexOf(x), iy = order.indexOf(y);
      return (ix < 0 ? 1e6 : ix) - (iy < 0 ? 1e6 : iy);
    });
  }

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
