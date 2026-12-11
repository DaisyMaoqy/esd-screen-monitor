import { state } from './core/state.js';
import { MAX_TREND } from './core/constants.js';
import { $ } from './core/dom.js';
import { api } from './core/api.js';
import { showToast } from './core/toast.js';

// ---------- feature 模块 ----------
import { updateClock } from './features/clock.js';
import { updateTicker } from './features/ticker.js';
import { getAudioCtx, maybeBuzz, updateBuzzerBtn } from './features/buzzer.js';
import { initLinkModal, renderLinkStatus } from './features/links.js';
import { renderDataTable, renderOfflineTable, initTableAutoScroll } from './features/tables.js';
import { initAreaWall, renderAreaWall } from './features/area-wall.js';
import { initAreaDetail, renderAreaDetail } from './features/area-detail.js';
import { initPointCurve } from './features/point-curve.js';
import { initAlertModal, openAlerts } from './features/alerts.js';
import { drawRealtimeChart, initDetailModal, openDetail, updateRealtimeDetail } from './features/detail.js';
import { initHistoryControls, showHistoryFrame } from './features/history.js';
import { initStorageModal } from './features/storage.js';
import { drawFactoryBar, fitStatCards, renderAreaRank } from './features/factory-bar.js';
import { initConfigModal, openConfig } from './features/config.js';


// ---------- 时钟 ----------
updateClock();
setInterval(updateClock, 1000);

// ---------- 采集状态 ----------
$('startBtn').onclick = () => {
  if(state.isCollecting){ api.stopCollect(); $('startBtn').innerHTML='<span class="ico ico-play"></span>开始采集'; $('startBtn').classList.remove('running'); $('startBtn').classList.add('primary'); }
  else{ api.startCollect(); $('startBtn').innerHTML='<span class="ico ico-stop"></span>停止采集'; $('startBtn').classList.add('running'); $('startBtn').classList.remove('primary'); }
};
$('floatBtn').onclick = () => api.toggleFloat();
$('configBtn').onclick = () => openConfig();
$('alertBtn').onclick = () => openAlerts();

// ---------- 主数据 ----------

// ---------- 实时播报跑马灯 ----------
// 取当前报警点位（等级降序、电压降序），内容不变时不重排避免动画重启

// ---------- 蜂鸣报警（Web Audio） ----------
// 浏览器自动播放策略：首次用户交互时解锁音频
document.addEventListener('click', () => { getAudioCtx(); }, { once:true });

// level: 1缓(4s周期单声) 2急(2s周期双声) 3连续急促(1s周期三声)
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
    const res = await api.setConfig(c);
    if(res && res.ok === false){
      // 保存被主进程拒绝：回滚开关状态，避免界面与实际配置不一致
      state.buzzCfg.enabled = !state.buzzCfg.enabled;
      updateBuzzerBtn();
      showToast(res.error || '蜂鸣设置保存失败');
    }
  }catch(e){ console.error('蜂鸣开关保存失败', e); }
};

// ---------- 接收入屏数据 ----------
api.onData(d => {
  state.currentDevices = d.devices || [];
  const stats = d.stats || {};
  
  // 左列上：实时概况
  const online = stats.online || 0;
  const offline = stats.offline || 0;
  const total = stats.total || (online + offline);   // 接入点位=配置总数；链路重启时“待读”点位既不算在线也不算离线
  $('kOnline').textContent = online;
  $('kOffline').textContent = offline;
  $('kNodes').textContent = total;
  // 在线率 = 在线 / 接入点位
  const onlineRateNum = total > 0 ? online * 100 / total : 0;
  const onlineRateText = total > 0 ? onlineRateNum.toFixed(2) + '%' : '--';
  $('kOnlineRate').textContent = onlineRateText;
  $('glsOnlineText').textContent = onlineRateText;
  $('glsBarOnline').style.width = onlineRateNum + '%';
  // 在线点位正常率 = 正常点位(在线且无报警) / 在线点位
  const lv = [0,0,0,0];
  state.currentDevices.forEach(x => { lv[x.grade||0]++; });
  const normalCount = state.currentDevices.filter(x => x.online && (x.grade||0) === 0).length;
  const rateNum = online > 0 ? normalCount * 100 / online : 0;
  const rateText = online > 0 ? rateNum.toFixed(2) + '%' : '--';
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
  
  // 更新趋势缓冲（同一笔采集可能因多处触发被重复推送，按点位时间戳去重，保证采样数=真实读数次数）
  state.currentDevices.forEach(x => {
    if(x.online && x.value != null){
      const arr = state.trendData[x.deviceId] = state.trendData[x.deviceId] || [];
      const t = x.ts || Date.now();
      const last = arr[arr.length - 1];
      if(last && last.t === t) return;
      arr.push({ t, v: Math.round((x.value||0)*1000), grade: x.grade || 0 });
      if(arr.length > MAX_TREND) arr.shift();
    }
  });
  
  state.lastLinks = d.links || [];
  state.rankCounts = stats.rank || {};
  renderLinkStatus(state.lastLinks);
  renderDataTable();
  renderOfflineTable();
  renderAreaWall();
  if(state.areaDetail) renderAreaDetail();
  drawFactoryBar();
  renderAreaRank();
  updateTicker();

  // 如果详情弹窗打开，实时更新
  if(state.activeDeviceId){
    const dev = state.currentDevices.find(x => x.deviceId === state.activeDeviceId);
    if(dev) updateRealtimeDetail(dev);
  }
});

api.onCollectState(s => {
  state.isCollecting = s.collecting;
  $('startBtn').innerHTML = s.collecting ? '<span class="ico ico-stop"></span>停止采集' : '<span class="ico ico-play"></span>开始采集';
  $('startBtn').classList.toggle('running', s.collecting);
  $('startBtn').classList.toggle('primary', !s.collecting);
});

// ---------- 链路状态（顶栏状态灯 + 弹窗） ----------

// ---------- 数据表格 ----------


// ---------- 主趋势图（多路叠加） ----------

// ---------- 详情弹窗 ----------

// 与 esd-desktop 一致：指针角度按 ±3000V 映射，颜色随报警等级变化

// 实时趋势：复用 esd-desktop 的 ECharts 样式与更新方式，保留本系统 120 秒窗口

// ---------- 历史回放 ----------


// 历史回放与实时监测共用 ECharts 视觉风格，保留当前帧联动标记


// 某原始帧 idx 在倒序列表中的显示序号（从1开始）
// 某原始帧 idx 所在页码（1-based），播放时自动翻到当前行所在页


// 播放时只更新前后两个选中行，避免每200ms整表重建及滚动位置复位


// 暴露到全局（表格 onclick 调用）
window.openDetail = openDetail;
window.showHistoryFrame = showHistoryFrame;

// ---------- 存储概览弹窗 ----------

// ---------- 初始化 ----------
// KPI 卡片自适应缩放：圆环54 + 数字22 + 标签14 + 间距 ≈ 94px，按实际行高等比缩放
window.addEventListener('resize', () => { fitStatCards(); drawFactoryBar(); if(state.activeDeviceId) drawRealtimeChart(state.activeDeviceId); });
fitStatCards();
setTimeout(fitStatCards, 300);
// 预加载配置（链路弹窗 renderLinkModal 依赖 window.currentConfig）
api.getConfig().then(c => { window.currentConfig = c; state.cfgCurrent = c; }).catch(() => {});

// ---------- 弹窗事件接线（归属各自 feature 模块） ----------
initLinkModal();
initDetailModal();
initHistoryControls();
initStorageModal();
initConfigModal();
initTableAutoScroll();
initAreaWall();
initAreaDetail();
initPointCurve();
initAlertModal();

// ========== 各厂区静电值对比柱状图 ==========
// 按 label 前缀分组：BY- / CELL- / ARRAY- / CF- / PV- / DET- / TEST- / RSC- / 默认Lx

// ========== 配置弹窗 ==========






