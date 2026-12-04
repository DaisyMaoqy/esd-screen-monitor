import { $ } from '../core/dom.js';
import { api } from '../core/api.js';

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
