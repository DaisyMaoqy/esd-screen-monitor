import { state } from '../core/state.js';
import { LVN, LVC, LVCLS } from '../core/constants.js';
import { $, pad } from '../core/dom.js';
import { api } from '../core/api.js';
import { showToast } from '../core/toast.js';
import { setGaugeNeedle } from './detail.js';

export function loadHistory(){
  if(!state.activeDeviceId){ showToast('请先选择点位'); return; }
  const sd = $('hStartDate').value + 'T' + $('hStartTime').value;
  const ed = $('hEndDate').value + 'T' + $('hEndTime').value;
  const startTs = new Date(sd).getTime();
  const endTs = new Date(ed).getTime();
  if(isNaN(startTs)||isNaN(endTs)||startTs>=endTs){ showToast('时间范围无效'); return; }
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

export function initHistoryChart(){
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

export function drawHistChart(){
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

export function histTotalPages(){ return Math.max(1, Math.ceil(state.historySorted.length / state.historyPageSize)); }

export function histDisplayNo(idx){
  const pos = state.historySorted.findIndex(item => item.idx === idx);
  return pos < 0 ? idx + 1 : pos + 1;
}

export function pageOfHistIdx(idx){
  const pos = state.historySorted.findIndex(item => item.idx === idx);
  if(pos < 0) return 1;
  return Math.floor(pos / state.historyPageSize) + 1;
}

export function updateHistPager(){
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

export function renderHistTable(){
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
      <td>${r.temperature != null ? Number(r.temperature).toFixed(1) : '--'}</td>
      <td>${r.humidity != null ? Number(r.humidity).toFixed(1) : '--'}</td>
    </tr>`;
  }).join('');
  updateHistPager();
}

export function updateHistTableSelection(prevIdx){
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

export function showHistoryFrame(idx){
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
  
  $('hTemp').textContent = r.temperature != null ? Number(r.temperature).toFixed(1) : '--';
  $('hHum').textContent = r.humidity != null ? Number(r.humidity).toFixed(1) : '--';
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

// 暂停回放：停定时器、按钮复位、清空星号与图表游标（未在播放时不做任何事，避免清掉手动选中的帧）
export function pauseHistoryPlay(){
  if(!state.historyPlayTimer) return;
  clearInterval(state.historyPlayTimer); state.historyPlayTimer = null;
  $('hPlayBtn').textContent = '▶ 自动播放';
  const prevIdx = state.historyPlayIdx;
  state.historyPlayIdx = -1;
  updateHistTableSelection(prevIdx);
  drawHistChart();
}

export function toggleHistoryPlay(){
  if(state.historyPlayTimer){
    pauseHistoryPlay();
  } else {
    if(!state.historyData.length){ showToast('请先查询历史数据'); return; }
    // 播放顺序与明细表一致：序号1（最新，图表最左点）→ 序号2 → ...，在图上从左往右跳动
    let pos = state.historyPlayIdx >= 0
      ? state.historySorted.findIndex(item => item.idx === state.historyPlayIdx)
      : -1;
    if(pos < 0) pos = 0;
    state.historyPlayIdx = state.historySorted[pos].idx;
    showHistoryFrame(state.historyPlayIdx);   // 立即显示起始帧（序号1），避免第一帧被跳过
    $('hPlayBtn').textContent = '⏸ 暂停';
    state.historyPlayTimer = setInterval(() => {
      // 按 historySorted（倒序）的位置推进；先算下一帧再交给 showHistoryFrame 赋值，
      // 否则提前改写 historyPlayIdx 会让 prevIdx 失效，上一帧星号清不掉
      const cur = state.historySorted.findIndex(item => item.idx === state.historyPlayIdx);
      const nextPos = (cur < 0 ? 0 : cur + 1) % state.historySorted.length;
      showHistoryFrame(state.historySorted[nextPos].idx);
    }, 200);  // 每200ms播放1帧
  }
}

// 历史回放控件接线：查询、最近1小时、自动播放、分页、每页条数
export function initHistoryControls(){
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
}
