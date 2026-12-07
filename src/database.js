/**
 * 静电数据存储层 - JSON 文件版（无原生依赖，开箱即用）
 * 
 * 设计目标：支持不少于三年的数据存储
 * 
 * 策略：
 *   1. 按年分文件 + 按月分块：data_2026.json / data_2027.json ...
 *      每年一个大 JSON 文件，内部按月分块 [{month: '12', rows: [...]}]
 *      单文件按月自动滚动查询，避免一个文件无限膨胀
 *   2. 内存缓冲 + 定时 flush：每秒写一次磁盘，批量追加
 *   3. 索引：每个文件维护简单的 device_id → 记录范围 索引
 *   4. SQLite 可选升级：检测到 better-sqlite3 自动切换（主进程 main.js 里优先使用 JSON）
 * 
 * 为什么 JSON 而不是 CSV：
 *   - JSON 可随机访问（按月块跳读），CSV 必须遍历
 *   - JSON 支持嵌套索引，快速定位某点位的全部数据
 *   - 压缩率：3年原始数据约 200-400GB（100点位/1Hz），建议配合磁盘压缩
 */
'use strict';

const path = require('path');
const fs = require('fs');

let dbDir = null;
const writeBuffer = [];
let writeTimer = null;
const WRITE_INTERVAL = 2000;

// 内存热索引：deviceId -> [{year, month, startIdx, count}]
const fileIndex = new Map();

function init(dir) {
  dbDir = dir;
  fs.mkdirSync(dbDir, { recursive: true });
  
  // 加载现有文件索引
  try {
    const files = fs.readdirSync(dbDir).filter(f => f.startsWith('esd_') && f.endsWith('.json'));
    files.forEach(f => {
      const year = parseInt(f.match(/esd_(\d+)/)?.[1] || '0', 10);
      if (year > 2000) buildYearIndex(year);
    });
  } catch (e) {}
  
  writeTimer = setInterval(flushWriteBuffer, WRITE_INTERVAL);
  console.log('[DB] JSON存储已初始化:', dbDir);
  return true;
}

function close() {
  if (writeTimer) { clearInterval(writeTimer); writeTimer = null; }
  flushWriteBuffer();
  console.log('[DB] 已关闭');
}

function isAvailable() { return !!dbDir; }

// ---------- 年文件读写 ----------
function yearPath(year) {
  return path.join(dbDir, `esd_${year}.json`);
}

function loadYear(year) {
  const p = yearPath(year);
  if (!fs.existsSync(p)) return { year, months: {} };
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    console.warn('[DB] 读取失败:', e.message);
    return { year, months: {} };
  }
}

function saveYear(year, data) {
  const p = yearPath(year);
  try {
    // 原子写入：先写临时文件再重命名
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, p);
  } catch (e) {
    console.error('[DB] 写入失败:', e.message);
  }
}

// ---------- 索引构建 ----------
function buildYearIndex(year) {
  const data = loadYear(year);
  const deviceMap = new Map();
  
  Object.entries(data.months || {}).forEach(([month, rows]) => {
    rows.forEach((r, i) => {
      if (!deviceMap.has(r.device_id)) deviceMap.set(r.device_id, []);
      deviceMap.get(r.device_id).push({ year, month: parseInt(month), idx: i, ts: r.timestamp });
    });
  });
  
  fileIndex.set(year, { fileSize: rowsLength(data), deviceMap });
}

function rowsLength(data) {
  let n = 0;
  Object.values(data.months || {}).forEach(rows => n += rows.length);
  return n;
}

// ---------- 写入（批量缓冲） ----------
function insertRaw(rows) {
  if (!rows || !rows.length) return 0;
  writeBuffer.push(...rows);
  if (writeBuffer.length >= 200) flushWriteBuffer();
  return rows.length;
}

function insertOne(row) {
  return insertRaw([row]);
}

function flushWriteBuffer() {
  if (!writeBuffer.length) return;
  const batch = writeBuffer.splice(0, writeBuffer.length);
  
  // 按年分组
  const groups = new Map();
  batch.forEach(row => {
    const d = new Date(row.timestamp);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    if (!groups.has(y)) groups.set(y, new Map());
    if (!groups.get(y).has(m)) groups.get(y).set(m, []);
    // 只存必要字段，压缩体积
    groups.get(y).get(m).push({
      device_id: row.device_id,
      timestamp: row.timestamp,
      value: Math.round((row.value || 0) * 1000) / 1000,
      raw: row.raw,
      temperature: row.temperature,
      humidity: row.humidity,
      grade: row.grade
    });
  });
  
  // 写入各年文件
  groups.forEach((months, year) => {
    const data = loadYear(year);
    months.forEach((rows, month) => {
      if (!data.months) data.months = {};
      if (!data.months[month]) data.months[month] = [];
      data.months[month].push(...rows);
    });
    saveYear(year, data);
    // 更新索引（简单方式：追加到内存 map）
    if (!fileIndex.has(year)) fileIndex.set(year, { deviceMap: new Map() });
  });
  
  // 更新设备元数据（可选）
  console.log(`[DB] 已写入 ${batch.length} 条`);
  return batch.length;
}

// ---------- 聚合更新 ----------
// JSON 版不做实时聚合（性能考虑），查询时现算
function updateAggregates() {}

function upsertDeviceMeta() {}

// ---------- 查询 ----------
function queryRaw(deviceId, startTs, endTs, limit) {
  limit = limit || 5000;
  const result = [];
  
  const startYear = new Date(startTs).getFullYear();
  const endYear = new Date(endTs).getFullYear();
  
  for (let y = startYear; y <= endYear; y++) {
    const data = loadYear(y);
    if (!data.months) continue;
    
    Object.entries(data.months).forEach(([month, rows]) => {
      rows.forEach(r => {
        if (r.device_id !== deviceId) return;
        if (r.timestamp < startTs || r.timestamp > endTs) return;
        result.push({
          device_id: r.device_id,
          timestamp: r.timestamp,
          date_str: new Date(r.timestamp).toLocaleString('zh-CN', { hour12: false }),
          value: r.value,
          raw: r.raw,
          temperature: r.temperature,
          humidity: r.humidity,
          grade: r.grade
        });
      });
    });
  }
  
  result.sort((a, b) => a.timestamp - b.timestamp);
  // 超限截断时保留"最新的 N 条"（tail），和截断提示文字一致
  return result.slice(-limit);
}

// 统计区间内总记录数（不截断），用于提示是否被单次查询上限截断
function countRange(deviceId, startTs, endTs) {
  let total = 0;
  const startYear = new Date(startTs).getFullYear();
  const endYear = new Date(endTs).getFullYear();
  for (let y = startYear; y <= endYear; y++) {
    const data = loadYear(y);
    if (!data.months) continue;
    Object.values(data.months).forEach(rows => {
      rows.forEach(r => {
        if (r.device_id !== deviceId) return;
        if (r.timestamp < startTs || r.timestamp > endTs) return;
        total++;
      });
    });
  }
  return total;
}

function queryAggregated(deviceId, startTs, endTs, granularity) {
  // 现算聚合（JSON版不做持久化聚合）
  const raw = queryRaw(deviceId, startTs, endTs, 50000);
  if (!raw.length) return [];
  
  const bucketMap = new Map();
  const bucketSize = granularity === 'day' ? 86400000 : granularity === 'hour' ? 3600000 : 60000;
  
  raw.forEach(r => {
    const bucket = Math.floor(r.timestamp / bucketSize) * bucketSize;
    if (!bucketMap.has(bucket)) bucketMap.set(bucket, []);
    bucketMap.get(bucket).push(r.value);
  });
  
  return Array.from(bucketMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([ts, values]) => {
      const absVals = values.map(Math.abs);
      return {
        [granularity === 'day' ? 'day_ts' : granularity === 'hour' ? 'hour_ts' : 'minute_ts']: ts,
        avg_value: values.reduce((a, b) => a + b, 0) / values.length,
        max_value: Math.max(...values),
        min_value: Math.min(...values),
        sample_count: values.length,
        max_grade: 0 // JSON 版简化
      };
    });
}

function queryStats(deviceId, rangeDays) {
  rangeDays = rangeDays || 1;
  const endTs = Date.now();
  const startTs = endTs - rangeDays * 86400000;
  const rows = queryRaw(deviceId, startTs, endTs, 100000);
  
  if (!rows.length) return { max: 0, min: 0, avg: 0, count: 0, peak: 0, maxGrade: 0 };
  
  // 数据库 value 单位为 kV；统计接口统一返回 V，调用方不再换算
  const values = rows.map(r => r.value * 1000);
  return {
    max: Math.max(...values),
    min: Math.min(...values),
    avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    count: rows.length,
    peak: Math.max(...values.map(Math.abs)),
    maxGrade: Math.max(...rows.map(r => r.grade || 0))
  };
}

function listDevices() {
  const devices = new Set();
  const now = new Date().getFullYear();
  
  for (let y = now; y >= now - 2; y--) {
    const data = loadYear(y);
    if (!data.months) continue;
    Object.values(data.months).forEach(rows => {
      rows.forEach(r => devices.add(r.device_id));
    });
  }
  
  return Array.from(devices).map(id => ({ device_id: id }));
}

// ---------- 一键清空（演示数据清理 / 真实接入前重置） ----------
function clearAll() {
  if (!dbDir) return { ok: false, msg: '数据库未初始化' };
  // 1. 丢弃缓冲区待写数据，防止清空后又被写回
  writeBuffer.length = 0;
  // 2. 清空内存索引
  fileIndex.clear();
  // 3. 删除所有年度数据文件
  let deleted = 0;
  try {
    const files = fs.readdirSync(dbDir).filter(f => f.startsWith('esd_') && f.endsWith('.json'));
    files.forEach(f => {
      try { fs.unlinkSync(path.join(dbDir, f)); deleted++; } catch (e) {}
    });
  } catch (e) { return { ok: false, msg: e.message }; }
  console.log('[DB] 已清空全部数据，删除文件数:', deleted);
  return { ok: true, deleted };
}

function getStorageInfo() {
  if (!dbDir) return { available: false };
  
  const info = { available: true, tables: [], totalSizeMB: 0, totalRows: 0, dbPath: dbDir, days: 0, latestTime: '--' };
  let earliestTs = Infinity, latestTs = 0;
  const deviceSet = new Set();
  
  try {
    const files = fs.readdirSync(dbDir).filter(f => f.startsWith('esd_') && f.endsWith('.json'));
    files.forEach(f => {
      const p = path.join(dbDir, f);
      const stat = fs.statSync(p);
      let rowCount = 0;
      try {
        const data = JSON.parse(fs.readFileSync(p, 'utf8'));
        Object.values(data.months || {}).forEach(rows => {
          rows.forEach(r => {
            rowCount++;
            if (r.device_id) deviceSet.add(r.device_id);
            if (r.timestamp) { earliestTs = Math.min(earliestTs, r.timestamp); latestTs = Math.max(latestTs, r.timestamp); }
          });
        });
      } catch (e) {}
      
      const year = parseInt(f.match(/esd_(\d+)/)?.[1] || '0', 10);
      info.tables.push({
        year, table: f,
        rows: rowCount,
        sizeMB: Math.round(stat.size / 1024 / 1024 * 10) / 10
      });
      info.totalSizeMB += stat.size;
      info.totalRows += rowCount;
    });
  } catch (e) {}
  
  info.totalSizeMB = Math.round(info.totalSizeMB / 1024 / 1024 * 10) / 10;
  if (latestTs > 0) info.latestTime = new Date(latestTs).toLocaleString('zh-CN', { hour12: false });
  if (earliestTs < Infinity) info.earliestTime = new Date(earliestTs).toLocaleString('zh-CN', { hour12: false });
  if (earliestTs < Infinity && latestTs > 0) info.days = Math.max(1, Math.floor((Date.now() - earliestTs) / 86400000));
  info.tables.sort((a, b) => a.year - b.year);
  // 写入状态与容量预估
  info.buffered = writeBuffer.length;
  info.writeIntervalMs = WRITE_INTERVAL;
  try { info.deviceCount = deviceSet.size; } catch (e) { info.deviceCount = 0; }
  if (info.days > 0 && info.totalRows > 0) {
    info.dailyRows = Math.round(info.totalRows / info.days);
    info.estimatedYearRows = info.dailyRows * 365;
    info.estimated3YearMB = Math.round(info.totalSizeMB / info.days * 365 * 3);
  }
  
  return info;
}

module.exports = {
  init, close, isAvailable,
  insertRaw, insertOne, flushWriteBuffer,
  updateAggregates, upsertDeviceMeta,
  queryRaw, countRange, queryAggregated, queryStats, listDevices,
  getStorageInfo, clearAll
};
