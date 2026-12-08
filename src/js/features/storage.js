import { $ } from '../core/dom.js';
import { api } from '../core/api.js';
import { showToast } from '../core/toast.js';
import { state } from '../core/state.js';
import { renderHistTable } from './history.js';

export function openStorage(){
  $('storageModal').classList.add('show');
  refreshStorage();
}

export function closeStorage(){ $('storageModal').classList.remove('show'); }

export function refreshStorage(){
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

// 存储概览弹窗事件接线：打开/关闭、刷新、打开目录、更换目录、清空数据
export function initStorageModal(){
  $('storageBtn').onclick = openStorage;
  $('storageClose').onclick = closeStorage;
  $('storageRefresh').onclick = refreshStorage;
  $('storageModal').onclick = e => { if(e.target.id === 'storageModal') closeStorage(); };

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
        showToast('更改存储目录失败：' + (r.msg || '未知错误'));
      }
    }catch(e){ showToast('更改存储目录失败：' + e.message); }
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
        showToast('清空失败：' + ((r && r.msg) || '未知错误'));
      }
    }catch(e){ showToast('清空失败：' + e.message); }
    btn.disabled = false; btn.textContent = '🗑 清空全部数据';
    refreshStorage();
  };
}
