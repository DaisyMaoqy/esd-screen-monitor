/**
 * 异常事件记录（报警记录 / 厂区异常排行的数据来源）
 *
 * 采样表只存「每个点位的读数」，无法表达一条告警的开始与结束，
 * 这里按点位状态跃迁生成事件：等级 0 → 1/2/3 记为一次异常，回到 0 结束；
 * 等级 4 表示离线。事件落盘为 events_YYYY.json（按开始时间年份分文件），
 * 与采样数据（esd_YYYY.json）分开，避免混进存储概览的采样统计。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SAVE_INTERVAL = 3000;
const MAX_EVENTS = 50000;      // 内存上限，超出后丢弃最早的事件

let dir = null;
let events = [];               // 全部事件，按 startTs 升序
const open = new Map();        // deviceId -> 未结束事件
let seq = 1;
let saveTimer = null;
let dirty = false;

function yearFile(year) { return path.join(dir, `events_${year}.json`); }

function init(d) {
  dir = d;
  events = [];
  open.clear();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.readdirSync(dir)
      .filter(f => /^events_\d{4}\.json$/.test(f))
      .forEach(f => {
        try {
          const rows = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (Array.isArray(rows)) events.push(...rows);
        } catch (e) { console.warn('[EVENT] 读取失败:', f, e.message); }
      });
    events.sort((a, b) => a.startTs - b.startTs);
    // 上次退出时仍未结束的事件无法得知真实结束时间，按开始时间收尾，避免重启后永远「持续中」
    events.forEach(e => {
      if (e.endTs == null) { e.endTs = e.startTs; e.ongoing = false; }
      seq = Math.max(seq, (e.id || 0) + 1);
    });
  } catch (e) {
    console.warn('[EVENT] 初始化失败:', e.message);
  }
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = setInterval(save, SAVE_INTERVAL);
  console.log('[EVENT] 事件表已加载:', events.length, '条');
}

function save() {
  if (!dirty || !dir) return;
  dirty = false;
  const byYear = new Map();
  events.forEach(e => {
    const y = new Date(e.startTs).getFullYear();
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(e);
  });
  byYear.forEach((rows, year) => {
    const p = yearFile(year);
    try {
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(rows), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[EVENT] 写入失败:', e.message);
    }
  });
}

function close() {
  if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
  save();
}

/**
 * 状态跃迁观测：level 0=正常 1/2/3=预警/报警 4=离线；传 null 表示状态未知（等待数据）不做判定
 * meta: { label, area, linkId }，value 单位 kV
 */
function observe(deviceId, meta, level, value, ts) {
  if (level == null || level < 0) return null;
  const cur = open.get(deviceId);
  if (cur && cur.level === level) { cur.lastTs = ts; return null; }
  if (cur) {
    cur.endTs = ts;
    cur.ongoing = false;
    open.delete(deviceId);
    dirty = true;
  }
  if (level < 1) return null;
  const ev = {
    id: seq++,
    deviceId,
    label: (meta && meta.label) || deviceId,
    area: (meta && meta.area) || '其他',
    linkId: (meta && meta.linkId) || '--',
    level,
    // 统一存 V，前端不再做单位换算（离线无值）
    value: value == null ? null : Math.round(value * 1000),
    startTs: ts,
    endTs: null,
    ongoing: true
  };
  events.push(ev);
  open.set(deviceId, ev);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  dirty = true;
  return ev;
}

/**
 * 分页查询：厂区 / 链路 / 等级多选 / 时间范围
 * facets 用于等级胶囊徽标：应用厂区、链路、时间，但忽略等级自身
 */
function query(opts) {
  const o = opts || {};
  const endTs = Number(o.endTs) || Date.now();
  const startTs = Number(o.startTs) || (endTs - 3600 * 1000);
  const area = String(o.area || '');
  const linkId = String(o.linkId || '');
  const levels = Array.isArray(o.levels) ? o.levels.map(n => Number(n)).filter(n => n >= 1 && n <= 4) : [];
  const page = Math.max(1, Number(o.page) || 1);
  const pageSize = Math.min(2000, Math.max(5, Number(o.pageSize) || 10));

  const base = events.filter(e => e.startTs >= startTs && e.startTs <= endTs &&
    (!area || e.area === area) && (!linkId || e.linkId === linkId));

  const facets = { 1: 0, 2: 0, 3: 0, 4: 0 };
  base.forEach(e => { if (facets[e.level] != null) facets[e.level]++; });

  const rows = (levels.length ? base.filter(e => levels.includes(e.level)) : base)
    .slice()
    .sort((a, b) => b.startTs - a.startTs);
  const now = Date.now();
  return {
    total: rows.length,
    facets,
    page, pageSize,
    rows: rows.slice((page - 1) * pageSize, page * pageSize).map(e => ({
      id: e.id,
      deviceId: e.deviceId,
      label: e.label,
      area: e.area,
      linkId: e.linkId,
      level: e.level,
      value: e.value,
      startTs: e.startTs,
      endTs: e.endTs,
      ongoing: !!e.ongoing,
      durationMs: Math.max(0, (e.ongoing ? now : e.endTs) - e.startTs)
    }))
  };
}

// 近 N 时间内的异常次数按厂区聚合（离线不计入「异常」）
function countByArea(startTs, endTs) {
  const out = {};
  events.forEach(e => {
    if (e.level < 1 || e.level > 3) return;
    if (e.startTs < startTs || e.startTs > endTs) return;
    out[e.area] = (out[e.area] || 0) + 1;
  });
  return out;
}

module.exports = { init, close, observe, query, countByArea };
