import { state } from '../core/state.js';
import { LVCLS } from '../core/constants.js';
import { $ } from '../core/dom.js';

export function updateTicker(){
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
