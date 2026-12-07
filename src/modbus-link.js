/**
 * 串口服务器采集内核（Modbus-TCP 网关模式 / RTU over TCP 透传）
 *
 * 协议模式（链路配置 protocol）：
 *   'tcp'（默认，推荐大型厂区）：请求使用标准 Modbus-TCP（MBAP）帧，
 *        网关负责对串口侧做 RTU 组帧与 CRC；
 *        响应按 MBAP 严格校验，同时兼容个别网关回 RTU 帧（会校验 CRC）。
 *   'rtu'：请求为 Modbus-RTU + CRC16（透传模式），响应必须为 RTU 帧并校验 CRC。
 *
 * 寄存器（产品说明书，均为十六进制地址）：
 *   0x1000-0x1001 温度 float32 / 0x1002-0x1003 湿度 float32 / 0x1004-0x1005 静电压 kV float32
 *   0x1006-0x1007 传感器原始值 float32 / 0x1008 报警等级 uint16，大端
 *
 * 轮询模型：一条链路 = 一个 TCP 连接（串口半双工，一问一答）；
 *   每个 interval 内顺序读完该链路所有从站，再从轮次起点计时等待；
 *   多条链路各自独立并行，由主进程错峰启动（opts.startDelay）。
 *
 * 事件契约（与主进程约定，勿随意变更）：
 *   data   {deviceId,label,linkId,host,port,slave,value,raw,temperature,humidity,online:true}
 *   offline{deviceId,label,linkId,host,port,slave,ts}
 *   status {linkId,connected,msg}
 *   notice {linkId,level:'warn'|'info'|'link',msg}
 *   error  {linkId,msg}
 */
'use strict';

const net = require('net');
const { EventEmitter } = require('events');

// 寄存器地址（十六进制 0x1000 起，共 9 个）
const READ_START_REG   = 0x1000; // 手册为十六进制 0x1000（=4096 十进制），不是十进制 1000
const READ_REG_COUNT   = 9;      // 0x1000~0x1008
const FUNC_READ_INPUT  = 0x04;   // 功能码 04：读输入寄存器
const OFFLINE_AFTER_FAILS = 3;   // 连续失败次数达到后判离线
const MAX_RX_BUF       = 4096;   // 接收缓冲上限，防止垃圾数据膨胀

// ---------- 帧工具 ----------
function modbusCrc16(buf) {
  let crc = 0xFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) ? ((crc >> 1) ^ 0xA001) : (crc >> 1);
    }
  }
  return crc;
}

// 标准 Modbus-TCP（MBAP）请求：事务号 协议号0 长度6 单元 功能码 起始 数量
function buildTcpReadFrame(tid, slave, startReg, count) {
  const buf = Buffer.alloc(12);
  buf.writeUInt16BE(tid & 0xFFFF, 0);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt16BE(6, 4);
  buf.writeUInt8(slave & 0xFF, 6);
  buf.writeUInt8(FUNC_READ_INPUT, 7);
  buf.writeUInt16BE(startReg, 8);
  buf.writeUInt16BE(count, 10);
  return buf;
}

// Modbus-RTU 请求：单元 功能码 起始 数量 + CRC16(低字节在前)
function buildRtuReadFrame(slave, startReg, count) {
  const body = Buffer.alloc(6);
  body.writeUInt8(slave & 0xFF, 0);
  body.writeUInt8(FUNC_READ_INPUT, 1);
  body.writeUInt16BE(startReg, 2);
  body.writeUInt16BE(count, 4);
  const crc = modbusCrc16(body);
  return Buffer.concat([body, Buffer.from([crc & 0xFF, (crc >> 8) & 0xFF])]);
}

// float32 大端大端解析（2 个寄存器 = 4 字节）
function parseFloat32BE(regs, offset) {
  const b = Buffer.alloc(4);
  b.writeUInt16BE(regs[offset], 0);
  b.writeUInt16BE(regs[offset + 1], 2);
  return b.readFloatBE(0);
}

function exceptionText(code) {
  const map = { 1: '非法功能码', 2: '非法数据地址', 3: '非法数据值', 4: '设备故障' };
  return `${map[code] || '未知'} (code=${code})`;
}

// ---------- 真实链路 ----------
class ModbusTcpLink extends EventEmitter {
  constructor(opts) {
    super();
    this.linkId = opts.linkId;
    this.host = opts.host;
    this.port = opts.port;
    this.slaves = opts.slaves || [];
    this.protocol = opts.protocol === 'tcp' ? 'tcp' : 'rtu';
    // interval = 一轮（读完该链路全部从站后）的间隔
    this.interval = Math.max(500, Number(opts.interval) || 1000);
    // 串口往返通常 0.5~2s，超时下限 2000ms，默认 3000ms
    const cfgTimeout = Number(opts.timeout);
    this.timeout = Math.max(2000, Number.isFinite(cfgTimeout) && cfgTimeout > 0 ? cfgTimeout : 3000);
    const cfgRetries = Number(opts.retries);
    this.retries = Number.isFinite(cfgRetries) ? Math.max(0, cfgRetries) : 1;
    // 多链路错峰启动延迟（由主进程按链路序号下发）
    this.startDelay = Math.max(0, Number(opts.startDelay) || 0);

    this.socket = null;
    this.connected = false;
    this._stopped = true;
    this._pending = null;            // 同一时刻只允许一个在途请求
    this._rxBuf = Buffer.alloc(0);
    this._tid = 1;
    this._failCounts = new Map();    // deviceId -> 连续失败次数
    this._offlineReported = new Set(); // 已广播离线的 deviceId
    this._linkOfflineOnce = false;   // 链路断开时只广播一次
    this._backoffIdx = 0;
    this._sleepTimer = null;
    this._sleepResolve = null;
    this._statsTimer = null;

    // 统计
    this.totalRequests = 0;
    this.totalSuccess = 0;
    this.totalErrors = 0;
  }

  start() {
    if (!this._stopped) return;
    this._stopped = false;
    this._pollPromise = this._loop();
    this._statsTimer = setInterval(() => {
      const total = this.totalSuccess + this.totalErrors;
      if (total > 0) {
        const rate = Math.round(this.totalSuccess / total * 100);
        console.log(`[Link ${this.linkId}] 协议=${this.protocol} 从站${this.slaves.length}个 · 成功率${rate}% (${this.totalSuccess}/${total})`);
      }
    }, 30000);
    if (this._statsTimer.unref) this._statsTimer.unref();
  }

  stop() {
    this._stopped = true;
    this._rejectPending('采集已停止');
    this._closeSocket();
    if (this._sleepTimer) { clearTimeout(this._sleepTimer); this._sleepTimer = null; }
    if (this._sleepResolve) { const r = this._sleepResolve; this._sleepResolve = null; r(); }
    if (this._statsTimer) { clearInterval(this._statsTimer); this._statsTimer = null; }
    this._failCounts.clear();
    this._offlineReported.clear();
    this._linkOfflineOnce = false;
  }

  // ---------- 主循环：连接 → 轮询 → 断线退避重连 ----------
  async _loop() {
    if (this.startDelay > 0) await this._sleep(this.startDelay);
    while (!this._stopped) {
      try {
        await this._connect();
        this._backoffIdx = 0;
        await this._pollRound();
        if (!this._stopped && !this.connected) {
          await this._sleep(2000);   // 轮询中发现断线，稍等再重连
        }
      } catch (e) {
        if (this._stopped) break;
        const msg = (e && e.message) || String(e);
        this._markAllOffline(msg);
        const base = Math.min(30000, 1000 * Math.pow(2, this._backoffIdx));
        const delay = base + Math.floor(Math.random() * 500);   // 退避 + 抖动，避免多链路同时重连
        this._backoffIdx = Math.min(this._backoffIdx + 1, 5);
        this.emit('notice', { linkId: this.linkId, level: 'link', msg: `链路异常：${msg}，${Math.round(delay / 1000)}s 后重连` });
        await this._sleep(delay);
      }
    }
  }

  _sleep(ms) {
    return new Promise(resolve => {
      this._sleepResolve = resolve;
      this._sleepTimer = setTimeout(() => {
        this._sleepTimer = null;
        this._sleepResolve = null;
        resolve();
      }, ms);
    });
  }

  _connect() {
    return new Promise((resolve, reject) => {
      if (this._stopped) return reject(new Error('已停止'));
      this.emit('status', { linkId: this.linkId, connected: false, msg: `连接中 ${this.host}:${this.port}...` });
      const sock = net.createConnection({ host: this.host, port: this.port });
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { sock.removeAllListeners(); sock.destroy(); } catch (e) {}
        reject(err);
      };
      sock.setTimeout(Math.max(3000, this.timeout));
      sock.once('connect', () => {
        if (settled) return;
        settled = true;
        sock.setTimeout(0);
        this.socket = sock;
        this.connected = true;
        this._rxBuf = Buffer.alloc(0);
        this._linkOfflineOnce = false;
        sock.on('data', chunk => { if (this.socket !== sock) return; this._onData(chunk); });
        sock.on('error', err => {
          if (this.socket !== sock) return;
          this.emit('error', { linkId: this.linkId, msg: '链路错误：' + err.message });
        });
        sock.on('close', () => {
          if (this.socket !== sock) return;
          this.connected = false;
          this.socket = null;
          this._rejectPending('TCP 连接断开');
          this.emit('status', { linkId: this.linkId, connected: false, msg: '连接断开' });
        });
        console.log(`[Link ${this.linkId}] ✅ 已连接 ${this.host}:${this.port}（${this.protocol} 模式）`);
        this.emit('status', { linkId: this.linkId, connected: true, msg: '已连接' });
        resolve();
      });
      sock.once('error', fail);
      sock.once('timeout', () => fail(new Error('TCP 连接超时')));
    });
  }

  _closeSocket() {
    if (this.socket) {
      try { this.socket.removeAllListeners(); this.socket.destroy(); } catch (e) {}
      this.socket = null;
    }
    this.connected = false;
  }

  _rejectPending(reason) {
    if (!this._pending) return;
    const p = this._pending;
    this._pending = null;
    clearTimeout(p.timer);
    try { p.reject(new Error(reason)); } catch (e) {}
  }

  // 链路级离线：断开时所有从站置离线（只广播一次）
  _markAllOffline(reason) {
    if (this._linkOfflineOnce) return;
    this._linkOfflineOnce = true;
    for (const s of this.slaves) {
      this._offlineReported.add(s.deviceId);
      this.emit('offline', {
        deviceId: s.deviceId, label: s.label || s.deviceId,
        linkId: this.linkId, host: this.host, port: this.port, slave: s.slave,
        ts: Date.now()
      });
    }
  }

  // ---------- 一轮：顺序读完所有从站，再按轮间隔等待 ----------
  async _pollRound() {
    while (!this._stopped && this.connected) {
      const t0 = Date.now();
      for (const s of this.slaves) {
        if (this._stopped || !this.connected) return;
        let ok = false;
        let lastErr = null;
        for (let i = 0; i <= this.retries && !ok; i++) {
          if (this._stopped || !this.connected) return;
          try {
            const regs = await this._request(s.slave);
            if (!this.connected) return;
            const r = this._parseRegisters(regs);
            this.totalSuccess++;
            this._failCounts.set(s.deviceId, 0);
            if (this._offlineReported.has(s.deviceId)) {
              this._offlineReported.delete(s.deviceId);
              this.emit('notice', { linkId: this.linkId, level: 'info', msg: `${s.label || s.deviceId}(从站${s.slave}) 已恢复` });
            }
            this.emit('data', {
              deviceId: s.deviceId,
              label: s.label || s.deviceId,
              linkId: this.linkId,
              host: this.host,
              port: this.port,
              slave: s.slave,
              value: r.voltage,
              raw: r.raw,
              temperature: r.temp,
              humidity: r.humidity,
              online: true
            });
            ok = true;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!ok && !this._stopped && this.connected) {
          this.totalErrors++;
          const n = (this._failCounts.get(s.deviceId) || 0) + 1;
          this._failCounts.set(s.deviceId, n);
          this.emit('notice', {
            linkId: this.linkId, level: 'warn',
            msg: `从站${s.slave}(${s.label || s.deviceId}) 读取失败(${n}/${OFFLINE_AFTER_FAILS}): ${lastErr ? lastErr.message : '无响应'}`
          });
          if (n >= OFFLINE_AFTER_FAILS && !this._offlineReported.has(s.deviceId)) {
            this._offlineReported.add(s.deviceId);
            this.emit('offline', {
              deviceId: s.deviceId, label: s.label || s.deviceId,
              linkId: this.linkId, host: this.host, port: this.port, slave: s.slave,
              ts: Date.now()
            });
          }
        }
      }
      if (this._stopped || !this.connected) return;
      const wait = this.interval - (Date.now() - t0);
      if (wait > 0) await this._sleep(wait);
    }
  }

  _parseRegisters(regs) {
    if (!Array.isArray(regs) || regs.length < READ_REG_COUNT) {
      throw new Error(`寄存器数量不足：期望${READ_REG_COUNT}，实际${Array.isArray(regs) ? regs.length : 0}`);
    }
    return {
      temp: parseFloat32BE(regs, 0),
      humidity: parseFloat32BE(regs, 2),
      voltage: parseFloat32BE(regs, 4),
      raw: parseFloat32BE(regs, 6),
      alarm: regs[8]
    };
  }

  // ---------- 单次请求（串行，一问一答） ----------
  _request(slave) {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.socket.writable) return reject(new Error('TCP 未连接'));
      const tid = (this._tid++) & 0xFFFF;
      const count = READ_REG_COUNT;
      const frame = this.protocol === 'rtu'
        ? buildRtuReadFrame(slave, READ_START_REG, count)
        : buildTcpReadFrame(tid, slave, READ_START_REG, count);

      this._rxBuf = Buffer.alloc(0);   // 丢弃上一次超时后的迟到残帧
      this.totalRequests++;

      const timer = setTimeout(() => {
        if (this._pending && this._pending.tid === tid) {
          this._pending = null;
          this._rxBuf = Buffer.alloc(0);
          reject(new Error(`响应超时(${this.timeout}ms)`));
        }
      }, this.timeout);

      this._pending = { tid, slave, fc: FUNC_READ_INPUT, count, resolve, reject, timer };

      this.socket.write(frame, err => {
        if (!err) return;
        if (this._pending && this._pending.tid === tid) {
          clearTimeout(timer);
          this._pending = null;
          reject(err);
        }
      });
    });
  }

  // ---------- 接收缓冲：拆包/粘包 + MBAP/RTU 双格式 ----------
  _onData(chunk) {
    this._rxBuf = Buffer.concat([this._rxBuf, chunk]);
    if (this._rxBuf.length > MAX_RX_BUF) { this._rxBuf = Buffer.alloc(0); return; }

    for (;;) {
      if (!this._pending) { this._rxBuf = Buffer.alloc(0); return; }
      const p = this._pending;
      const buf = this._rxBuf;
      if (buf.length < 2) return;

      // 1) Modbus-TCP（MBAP）：协议号必须为 0
      if (buf.length >= 7 && buf.readUInt16BE(2) === 0) {
        const len = buf.readUInt16BE(4);
        if (len < 2 || len > 260) { this._rxBuf = buf.slice(1); continue; }   // 失步，逐字节重同步
        const total = 6 + len;
        if (buf.length < total) return;   // 未收全
        const frame = buf.slice(0, total);
        this._rxBuf = buf.slice(total);
        if (frame.readUInt16BE(0) !== p.tid) continue;   // 迟到的旧事务，丢弃
        this._finish(frame, 'mbap');
        return;
      }

      // 2) RTU over TCP：单元 + 功能码(+0x80) + 字节数 + 数据 + CRC16
      if (buf.length >= 3) {
        const fc = buf[1];
        if (fc !== p.fc && fc !== (p.fc | 0x80)) { this._rxBuf = buf.slice(1); continue; }
        if (fc & 0x80) {
          if (buf.length < 5) return;
          const frame = buf.slice(0, 5);
          this._rxBuf = buf.slice(5);
          this._finish(frame, 'rtu');
          return;
        }
        const byteCount = buf[2];
        if (byteCount < 1 || byteCount > 250) { this._rxBuf = buf.slice(1); continue; }
        const total = 3 + byteCount + 2;   // 含 CRC
        if (buf.length < total) return;
        const frame = buf.slice(0, total);
        this._rxBuf = buf.slice(total);
        this._finish(frame, 'rtu');
        return;
      }
      return;
    }
  }

  _finish(frame, kind) {
    const p = this._pending;
    if (!p) return;
    clearTimeout(p.timer);
    this._pending = null;
    try {
      p.resolve(kind === 'mbap' ? this._parseMbap(frame, p) : this._parseRtu(frame, p));
    } catch (e) {
      p.reject(e);
    }
  }

  _parseMbap(frame, p) {
    const unit = frame.readUInt8(6);
    const fc = frame.readUInt8(7);
    if (fc & 0x80) throw new Error(`Modbus异常: ${exceptionText(frame.readUInt8(8))}`);
    if (unit !== p.slave) throw new Error(`从站地址不匹配(期望${p.slave} 收到${unit})`);
    const byteCount = frame.readUInt8(8);
    if (frame.length < 9 + byteCount) {
      throw new Error(`响应长度不足：期望${9 + byteCount}，实际${frame.length}`);
    }
    const regs = [];
    for (let i = 0; i < byteCount; i += 2) regs.push(frame.readUInt16BE(9 + i));
    return regs;
  }

  _parseRtu(frame, p) {
    const unit = frame[0];
    const fc = frame[1];
    if (fc & 0x80) throw new Error(`Modbus异常: ${exceptionText(frame[2])}`);
    if (unit !== p.slave) throw new Error(`从站地址不匹配(期望${p.slave} 收到${unit})`);
    if (frame.length >= 5) {
      const body = frame.slice(0, frame.length - 2);
      const gotCrc = frame[frame.length - 2] | (frame[frame.length - 1] << 8);
      if (modbusCrc16(body) !== gotCrc) throw new Error('CRC 校验失败');
    }
    const byteCount = frame[2];
    if (frame.length < 3 + byteCount) throw new Error('响应帧数据不完整');
    const regs = [];
    for (let i = 0; i < byteCount; i += 2) regs.push(frame.readUInt16BE(3 + i));
    return regs;
  }
}

// ---------- 模拟链路（无硬件时用于演示） ----------
class MockLink extends EventEmitter {
  constructor(opts) {
    super();
    this.linkId = opts.linkId;
    this.host = opts.host;
    this.port = opts.port;
    this.slaves = opts.slaves || [];
    this.interval = opts.interval || 1000;

    this.timer = null;
    this.running = false;
    this.connected = false;
    this.trend = new Map();
  }

  start() {
    this.running = true;
    this.connected = true;   // 模拟模式下链路视为在线，保证链路弹窗/状态灯正常显示
    this.emit('status', { linkId: this.linkId, connected: true, msg: '模拟模式' });

    this.slaves.forEach(s => {
      this.trend.set(s.deviceId, {
        base: s.mockBase != null ? s.mockBase : (Math.random() - 0.5) * 600,
        amplitude: s.mockAmp != null ? s.mockAmp : 200 + Math.random() * 500,
        phase: Math.random() * Math.PI * 2,
        drift: 0
      });
    });

    this._tick();
  }

  stop() {
    this.running = false;
    this.connected = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  _tick() {
    if (!this.running) return;
    this.timer = setTimeout(() => this._tick(), this.interval);

    const now = Date.now() / 1000;

    this.slaves.forEach(s => {
      const t = this.trend.get(s.deviceId);
      if (!t) return;

      // 离线演示点位：只发 offline 事件，不产生实时数据
      if (s.mockOffline) {
        this.emit('offline', {
          deviceId: s.deviceId, label: s.label || s.deviceId,
          linkId: this.linkId, host: this.host, port: this.port, slave: s.slave,
          ts: Date.now()
        });
        return;
      }

      const wave = Math.sin(now * 0.3 + t.phase) * t.amplitude;
      const noise = (Math.random() - 0.5) * 200;
      const spike = Math.random() < 0.05 ? (Math.random() - 0.3) * 2000 : 0;
      const drift = t.drift;

      let voltage = t.base + wave + noise + spike + drift;
      voltage = Math.max(-3000, Math.min(3000, voltage));

      t.drift += (Math.random() - 0.5) * 10;
      t.drift = Math.max(-200, Math.min(200, t.drift));

      this.emit('data', {
        deviceId: s.deviceId,
        label: s.label || s.deviceId,
        linkId: this.linkId,
        host: this.host,
        port: this.port,
        slave: s.slave,
        value: voltage / 1000,
        raw: Math.round(1500 + Math.random() * 1500),
        temperature: Math.round((25 + Math.random() * 5) * 10) / 10,
        humidity: Math.round((50 + Math.random() * 10) * 10) / 10,
        online: true
      });
    });
  }
}

module.exports = { ModbusTcpLink, MockLink, buildRtuReadFrame, buildTcpReadFrame, modbusCrc16 };
