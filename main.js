/**
 * 静电监控大屏监测工具 - Electron 主进程
 * 
 * 职责：
 *   1. 管理多路串口服务器链路（Modbus-TCP）
 *   2. 数据判级 + SQLite 持久化（支持3年+存储）
 *   3. 定时聚合统计（分钟/小时/天）
 *   4. 主窗口（大屏）+ 悬浮球窗口
 *   5. IPC：前端请求历史数据、配置、启停采集
 */
'use strict';

const { app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { ModbusTcpLink, MockLink } = require('./src/modbus-link');
const { gradeByVoltage, normalizeLevels, THRESHOLDS, LEVEL_NAMES, LEVEL_COLORS } = require('./src/esd-rules');
const db = require('./src/database');
const eventLog = require('./src/event-log');

// 简单崩溃日志（写到项目 logs/）
const LOG_PATH = path.join(__dirname, 'logs', 'crash.log');
try { fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true }); } catch(e) {}
process.on('uncaughtException', (err) => {
  const msg = `[uncaughtException] ${err && err.stack ? err.stack : err}`;
  try { fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${msg}\n`); } catch(e){}
  console.error(msg);
});
process.on('unhandledRejection', (err) => {
  const msg = `[unhandledRejection] ${err && err.stack ? err.stack : err}`;
  try { fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${msg}\n`); } catch(e){}
  console.error(msg);
});

let win = null;          // 大屏主窗口
let floatWin = null;     // 悬浮球窗口
let tray = null;
let quitting = false;

const links = new Map();      // linkId -> link 实例
const devices = new Map();    // deviceId -> 最新状态快照
const linkStats = new Map();  // linkId -> { lastDataTs, lastError }
let config = null;
let collecting = false;

// 数据库批量写入缓冲
let writeBuffer = [];
let writeTimer = null;
const WRITE_INTERVAL = 1000;   // 每秒批量写一次
const WRITE_BATCH_MAX = 500;  // 最多攒 500 条就强制写

// 渲染推送节流
let renderTimer = null;
let dirty = false;

// 悬浮球尺寸
const FLOAT_W = 280;
let floatDipH = 200;

// ---------- 路径工具 ----------
function dataRoot() {
  return app.isPackaged ? app.getPath('userData') : app.getAppPath();
}
function configPath() {
  return path.join(dataRoot(), 'ESD-CONFIG', 'screen-config.json');
}
function defaultDbDir() {
  return path.join(dataRoot(), 'ESD-DB');
}
function dbDir() {
  // 用户在存储概览中选择的绝对路径；空值使用默认 ESD-DB
  return config && config.storagePath ? config.storagePath : defaultDbDir();
}
function pad(n, len) { return String(n).padStart(len || 2, '0'); }

// ============================================================
//  默认配置（首次启动用这个）
//  ⚠️ 接真实硬件时请改这里：
//     1. mock 改成 false     ← 关闭模拟数据，启用真实设备
//     2. host 改成串口服务器的 IP   ← 先 ping 通再填
//     3. slaves 里填每个传感器的从站地址和点位名
//
//  完整接入指南见：同目录下 README-硬件接入.md
//  或看下方 "配置清单" 注释块
// ============================================================
const DEFAULT_CONFIG = {
  // 全局报警阈值（所有传感器共用，可单独覆盖）
  // 单位：V   量程：±3000V
  globalLevels: { level1: 500, level2: 1000, level3: 1500 },
  beep: true,          // 三级报警时蜂鸣提示
  storagePath: '',     // 自定义数据目录（绝对路径），空值使用默认 ESD-DB

  // 厂区映射：点位名称前缀 → 厂区显示名（按顺序取第一个命中的前缀）
  // 点位名称按「厂区名-设备名」命名，如 BY-ESD01
  areas: [
    { prefix: 'BY-',    name: 'BY' },
    { prefix: 'CELL-',  name: 'CELL' },
    { prefix: 'ARRAY-', name: 'ARRAY' },
    { prefix: 'CF-',    name: 'CF' },
    { prefix: 'PV-',    name: 'PV' },
    { prefix: 'DET-',   name: 'DET' },
    { prefix: 'TEST-',  name: 'TEST' },
    { prefix: 'RSC-',   name: 'RSC' }
  ],

  // ---------- 链路列表 ----------
  // 每个"串口服务器"算一条 link
  // 一条 link 下面可以挂多个传感器（RS485 总线）
  links: [
    // ========== 链路 1：主车间 ==========
    {
      linkId: 'L1',                    // 链路唯一编号（随便写，别重复）
      host: '192.168.1.174',           // ⚠️ 串口服务器的 IP 地址
      port: 4001,                      // 串口服务器的 Modbus-TCP 端口（通常是 4001）
      interval: 1000,                  // 轮询间隔（毫秒），1000 = 每秒一次
      timeout: 1000,                   // 超时时间，读设备多久没响应就放弃
      retries: 1,                      // 超时后重试几次
      mock: true,                      // ⚠️⚠️⚠️ 改成 false 才会连真实设备！
                                       //    true  = 模拟模式（无硬件也能演示）
                                       //    false = 真实采集模式

      // ---- 这条链路上挂了哪些传感器 ----
      // slave  = 传感器的从站地址（传感器拨码开关/配置软件里看）
      // deviceId = 内部唯一标识（别重复，建议 ESD-01、ESD-02...）
      // label  = 现场点位名字（显示在大屏上）
      slaves: [
        { slave: 1,  deviceId: 'ESD-01', label: 'BY-ESD01' },
        { slave: 2,  deviceId: 'ESD-02', label: 'BY-ESD02' },
        { slave: 3,  deviceId: 'ESD-03', label: 'CELL-AITE0300' },
        { slave: 4,  deviceId: 'ESD-04', label: 'CELL-AITE1500', mockBase: 600,  mockAmp: 250 },
        { slave: 5,  deviceId: 'ESD-05', label: 'ARRAY-AITE0300' },
        { slave: 6,  deviceId: 'ESD-06', label: 'ARRAY-AITE1500' },
        { slave: 7,  deviceId: 'ESD-07', label: 'CF-AITE3000',   mockBase: 1200, mockAmp: 400 },
        { slave: 8,  deviceId: 'ESD-08', label: 'CF-ESD02' },
        { slave: 9,  deviceId: 'ESD-09', label: 'PV-ESD01' },
        { slave: 10, deviceId: 'ESD-10', label: 'PV-ESD02' },
        { slave: 11, deviceId: 'ESD-11', label: 'DET-ESD01' },
        { slave: 12, deviceId: 'ESD-12', label: 'DET-ESD02',    mockBase: 700,  mockAmp: 250 }
      ]
    },

    // ========== 链路 2：包装车间（可选） ==========
    // 如果只有一个串口服务器，把这段整个删掉就行
    {
      linkId: 'L2',
      host: '192.168.1.175',
      port: 4001,
      interval: 1000, timeout: 1000, retries: 1,
      mock: true,                      // ⚠️ 同样改成 false
      slaves: [
        { slave: 1, deviceId: 'ESD-13', label: 'TEST-ESD01' },
        { slave: 2, deviceId: 'ESD-14', label: 'TEST-ESD02' },
        { slave: 3, deviceId: 'ESD-15', label: 'RSC-ESD01',     mockBase: 2600, mockAmp: 500 },
        { slave: 4, deviceId: 'ESD-16', label: 'RSC-ESD02' },
        { slave: 5, deviceId: 'ESD-17', label: 'BY-ESD03' },
        { slave: 6, deviceId: 'ESD-18', label: 'CELL-AITE2000' },
        { slave: 7, deviceId: 'ESD-19', label: 'ARRAY-AITE2000' },
        { slave: 8, deviceId: 'ESD-20', label: 'CF-ESD03' },
        { slave: 9, deviceId: 'ESD-21', label: 'PV-ESD03' },
        { slave: 10, deviceId: 'ESD-22', label: 'DET-ESD03', mockOffline: true },
        { slave: 11, deviceId: 'ESD-23', label: 'TEST-ESD03' },
        { slave: 12, deviceId: 'ESD-24', label: 'RSC-ESD03' }
      ]
    }
  ]

  // ============================================================
  //  配置清单（照着填）
  //  ┌──────────┬────────────────────────────┬──────────────────────┐
  //  │ 要填的   │ 从哪里找                    │ 示例                 │
  //  ├──────────┼────────────────────────────┼──────────────────────┤
  //  │ host IP  │ 1. ping 通的那个地址        │ 192.168.1.174        │
  //  │          │ 2. 串口服务器说明书         │                      │
  //  │          │ 3. MEMS采集软件连接参数     │                      │
  //  ├──────────┼────────────────────────────┼──────────────────────┤
  //  │ port     │ 串口服务器默认值，一般 4001  │ 4001                 │
  //  ├──────────┼────────────────────────────┼──────────────────────┤
  //  │ slave    │ 传感器本体拨码开关/        │ 1 / 2 / 3 ...        │
  //  │ 从站地址 │ MEMS软件里看设备列表       │ （范围 1-247）       │
  //  ├──────────┼────────────────────────────┼──────────────────────┤
  //  │ label    │ 客户给的点位名称清单 /     │ CELL-AITE0300        │
  //  │ 点位名称 │ 现场标识牌                 │ （显示在大屏上）      │
  //  ├──────────┼────────────────────────────┼──────────────────────┤
  //  │ mock     │ true  = 演示模式（推荐先   │ false  ← 接硬件时改  │
  //  │ 模拟开关 │          开这个调试界面）   │                      │
  //  └──────────┴────────────────────────────┴──────────────────────┘
  //
  //  接不上时的排查清单（按顺序查）：
  //  1. 电脑网线插好了吗？能 ping 通 host IP 吗？
  //  2. mock 有没有改成 false？（大概率是这个忘了改）
  //  3. MEMS 采集软件能不能连上同一个 IP:端口？
  //  4. 从站地址对不对？传感器拨码开关再确认一下
  //  5. 电源接了吗？传感器底部的 9V 灯亮不亮？
  //  6. RS485 的 A/B 线接反了吗？（换一下试试）
  //  7. 还是不行 → 用 MEMS 软件确认每个从站的地址，填到这里
  // ============================================================
};

function allSlaves(cfg) {
  const out = [];
  for (const l of (cfg.links || [])) {
    for (const s of (l.slaves || [])) {
      out.push({
        deviceId: s.deviceId, label: s.label || s.deviceId,
        linkId: l.linkId, host: l.host, port: l.port, slave: s.slave,
        levels: s.levels || null
      });
    }
  }
  return out;
}

// 厂区映射清洗：前缀唯一、非空；名称为空时用前缀（去掉末尾的 -）兜底
function normalizeAreas(list) {
  const src = Array.isArray(list) ? list : DEFAULT_CONFIG.areas;
  const out = [], seen = new Set();
  src.forEach(a => {
    const prefix = String((a && a.prefix) || '').trim().slice(0, 16);
    if (!prefix || seen.has(prefix)) return;
    seen.add(prefix);
    const name = String((a && a.name) || '').trim().slice(0, 16) || prefix.replace(/-+$/, '');
    out.push({ prefix, name });
  });
  return out.length ? out : DEFAULT_CONFIG.areas.map(a => ({ ...a }));
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const cfg = {
    globalLevels: normalizeLevels(src.globalLevels, THRESHOLDS),
    beep: typeof src.beep === 'boolean' ? src.beep : true,
    buzzer: {
      enabled: typeof (src.buzzer && src.buzzer.enabled) === 'boolean' ? src.buzzer.enabled : true,
      lv1: typeof (src.buzzer && src.buzzer.lv1) === 'boolean' ? src.buzzer.lv1 : true,
      lv2: typeof (src.buzzer && src.buzzer.lv2) === 'boolean' ? src.buzzer.lv2 : true,
      lv3: typeof (src.buzzer && src.buzzer.lv3) === 'boolean' ? src.buzzer.lv3 : true
    },
    storagePath: typeof src.storagePath === 'string' && path.isAbsolute(src.storagePath.trim())
      ? path.normalize(src.storagePath.trim()) : '',
    areas: normalizeAreas(src.areas),
    links: []
  };
  const linksIn = Array.isArray(src.links) && src.links.length ? src.links : DEFAULT_CONFIG.links;
  const seen = new Set();
  
  linksIn.forEach((l, li) => {
    const linkId = String(l.linkId || ('L' + (li + 1)));
    const slaves = Array.isArray(l.slaves) ? l.slaves : [];
    const cleanSlaves = [];
    slaves.forEach((s, si) => {
      let slaveId = parseInt(s.slave, 10);
      if (!Number.isFinite(slaveId) || slaveId < 1 || slaveId > 247) slaveId = si + 1;
      let deviceId = String(s.deviceId || `${linkId}-${slaveId}`);
      if (seen.has(deviceId)) deviceId = deviceId + '_' + Date.now().toString(36) + si;
      seen.add(deviceId);
      
      const item = { slave: slaveId, deviceId, label: String(s.label || deviceId) };
      if (s.levels && typeof s.levels === 'object') item.levels = normalizeLevels(s.levels, cfg.globalLevels);
      cleanSlaves.push(item);
    });
    cfg.links.push({
      linkId, host: String(l.host || '127.0.0.1'),
      port: Math.min(65535, Math.max(1, parseInt(l.port, 10) || 4001)),
      interval: Math.max(200, parseInt(l.interval, 10) || 1000),
      // 与运行时下限一致：串口服务器单次往返常接近 1s，低于 2000ms 会误判超时
      timeout: Math.min(60000, Math.max(2000, parseInt(l.timeout, 10) || 3000)),
      retries: Math.max(0, parseInt(l.retries, 10) || 1),
      // 协议模式：rtu = 标准 Modbus-RTU 透传（默认，本批硬件即为该模式）；
      //           tcp = Modbus-TCP 网关模式（MBAP 组帧，网关负责串口侧 CRC）
      protocol: l.protocol === 'tcp' ? 'tcp' : 'rtu',
      mock: !!l.mock,
      enabled: typeof l.enabled === 'boolean' ? l.enabled : true,
      slaves: cleanSlaves
    });
  });
  return cfg;
}

// ---------- IPC 入参校验（渲染层不可信，主进程统一兜底） ----------
const MAX_QUERY_POINTS = 20000;   // 单次历史查询返回上限
const MAX_RANGE_DAYS = 400;       // 单次查询时间跨度上限

function toInt(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
}

// 配置硬校验：只拦截会导致数据异常的错误，不做静默修正，返回错误列表（空数组表示通过）
function validateConfig(raw) {
  const errors = [];
  const src = raw && typeof raw === 'object' ? raw : null;
  if (!src) return ['配置内容为空'];
  if (!Array.isArray(src.links) || !src.links.length) {
    errors.push('至少保留一条链路');
  } else {
    // 用链路自身的 linkId（如 L5）而不是数组下标编号：界面标题显示的就是 linkId，
    // 用下标会出现“提示说链路 2、实际看到的是 L5”的错位
    const devSeen = new Map();   // deviceId → 首次出现的位置描述
    const linkSeen = new Set();  // 链路标识去重
    src.links.forEach((l, li) => {
      const linkId = String((l && l.linkId) || '').trim() || `L${li + 1}`;
      const tag = `链路 ${linkId}`;
      if (linkSeen.has(linkId)) errors.push(`${tag}：链路标识重复`);
      else linkSeen.add(linkId);
      const host = String((l && l.host) || '').trim();
      if (!host) errors.push(`${tag}：地址不能为空`);
      const port = toInt(l && l.port, NaN);
      if (!(port >= 1 && port <= 65535)) errors.push(`${tag}：端口需在 1-65535`);
      const interval = toInt(l && l.interval, NaN);
      if (!(interval >= 200)) errors.push(`${tag}：采样间隔不能小于 200ms`);
      const slaves = (l && Array.isArray(l.slaves)) ? l.slaves : [];
      slaves.forEach((s, si) => {
        const sid = toInt(s && s.slave, NaN);
        const stag = `${tag} 通道 ${si + 1}${Number.isFinite(sid) ? `（从站 ${sid}）` : ''}`;
        if (!(sid >= 1 && sid <= 247)) errors.push(`${stag}：从站需在 1-247`);
        const did = String((s && s.deviceId) || '').trim();
        if (!did) errors.push(`${stag}：通道 ID 不能为空`);
        else if (devSeen.has(did)) errors.push(`${stag}：通道 ID「${did}」与「${devSeen.get(did)}」重复`);
        else devSeen.set(did, stag);
        if (!String((s && s.label) || '').trim()) errors.push(`${stag}：点位名称不能为空`);
      });
    });
  }
  const seenArea = new Set();
  const areasIn = Array.isArray(src.areas) ? src.areas : [];
  areasIn.forEach((a, ai) => {
    const prefix = String((a && a.prefix) || '').trim();
    if (!prefix) errors.push(`厂区 ${ai + 1}：编码不能为空`);
    else if (seenArea.has(prefix)) errors.push(`厂区编码「${prefix}」重复`);
    else seenArea.add(prefix);
  });
  return errors;
}

function normDeviceId(v) {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, 128) : null;
}

function normRange(startTs, endTs) {
  let a = toInt(startTs, NaN), b = toInt(endTs, NaN);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a > b) { const t = a; a = b; b = t; }
  const maxSpan = MAX_RANGE_DAYS * 86400000;
  if (b - a > maxSpan) a = b - maxSpan;
  return [a, b];
}

function loadConfig() {
  try {
    if (fs.existsSync(configPath())) {
      return normalizeConfig(JSON.parse(fs.readFileSync(configPath(), 'utf8')));
    }
  } catch (e) { console.warn('[Config] 读取失败，使用默认:', e.message); }
  return normalizeConfig(DEFAULT_CONFIG);
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    rotateConfigBackup();
    fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
    return true;
  } catch (e) {
    sendToWindow('app-error', '保存配置失败：' + e.message);
    return false;
  }
}

// 保存前轮转备份：bak1 为最近一次、bak2/bak3 更早，最多保留 3 份
function configBackupPath(i) { return configPath() + '.bak' + i; }
function rotateConfigBackup() {
  try {
    const p = configPath();
    if (!fs.existsSync(p)) return;
    for (let i = 3; i >= 2; i--) {
      const from = configBackupPath(i - 1);
      if (fs.existsSync(from)) {
        try { fs.copyFileSync(from, configBackupPath(i)); } catch (e) {}
      }
    }
    fs.copyFileSync(p, configBackupPath(1));
  } catch (e) {
    console.warn('[Config] 备份失败:', e.message);
  }
}

// 点位 → 厂区名（与渲染层同口径：按配置顺序取第一个命中的前缀，未命中归「其他」）
function areaNameOf(label) {
  const lbl = String(label || '');
  for (const a of (config.areas || [])) {
    if (lbl.startsWith(a.prefix)) return a.name || a.prefix;
  }
  return '其他';
}

function levelsFor(deviceId) {  for (const l of config.links) {
    for (const s of l.slaves) {
      if (s.deviceId === deviceId && s.levels) return s.levels;
    }
  }
  return config.globalLevels;
}

// ---------- 数据处理 ----------
function handleData(d) {
  const lv = levelsFor(d.deviceId);
  const g = gradeByVoltage((d.value || 0) * 1000, lv);  // d.value 为 kV，阈值为 V，统一换算成 V 再判级
  linkStats.set(d.linkId, Object.assign(linkStats.get(d.linkId) || {}, { lastDataTs: Date.now() }));
  const prev = devices.get(d.deviceId);
  
  const snap = Object.assign({}, d, {
    grade: g.level, gradeName: g.levelName, color: g.color, levels: lv,
    gradeChanged: !prev || g.level !== prev.grade,
    prevLevel: prev ? prev.grade : 0,
    ts: Date.now()
  });
  devices.set(d.deviceId, snap);
  
  // 加入写缓冲
  writeBuffer.push({
    device_id: d.deviceId,
    timestamp: snap.ts,
    date_str: formatDate(new Date(snap.ts)),
    value: Math.round((d.value || 0) * 1000) / 1000,  // kV 存储（原始格式）
    raw: d.raw,
    temperature: d.temperature,
    humidity: d.humidity,
    grade: g.level,
    link_id: d.linkId,
    slave: d.slave,
    level1: lv.level1,
    level2: lv.level2,
    level3: lv.level3
  });
  
  // 更新聚合（实时）
  try {
    db.updateAggregates(d.deviceId, snap.ts, snap.value, g.level);
  } catch (e) {}
  
  // 更新设备元数据
  try {
    db.upsertDeviceMeta({
      device_id: d.deviceId,
      label: d.label,
      link_id: d.linkId,
      slave: d.slave,
      level1: lv.level1, level2: lv.level2, level3: lv.level3
    });
  } catch (e) {}
  
  dirty = true;
}

function formatDate(d) {
  return `${d.getFullYear()}/${pad(d.getMonth()+1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 批量写缓冲 → SQLite
function flushBuffer(force) {
  if (!writeBuffer.length) return;
  if (!force && writeBuffer.length < WRITE_BATCH_MAX) return;
  
  const batch = writeBuffer.splice(0, writeBuffer.length);
  try {
    db.insertRaw(batch);
  } catch (e) {
    console.error('[DB] 写入失败:', e.message);
  }
}

function handleOffline(d) {
  const prev = devices.get(d.deviceId) || {};
  // 置离线时清掉实时值，避免大屏/详情继续显示最后一次成功的旧数据
  devices.set(d.deviceId, Object.assign({}, prev, d, {
    online: false, value: null, temperature: null, humidity: null, grade: prev.grade || 0,
    waiting: false
  }));
  dirty = true;
}

// ---------- 渲染推送 ----------
function flushRender() {
  if (!dirty) return;
  dirty = false;
  
  // 构造快照
  // 停用链路的点位仍在大屏与离线表里展示，但按“离线”上报（waiting:false），
  // 否则没有设备实例会被当成“尚未读到”而长期停留在“正在连接点位”
  const enabledLinks = new Set(config.links.filter(l => l.enabled).map(l => l.linkId));
  const snapshot = allSlaves(config).map(meta => {
    const st = devices.get(meta.deviceId);
    const on = enabledLinks.has(meta.linkId);
    if(st && on) return st;
    if(st) return Object.assign({}, st, {
      online: false, value: null, temperature: null, humidity: null, waiting: false
    });
    return {
      deviceId: meta.deviceId, label: meta.label,
      linkId: meta.linkId, host: meta.host, port: meta.port, slave: meta.slave,
      value: null, temperature: null, humidity: null, raw: null,
      grade: 0, gradeName: '', color: '#3a4a5a', online: false, waiting: on
    };
  });
  
  const linkList = config.links.map(l => {
    const link = links.get(l.linkId);
    const lst = linkStats.get(l.linkId) || {};
    return { linkId: l.linkId, host: l.host, port: l.port, mock: l.mock,
             connected: link ? link.connected : false,
             lastDataTs: lst.lastDataTs || null,
             lastError: lst.lastError || '', lastErrorTs: lst.lastErrorTs || null,
             slaves: l.slaves.map(s => {
               const st = devices.get(s.deviceId);
               return { slave: s.slave, label: s.label || s.deviceId, deviceId: s.deviceId,
                        ok: !!(st && st.online) };
             }) };
  });
  
  // 统计
  const online = snapshot.filter(d => d.online);
  const alarm = online.filter(d => d.grade >= 1);
  let worst = 0, worstDev = null;
  online.forEach(d => { if (d.grade > worst) { worst = d.grade; worstDev = d; } });
  
  const pushData = {
    devices: snapshot,
    links: linkList,
    stats: {
      total: snapshot.length,
      online: online.length,
      offline: snapshot.filter(d => !d.online && !d.waiting).length,   // 尚未读到过的点位不算离线，避免重启链路时闪出一堆“离线”
      alarm: alarm.length,
      worstLevel: worst,
      worstLabel: worstDev ? worstDev.label : '',
      worstValue: worstDev ? worstDev.value : null,
      pendingAlarm: alarm.filter(d => d.grade >= 3).length,
      // 近 1 小时各厂区累计异常次数（右列排行），来自事件表
      rank: eventLog.countByArea(Date.now() - 3600 * 1000, Date.now())
    },
    ts: Date.now()
  };

  // 异常事件：按状态跃迁写入事件表（报警记录与厂区排行的数据来源）
  const nowTs = Date.now();
  snapshot.forEach(d => {
    const level = d.online ? (d.grade || 0) : (d.waiting ? null : 4);
    eventLog.observe(d.deviceId,
      { label: d.label || d.deviceId, area: areaNameOf(d.label), linkId: d.linkId },
      level, d.value, d.ts || nowTs);
  });
  
  sendToWindow('screen-data', pushData);
  pushFloat(pushData);
  
  // 复位升级标志
  for (const [, st] of devices) if (st.gradeChanged) st.gradeChanged = false;
}

// ---------- 采集启停 ----------
function startAll(cfg) {
  stopAll();
  config = cfg || config;
  devices.clear();
  writeBuffer = [];
  collecting = true;
  
  saveConfig();
  sendToWindow('collect-state', { collecting: true });
  
  let activeIdx = 0;
  config.links.forEach((l) => {
    // 未启用的链路跳过，不建实例也不占链路序号
    if(!l.enabled){ console.log(`[Link ${l.linkId}] 已停用，跳过采集`); return; }
    const LinkCls = l.mock ? MockLink : ModbusTcpLink;
    const link = new LinkCls({
      linkId: l.linkId, host: l.host, port: l.port,
      slaves: l.slaves.map(s => ({ slave: s.slave, deviceId: s.deviceId, label: s.label, mockBase: s.mockBase, mockAmp: s.mockAmp, mockOffline: s.mockOffline })),
      interval: l.interval, timeout: l.timeout, retries: l.retries,
      protocol: l.protocol,
      startDelay: l.mock ? 0 : activeIdx * 100   // 多链路错峰启动，避免同时冲击网关
    });
    link.on('data', handleData);
    link.on('offline', handleOffline);
    link.on('status', (st) => {
      dirty = true;
      // 链路（重新）连上后，该链路点位在首次读回前标记为“等待中”，
      // 避免离线列表闪现上一轮的离线点位；读到数据后 handleData 会覆盖该标记
      if (st && st.connected) {
        const ids = new Set((l.slaves || []).map(s => s.deviceId));
        for (const [id, state] of devices) {
          if (ids.has(id)) devices.set(id, Object.assign({}, state, { waiting: true }));
        }
      }
    });
    link.on('error', e => {
      console.error('[Link]', e);
      linkStats.set(l.linkId, Object.assign(linkStats.get(l.linkId) || {}, { lastError: (e && e.message) || String(e) }));
    });
    link.on('notice', n => {
      console.warn('[Link]', n);
      // 记录“最近错误”，供链路弹窗排查；info 级（恢复）不算错误
      if (n && (n.level === 'warn' || n.level === 'link') && n.msg) {
        linkStats.set(l.linkId, Object.assign(linkStats.get(l.linkId) || {}, {
          lastError: n.msg, lastErrorTs: Date.now()
        }));
      }
    });
    link.start();
    links.set(l.linkId, link);
    if(!l.mock) activeIdx++;   // 只真实链路占错峰序号
  });
  
  if (renderTimer) clearInterval(renderTimer);
  renderTimer = setInterval(flushRender, 500);
  if (writeTimer) clearInterval(writeTimer);
  writeTimer = setInterval(() => flushBuffer(false), WRITE_INTERVAL);
  
  flushRender();
}

function stopAll() {
  collecting = false;
  for (const [, link] of links) { try { link.stop(); } catch (e) {} }
  links.clear();
  
  if (renderTimer) { clearInterval(renderTimer); renderTimer = null; }
  if (writeTimer) { clearInterval(writeTimer); writeTimer = null; }
  
  flushBuffer(true);
  
  sendToWindow('collect-state', { collecting: false });
}

// ---------- 窗口管理 ----------
function sendToWindow(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// 以 125% 缩放下的三栏布局宽度为基准，高 DPI 时按比例缩略，保证主界面与悬浮窗观感一致
const UI_BASE_W = 1536;
function uiZoom() {
  const wa = screen.getPrimaryDisplay().workAreaSize;
  return Math.min(1, wa.width / UI_BASE_W);
}

function createMainWindow() {
  const display = screen.getPrimaryDisplay();
  const wa = display.workAreaSize;
  const zoom = uiZoom();
  win = new BrowserWindow({
    width: wa.width, height: wa.height,
    minWidth: 800, minHeight: 450,
    title: '静电监控大屏监测系统',
    backgroundColor: '#020713',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'out', 'screen.html'));
  // 必须每次都显式设置：Chromium 会按来源记住上次 zoom，
  // 若只在 zoom<1 时设置，曾在 200% 用过的机器回到 125%/100% 会被残留的小比例缩小
  win.webContents.on('did-finish-load', () => {
    if (win && !win.isDestroyed()) win.webContents.setZoomFactor(zoom);
  });
  win.on('closed', () => { win = null; });
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });

  // F12 / Ctrl+Shift+I 开关 DevTools（独立窗口，不挤占大屏）
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools();
      else win.webContents.openDevTools({ mode: 'detach' });
      event.preventDefault();
    }
  });

  // 页面内脚本错误打到主进程控制台（便于排查白屏/不绘图）
  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    if (level >= 2) console.warn('[Renderer]', message, `(${sourceId}:${line})`);
  });
}

function showMainWindow() {
  if (!win || win.isDestroyed()) createMainWindow();
  else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}

// ---------- 悬浮球 ----------
function createFloatWin() {
  if (floatWin && !floatWin.isDestroyed()) { floatWin.show(); return; }
  
  const display = screen.getPrimaryDisplay();
  const z = uiZoom();                       // 与主界面同一缩放基准，观感保持一致
  const dipW = Math.max(80, Math.round(FLOAT_W * z));
  const dipH = Math.max(60, Math.round(floatDipH * z));
  
  const area = display.workArea;
  const margin = Math.max(8, Math.round(24 * z));
  
  floatWin = new BrowserWindow({
    x: area.x + area.width - dipW - margin,
    y: area.y + area.height - dipH - margin,
    width: dipW, height: dipH,
    frame: false, transparent: true, alwaysOnTop: true,
    resizable: false, skipTaskbar: true, hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'src', 'float-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  
  floatWin.setAlwaysOnTop(true, 'screen-saver');
  floatWin.loadFile(path.join(__dirname, 'out', 'float.html'));
  floatWin.webContents.setZoomFactor(z);
  floatWin.setIgnoreMouseEvents(true, { forward: true });
  
  floatWin.webContents.on('did-finish-load', () => {
    if (floatWin && !floatWin.isDestroyed()) {
      floatWin.webContents.setZoomFactor(z);
      floatWin.webContents.send('float-config', {
        globalLevels: config.globalLevels,
        beep: config.beep,
        levels: LEVEL_COLORS,
        names: LEVEL_NAMES
      });
    }
  });
  
  floatWin.on('closed', () => {
    floatWin = null;
    if (!quitting && (!win || win.isDestroyed() || !win.isVisible())) quitApp();
  });
}

function pushFloat(data) {
  if (!floatWin || floatWin.isDestroyed()) return;
  floatWin.webContents.send('float-data', data);
}

// 悬浮球拖拽
let floatDrag = null;
ipcMain.on('float-drag-start', () => {
  if (!floatWin || floatWin.isDestroyed()) return;
  const [x, y] = floatWin.getPosition();
  const p = screen.getCursorScreenPoint();
  floatDrag = { x, y, cx: p.x, cy: p.y };
});
ipcMain.on('float-drag-tick', () => {
  if (!floatWin || floatWin.isDestroyed() || !floatDrag) return;
  const p = screen.getCursorScreenPoint();
  const [x, y] = floatWin.getPosition();
  floatWin.setPosition(floatDrag.x + (p.x - floatDrag.cx), floatDrag.y + (p.y - floatDrag.cy));
});
ipcMain.on('float-drag-end', () => { floatDrag = null; });
ipcMain.on('float-ignore', (e, ignore) => {
  if (floatWin && !floatWin.isDestroyed()) floatWin.setIgnoreMouseEvents(!!ignore, { forward: true });
});
ipcMain.on('float-close', () => {
  if (!win || win.isDestroyed() || !win.isVisible()) quitApp();
  else if (floatWin && !floatWin.isDestroyed()) floatWin.hide();
});
ipcMain.on('float-resize', (e, cssH) => {
  if (!floatWin || floatWin.isDestroyed()) return;
  const z = uiZoom();
  const h = Math.max(80, Math.min(600, Math.round(Number(cssH) || 0)));
  const dipH = Math.max(60, Math.round(h * z));
  const b = floatWin.getBounds();
  const area = screen.getPrimaryDisplay().workArea;
  floatDipH = h;
  // 以底边为锚点向上扩展，并保证整窗不超出工作区
  let y = Math.round(b.y + b.height - dipH);
  y = Math.max(area.y, Math.min(y, area.y + area.height - dipH));
  floatWin.setBounds({ x: b.x, y, width: b.width, height: dipH });
});
ipcMain.on('float-open-main', showMainWindow);
ipcMain.on('float-context-menu', () => {
  if (!floatWin || floatWin.isDestroyed()) return;
  Menu.buildFromTemplate([
    { label: '显示主界面', click: showMainWindow },
    { type: 'separator' },
    { label: '关闭悬浮球', click: () => { if(floatWin && !floatWin.isDestroyed()) floatWin.hide(); } },
    { type: 'separator' },
    { label: '退出程序', click: quitApp }
  ]).popup({ window: floatWin });
});

// ---------- 托盘 ----------
function createTray() {
  if (tray) return;
  app.getFileIcon(process.execPath, { size: 'small' }).then(icon => {
    if (quitting) return;
    tray = new Tray(icon);
    tray.setToolTip('静电监控大屏监测系统');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: showMainWindow },
      { type: 'separator' },
      { label: '悬浮球', click: () => { if (floatWin && !floatWin.isDestroyed()) floatWin.show(); else createFloatWin(); } },
      { type: 'separator' },
      { label: '退出程序', click: quitApp }
    ]));
    tray.on('click', showMainWindow);
  }).catch(() => {});
}

// ---------- 退出 ----------
function quitApp() {
  if (quitting) return;
  quitting = true;
  stopAll();
  flushBuffer(true);
  db.close();
  if (tray) { tray.destroy(); tray = null; }
  if (floatWin && !floatWin.isDestroyed()) floatWin.close();
  if (win && !win.isDestroyed()) win.close();
  app.quit();
}

// ---------- IPC 路由 ----------
ipcMain.handle('get-config', () => config);

// 恢复上一次保存前的配置：当前配置会先自动备份，因此可来回切换
ipcMain.handle('restore-config-backup', () => {
  for (let i = 1; i <= 3; i++) {
    const p = configBackupPath(i);
    if (!fs.existsSync(p)) continue;
    try {
      const next = normalizeConfig(JSON.parse(fs.readFileSync(p, 'utf8')));
      const time = fs.statSync(p).mtimeMs;
      rotateConfigBackup();
      config = next;
      fs.mkdirSync(path.dirname(configPath()), { recursive: true });
      fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
      sendToWindow('config', config);
      if (collecting) startAll(config);
      return { ok: true, time, from: i };
    } catch (e) {
      return { ok: false, msg: '备份文件损坏：' + e.message };
    }
  }
  return { ok: false, msg: '没有可用的配置备份' };
});

// 测试连接：直接用界面上当前填写的值探测，无需先保存配置
//   stage=tcp    → 只验证 IP:端口 是否可达
//   stage=modbus → 再用首从站真实读一次 1000~1008，返回电压/温湿度
ipcMain.handle('test-link', (e, opts) => {
  const host = String((opts && opts.host) || '').trim();
  const port = parseInt(opts && opts.port, 10);
  const timeout = Math.max(500, Math.min(5000, parseInt(opts && opts.timeout, 10) || 3000));
  const slave = parseInt(opts && opts.slave, 10);
  if (!host || !(port > 0 && port <= 65535)) return { ok: false, stage: 'tcp', msg: 'IP 或端口无效' };
  if (opts && opts.mock) return { ok: true, stage: 'mock', msg: '模拟模式，不连接硬件' };

  return new Promise(resolve => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = r => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (err) {}
      resolve(r);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => {
      // 没有有效从站地址时，TCP 通了就算成功
      if (!(slave >= 1 && slave <= 247)) {
        finish({ ok: true, stage: 'tcp', msg: `TCP 可达 ${host}:${port}` });
        return;
      }
      sock.destroy();
      // 复用真实链路类，读一次首从站寄存器
      const link = new ModbusTcpLink({
        linkId: '__test__', host, port, interval: 50, timeout, retries: 0,
        protocol: (opts && opts.protocol) === 'tcp' ? 'tcp' : 'rtu',
        slaves: [{ slave, deviceId: '__test__', label: '测试点位' }]
      });
      const fail = msg => { clearTimeout(guard); link.stop(); finish({ ok: false, stage: 'modbus', msg }); };
      const guard = setTimeout(() => fail('Modbus 读取超时'), timeout + 2000);
      link.once('data', d => {
        clearTimeout(guard); link.stop();
        finish({ ok: true, stage: 'modbus', value: d.value, temperature: d.temperature, humidity: d.humidity, raw: d.raw });
      });
      link.on('notice', n => fail((n && n.msg) || 'Modbus 读取失败'));
      link.once('error', err => fail('连接异常: ' + ((err && err.message) || err)));
      link.start();
    });
    sock.once('timeout', () => finish({ ok: false, stage: 'tcp', msg: 'TCP 连接超时' }));
    sock.once('error', err => finish({ ok: false, stage: 'tcp', msg: 'TCP 连接失败: ' + (err.message || err) }));
  });
});
ipcMain.handle('get-storage-info', () => Object.assign({}, db.getStorageInfo(), { configuredDbPath: dbDir() }));
ipcMain.handle('clear-db', () => db.clearAll());
ipcMain.handle('open-db-folder', () => {
  // 修改路径后、重启前，仍打开当前数据库正在使用的目录
  const info = db.getStorageInfo();
  const dir = info.dbPath || dbDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  require('electron').shell.openPath(dir);
});
ipcMain.handle('choose-db-folder', async () => {
  const result = await require('electron').dialog.showOpenDialog(win, {
    title: '选择静电数据存储目录',
    defaultPath: dbDir(),
    buttonLabel: '选择此目录',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  const dir = path.normalize(result.filePaths[0]);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (e) {
    return { ok: false, msg: '目录不可写：' + e.message };
  }
  const previous = config.storagePath || '';
  config.storagePath = dir;
  if (!saveConfig()) {
    config.storagePath = previous;
    return { ok: false, msg: '配置保存失败' };
  }
  sendToWindow('config', config);
  return { ok: true, path: dir, restartRequired: true };
});
ipcMain.handle('list-devices', () => {
  // 从配置 + 数据库中合并设备列表
  const fromConfig = allSlaves(config).map(m => ({
    device_id: m.deviceId, label: m.label,
    link_id: m.linkId, slave: m.slave
  }));
  try {
    const fromDb = db.listDevices();
    // 按 deviceId 合并，以配置的 label 为准
    const map = new Map();
    fromConfig.forEach(d => map.set(d.device_id, d));
    fromDb.forEach(d => {
      if (!map.has(d.device_id)) map.set(d.device_id, d);
    });
    return Array.from(map.values());
  } catch (e) { return fromConfig; }
});

ipcMain.handle('set-config', (e, cfg) => {
  const errors = validateConfig(cfg);
  if (errors.length) return { ok: false, error: errors[0], errors };
  const next = normalizeConfig(cfg);
  const linksChanged = JSON.stringify((config && config.links) || []) !== JSON.stringify(next.links);
  config = next;
  saveConfig();
  sendToWindow('config', config);
  if (collecting) startAll(config);
  else if (linksChanged) {
    // 未采集时修改链路（如取消模拟模式）：清掉旧点位状态并立即推送一次快照，
    // 否则界面会继续显示上一模式的模拟数据，看起来像“点位状态没有同步”
    devices.clear();
    dirty = true;
    flushRender();
  }
  return { ok: true };
});

ipcMain.on('collect-start', () => startAll(config));
ipcMain.on('collect-stop', () => stopAll());

// 仅更新厂区映射：不影响采集链路，无需重启采集
ipcMain.handle('set-areas', (e, areas) => {
  const list = Array.isArray(areas) ? areas : [];
  if (!list.length) return { ok: false, error: '至少保留一个厂区' };
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const prefix = String((list[i] && list[i].prefix) || '').trim();
    if (!prefix) return { ok: false, error: `厂区 ${i + 1}：编码不能为空` };
    if (seen.has(prefix)) return { ok: false, error: `厂区编码「${prefix}」重复` };
    seen.add(prefix);
  }
  config.areas = normalizeAreas(list);
  saveConfig();
  sendToWindow('config', config);
  return { ok: true };
});

// 历史查询（点位详情 + 历史回放）
ipcMain.handle('query-history', (e, opts) => {
  const o = opts || {};
  const deviceId = normDeviceId(o.deviceId);
  const range = normRange(o.startTs, o.endTs);
  if (!deviceId || !range) return [];
  const limit = Math.min(MAX_QUERY_POINTS, Math.max(1, toInt(o.limit, 5000)));
  return db.queryRaw(deviceId, range[0], range[1], limit);
});

// 区间记录总数（不截断），用于提示是否被单次上限截断
ipcMain.handle('query-history-count', (e, opts) => {
  const o = opts || {};
  const deviceId = normDeviceId(o.deviceId);
  const range = normRange(o.startTs, o.endTs);
  if (!deviceId || !range) return 0;
  return db.countRange(deviceId, range[0], range[1]);
});

ipcMain.handle('query-aggregated', (e, opts) => {
  const o = opts || {};
  const deviceId = normDeviceId(o.deviceId);
  const range = normRange(o.startTs, o.endTs);
  if (!deviceId || !range) return [];
  const granularity = ['minute', 'hour', 'day'].includes(o.granularity) ? o.granularity : 'minute';
  return db.queryAggregated(deviceId, range[0], range[1], granularity);
});

ipcMain.handle('query-stats', (e, opts) => {
  const o = opts || {};
  const deviceId = normDeviceId(o.deviceId);
  if (!deviceId) return null;
  const rangeDays = Math.min(365, Math.max(1, toInt(o.rangeDays, 1)));
  return db.queryStats(deviceId, rangeDays);
});

// 报警记录（事件表）：厂区 / 链路 / 等级多选 / 时间范围 + 分页
ipcMain.handle('query-events', (e, opts) => {
  const o = opts || {};
  const empty = { total: 0, rows: [], facets: { 1: 0, 2: 0, 3: 0, 4: 0 }, page: 1, pageSize: 10 };
  const range = normRange(o.startTs, o.endTs);
  if (!range) return empty;
  return eventLog.query({
    startTs: range[0],
    endTs: range[1],
    area: String(o.area || '').slice(0, 32),
    linkId: String(o.linkId || '').slice(0, 32),
    levels: Array.isArray(o.levels) ? o.levels.slice(0, 8) : [],
    page: toInt(o.page, 1),
    pageSize: toInt(o.pageSize, 10)
  });
});

// 悬浮球控制
ipcMain.on('toggle-float', () => {
  if (floatWin && !floatWin.isDestroyed()) {
    if (floatWin.isVisible()) floatWin.hide(); else floatWin.show();
  } else createFloatWin();
});

ipcMain.on('open-external', (e, url) => {
  // 只允许 http / https，避免被注入 file:// 或自定义协议
  let target = null;
  try { target = new URL(String(url || '')); } catch (err) { target = null; }
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
    console.warn('[WARN] 拒绝打开非 http(s) 链接:', url);
    return;
  }
  require('electron').shell.openExternal(target.toString());
});

// ---------- 生命周期 ----------
// 锁拿不到也继续跑（沙箱/权限环境下锁文件可能写不出来）
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.warn('[WARN] Single instance lock not acquired, continuing anyway');
} else {
  app.on('second-instance', () => showMainWindow());
}
// 无论是否拿到锁都继续创建窗口，不 quit

app.whenReady().then(() => {
    config = loadConfig();
    // 固定深色窗口外观：浅色主题系统上默认会画白色标题栏和 1px 直角外框，与本界面不协调
    nativeTheme.themeSource = 'dark';
    
    // 初始化数据库
    try {
      db.init(dbDir());
    } catch (e) {
      console.error('[DB] 初始化失败:', e.message);
    }
    // 初始化异常事件表（报警记录 / 厂区排行）
    try {
      eventLog.init(dbDir());
    } catch (e) {
      console.error('[EVENT] 初始化失败:', e.message);
    }
    
    createMainWindow();
    createFloatWin();
    createTray();
    
    app.on('activate', () => {
      showMainWindow();
      if (!floatWin || floatWin.isDestroyed()) createFloatWin(); else floatWin.show();
    });
  });

app.on('before-quit', () => {
  quitting = true;
  stopAll();
  flushBuffer(true);
  try { eventLog.close(); } catch (e) {}
  db.close();
});
