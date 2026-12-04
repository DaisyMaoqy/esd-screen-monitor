import { state } from './core/state.js';
import { LVN, LVC, LVCLS, MAX_TREND } from './core/constants.js';
import { $, pad } from './core/dom.js';
import { api } from './core/api.js';

// ---------- feature 模块 ----------
import { updateClock } from './features/clock.js';
import { updateTicker } from './features/ticker.js';
import { getAudioCtx, maybeBuzz, playBuzzPattern, updateBuzzerBtn } from './features/buzzer.js';
import { closeLinkModal, openLinkModal, renderLinkStatus } from './features/links.js';
import { renderDataTable, renderOfflineTable } from './features/tables.js';
import { drawMainTrend } from './features/main-trend.js';
import { closeDetail, drawRealtimeChart, openDetail, redrawActiveDetailChart, switchTab, updateRealtimeDetail } from './features/detail.js';
import { histTotalPages, loadHistory, renderHistTable, showHistoryFrame, toggleHistoryPlay } from './features/history.js';
import { closeStorage, openStorage, refreshStorage } from './features/storage.js';
import { drawFactoryBar, fitStatCards } from './features/factory-bar.js';
import { cfgFieldLabel, closeConfig, openConfig, renderConfigLinks, validateCfgField, validateConfigForm, warnCfgInput } from './features/config.js';


// ---------- 时钟 ----------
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


$('linkBtn').onclick = openLinkModal;
$('linkClose').onclick = closeLinkModal;
$('linkModal').onclick = e => { if(e.target.id === 'linkModal') closeLinkModal(); };

// ---------- 数据表格 ----------


// ---------- 主趋势图（多路叠加） ----------

// ---------- 详情弹窗 ----------

// 与 esd-desktop 一致：指针角度按 ±3000V 映射，颜色随报警等级变化

$('dClose').onclick = () => closeDetail();
document.querySelectorAll('.modal-tab').forEach(tab => tab.onclick = () => switchTab(tab.dataset.tab));

// 每次打开/切换点位前，把详情弹窗所有展示位清空到中立状态，避免残留上一个点位的信息


// 清空历史回放的查询结果与播放状态（每次重新打开弹窗时调用）


window.addEventListener('resize', redrawActiveDetailChart);


// 实时趋势：复用 esd-desktop 的 ECharts 样式与更新方式，保留本系统 120 秒窗口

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


// 历史回放与实时监测共用 ECharts 视觉风格，保留当前帧联动标记


// 某原始帧 idx 在倒序列表中的显示序号（从1开始）
// 某原始帧 idx 所在页码（1-based），播放时自动翻到当前行所在页


// 播放时只更新前后两个选中行，避免每200ms整表重建及滚动位置复位


// 暴露到全局（表格 onclick 调用）
window.openDetail = openDetail;
window.showHistoryFrame = showHistoryFrame;

// ---------- 存储概览弹窗 ----------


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
window.addEventListener('resize', () => { fitStatCards(); drawMainTrend(); drawFactoryBar(); if(state.activeDeviceId) drawRealtimeChart(state.activeDeviceId); });
fitStatCards();
setTimeout(fitStatCards, 300);
// 预加载配置（链路弹窗 renderLinkModal 依赖 window.currentConfig）
api.getConfig().then(c => { window.currentConfig = c; state.cfgCurrent = c; }).catch(() => {});

// ========== 各厂区静电值对比柱状图 ==========
// 按 label 前缀分组：BY- / CELL- / ARRAY- / CF- / PV- / DET- / TEST- / RSC- / 默认Lx

// ========== 配置弹窗 ==========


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




