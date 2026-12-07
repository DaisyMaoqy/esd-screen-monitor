import { state } from '../core/state.js';
import { LVN, LVC } from '../core/constants.js';
import { $, pad } from '../core/dom.js';
import { api } from '../core/api.js';
import { updateHistPager, renderHistTable, drawHistChart, pauseHistoryPlay } from './history.js';

export function setGaugeNeedle(id, volts, level){
  const needle = $(id);
  if(!needle) return;
  const ang = Math.max(-90, Math.min(90, volts / 3000 * 90));
  const color = LVC[level || 0];
  needle.setAttribute('transform', `rotate(${ang},165,185)`);
  needle.querySelector('line').setAttribute('stroke', color);
  needle.querySelector('circle').setAttribute('fill', color);
}

export function resetDetailView(){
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

export function openDetail(deviceId){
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

export function closeDetail(){
  state.activeDeviceId = null;
  $('detailModal').classList.remove('show');
  if(state.historyPlayTimer){ clearInterval(state.historyPlayTimer); state.historyPlayTimer = null; }
}

export function resetHistoryView(){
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

export function switchTab(tab){
  pauseHistoryPlay();   // 切换 Tab 时自动暂停历史回放
  document.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab===tab));
  $('tab-realtime').style.display = tab==='realtime' ? '' : 'none';
  $('tab-history').style.display = tab==='history' ? '' : 'none';
  if(tab==='history') renderHistTable();
  redrawActiveDetailChart();
}

// 详情弹窗事件接线：关闭按钮、实时/历史 Tab 切换、窗口尺寸变化重绘
export function initDetailModal(){
  $('dClose').onclick = () => closeDetail();
  document.querySelectorAll('.modal-tab').forEach(tab => tab.onclick = () => switchTab(tab.dataset.tab));
  window.addEventListener('resize', redrawActiveDetailChart);
}

export function redrawActiveDetailChart(){
  requestAnimationFrame(() => {
    if(!state.activeDeviceId) return;
    if($('tab-realtime').style.display !== 'none') drawRealtimeChart(state.activeDeviceId);
    if($('tab-history').style.display !== 'none') drawHistChart();
  });
}

export function updateRealtimeDetail(dev){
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
  
  $('dTemp').textContent = dev.temperature != null ? Number(dev.temperature).toFixed(1) : '--';
  $('dHum').textContent = dev.humidity != null ? Number(dev.humidity).toFixed(1) : '--';
  $('dRaw').textContent = dev.raw != null ? dev.raw : '--';
  const dt = new Date(dev.ts || Date.now());
  $('dTime').textContent = `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  
  // 实时趋势
  drawRealtimeChart(dev.deviceId);
}

export function initRealtimeChart(){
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

export function drawRealtimeChart(deviceId){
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
