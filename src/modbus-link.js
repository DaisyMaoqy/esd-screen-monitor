/**
 * Modbus-TCP 链路：多条串口服务器并行，每条链路内多从站轮询
 * 
 * 协议：标准 Modbus-TCP
 * 寄存器地址（来自产品说明书）：
 *   1000-1001  温度      float32 (℃)
 *   1002-1003  湿度      float32 (%)
 *   1004-1005  静电压    float32 (kV)  ← 页面核心值
 *   1006-1007  传感器值  float32 (原始输出)
 *   1008       报警状态  uint16  (0正常 1一级 2二级 3三级)
 * 
 * 功能码：04 读输入寄存器（RO，只读）
 * 字节序：大端大端（高字节在前、高字在前）
 */
'use strict';

const net = require('net');
const EventEmitter = require('events');

// 寄存器地址常量（DEC 十进制）
const REG_TEMP_START   = 1000;   // 温度 2个寄存器
const REG_HUM_START    = 1002;   // 湿度 2个寄存器
const REG_VOLT_START   = 1004;   // 静电压 2个寄存器
const REG_RAW_START    = 1006;   // 传感器原始值 2个寄存器
const REG_ALARM        = 1008;   // 报警状态 1个寄存器

// 一次读 1000~1008，共 9 个寄存器
const READ_START_REG   = REG_TEMP_START;
const READ_REG_COUNT   = 9;

// 连续读取失败达到该次数后判定从站离线（恢复数据后自动回到在线）
const OFFLINE_AFTER_FAILS = 3;

// float32 大端大端解析（2个寄存器 = 4字节）
function parseFloat32BE(buf, offset) {
  // buf 是寄存器值数组，[offset] 是高字，[offset+1] 是低字
  const b = Buffer.alloc(4);
  b.writeUInt16BE(buf[offset], 0);       // 高字放前两字节
  b.writeUInt16BE(buf[offset + 1], 2);   // 低字放后两字节
  return b.readFloatBE(0);
}

class ModbusTcpLink extends EventEmitter {
  constructor(opts) {
    super();
    this.linkId = opts.linkId;
    this.host = opts.host;
    this.port = opts.port;
    this.slaves = opts.slaves || [];
    this.interval = opts.interval || 1000;
    this.timeout = opts.timeout || 1500;
    // 重试次数：首次失败后额外重试的次数（0 = 不重试）
    this.retries = Number.isFinite(opts.retries) ? Math.max(0, opts.retries) : 0;
    
    this.socket = null;
    this.failCounts = new Map();   // deviceId -> 连续读取失败次数
    this._allOffline = false;      // 链路断开时是否已广播过离线（避免重复）
    this._stopped = false;         // stop() 后禁止重连/继续轮询
    this.connected = false;
    this.pollIdx = 0;
    this.timer = null;
    this.reconnectTimer = null;
    this.transactionId = 1;
    this._pendingRequest = null;
    
    // 统计
    this.totalRequests = 0;
    this.totalSuccess = 0;
    this.totalErrors = 0;
    this._statusCheckTimer = null;
  }
  
  start() {
    this._stopped = false;
    this._connect();
    // 定期打印状态
    this._statusCheckTimer = setInterval(() => {
      const ok = this.totalSuccess, err = this.totalErrors;
      if (ok + err > 0) {
        const rate = Math.round(ok / (ok + err) * 100);
        console.log(`[Link ${this.linkId}] 从站${this.slaves.length}个 · 成功率${rate}% (${ok}/${ok+err})`);
      }
    }, 30000);
  }
  
  stop() {
    this._stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this._statusCheckTimer) { clearInterval(this._statusCheckTimer); this._statusCheckTimer = null; }
    if (this.socket) { try { this.socket.removeAllListeners(); this.socket.destroy(); } catch (e) {} this.socket = null; }
    this.connected = false;
    this.failCounts.clear();
    this._allOffline = false;
  }

  // 链路断开/超时：把该链路所有从站置为离线（只广播一次）
  _markAllOffline() {
    if (this._allOffline) return;
    this._allOffline = true;
    for (const s of this.slaves) {
      this.emit('offline', {
        deviceId: s.deviceId, label: s.label || s.deviceId,
        linkId: this.linkId, host: this.host, port: this.port, slave: s.slave,
        ts: Date.now()
      });
    }
  }
  
  _connect() {
    this.emit('status', { linkId: this.linkId, connected: false, msg: `连接中 ${this.host}:${this.port}...` });
    this.socket = net.createConnection({ host: this.host, port: this.port });
    
    this.socket.setTimeout(this.timeout);
    
    this.socket.once('connect', () => {
      this.connected = true;
      this._allOffline = false;
      console.log(`[Link ${this.linkId}] ✅ 已连接 ${this.host}:${this.port}`);
      this.emit('status', { linkId: this.linkId, connected: true, msg: '已连接' });
      this._scheduleNext();
    });
    
    this.socket.on('data', (data) => this._handleResponse(data));
    
    this.socket.on('timeout', () => {
      this.emit('notice', { linkId: this.linkId, level: 'warn', msg: '超时 (timeout)' });
      this._markAllOffline();
      this._reconnect();
    });
    
    this.socket.on('error', (err) => {
      this.emit('error', { linkId: this.linkId, msg: err.message });
      this._markAllOffline();
      this._reconnect();
    });
    
    this.socket.on('close', () => {
      if (this.connected) {
        this.connected = false;
        this.emit('status', { linkId: this.linkId, connected: false, msg: '连接断开' });
      }
      this._markAllOffline();
      this._reconnect();
    });
  }
  
  _reconnect() {
    if (this._stopped || this.reconnectTimer) return;
    this.connected = false;
    this.emit('status', { linkId: this.linkId, connected: false, msg: '重连中...' });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // 先摘掉旧 socket 的监听再销毁，避免它迟到的 close/error 再冒出一批 offline 事件，
      // 导致恢复链路时离线列表“清空后又闪现旧离线点位”
      if (this.socket) { try { this.socket.removeAllListeners(); this.socket.destroy(); } catch (e) {} this.socket = null; }
      this._connect();
    }, 2000);
  }
  
  _scheduleNext() {
    if (this._stopped || !this.connected) return;
    this.timer = setTimeout(() => this._pollNext(), this.interval);
  }
  
  _pollNext() {
    if (!this.connected || !this.socket) { this._scheduleNext(); return; }
    if (this.slaves.length === 0) { this._scheduleNext(); return; }
    
    const slave = this.slaves[this.pollIdx % this.slaves.length];
    this.pollIdx++;
    
    this._readAllRegisters(slave).then(result => {
      this.totalSuccess++;
      this.failCounts.set(slave.deviceId, 0);   // 成功即清零，离线后自动回在线
      this.emit('data', {
        deviceId: slave.deviceId,
        label: slave.label || slave.deviceId,
        linkId: this.linkId,
        host: this.host,
        port: this.port,
        slave: slave.slave,
        value: result.voltage,       // kV（直接用寄存器1004的现成值）
        raw: result.raw,             // 传感器原始值
        temperature: result.temp,    // ℃
        humidity: result.humidity,   // %
        online: true
      });
    }).catch(err => {
      this.totalErrors++;
      const fails = (this.failCounts.get(slave.deviceId) || 0) + 1;
      this.failCounts.set(slave.deviceId, fails);
      this.emit('notice', { 
        linkId: this.linkId, 
        level: 'warn', 
        msg: `从站${slave.slave}(${slave.label}) 读取失败(${fails}/${OFFLINE_AFTER_FAILS}): ${err.message}` 
      });
      // 连续失败达到阈值：置离线（只广播一次，恢复数据后自动回在线）
      if (fails === OFFLINE_AFTER_FAILS) {
        this.emit('offline', {
          deviceId: slave.deviceId, label: slave.label || slave.deviceId,
          linkId: this.linkId, host: this.host, port: this.port, slave: slave.slave,
          ts: Date.now()
        });
      }
    });
    
    this._scheduleNext();
  }
  
  /**
   * 一次读取所有有效寄存器（1000~1008），解析出温度/湿度/电压/原始值/报警
   * 
   * ⚠️ 如果你的设备只支持功能码 03（不支持 04），把 _sendRead 里的 0x04 改成 0x03
   *    功能码 03 = 读保持寄存器 RW
   *    功能码 04 = 读输入寄存器 RO（本安防爆传感器标准用法）
   */
  _readAllRegisters(slave) {
    const attempts = Math.max(0, this.retries) + 1;
    const attempt = (n) => this._sendRead(slave.slave, READ_START_REG, READ_REG_COUNT).then(regs => {
      // regs 是 [reg1000, reg1001, reg1002, reg1003, reg1004, reg1005, reg1006, reg1007, reg1008]
      return {
        // 温度：寄存器 1000-1001 (float32)
        temp: parseFloat32BE(regs, 0),
        
        // 湿度：寄存器 1002-1003 (float32)
        humidity: parseFloat32BE(regs, 2),
        
        // 静电压：寄存器 1004-1005 (float32, kV)  ← 页面核心值
        voltage: parseFloat32BE(regs, 4),
        
        // 传感器原始值：寄存器 1006-1007 (float32)
        raw: parseFloat32BE(regs, 6),
        
        // 报警状态：寄存器 1008 (uint16)
        alarm: regs[8]
      };
    }).catch(err => {
      if (n + 1 < attempts) {
        // 间隔 50ms 后再试，避免异常时连续冲击设备
        return new Promise(r => setTimeout(r, 50)).then(() => attempt(n + 1));
      }
      throw err;
    });
    return attempt(0);
  }
  
  /**
   * 发送 Modbus-TCP 请求
   * 功能码默认 04（读输入寄存器），如果设备不支持可临时改成 03
   */
  _sendRead(slaveAddr, startReg, count) {
    return new Promise((resolve, reject) => {
      const tid = (this.transactionId++) & 0xFFFF;
      const buf = Buffer.alloc(12);
      buf.writeUInt16BE(tid, 0);          // Transaction ID
      buf.writeUInt16BE(0, 2);            // Protocol ID (Modbus-TCP = 0)
      buf.writeUInt16BE(6, 4);            // Length (UnitID + FC + StartReg + Count = 6 bytes)
      buf.writeUInt8(slaveAddr, 6);       // Unit ID (从站地址)
      buf.writeUInt8(0x04, 7);            // ⚠️ Function Code 04 = 读输入寄存器
                                          //    如设备不认，临时改成 0x03 再试
      buf.writeUInt16BE(startReg, 8);     // 起始寄存器地址 (DEC)
      buf.writeUInt16BE(count, 10);       // 读取数量（寄存器个数）
      
      this._pendingRequest = { 
        resolve, reject, tid, 
        timeout: setTimeout(() => {
          if (this._pendingRequest && this._pendingRequest.tid === tid) {
            this._pendingRequest = null;
            reject(new Error('请求超时'));
          }
        }, this.timeout)
      };
      
      this.totalRequests++;
      
      try { 
        this.socket.write(buf); 
      } catch (e) { 
        this._pendingRequest = null;
        reject(e); 
      }
    });
  }
  
  _handleResponse(data) {
    if (!this._pendingRequest) return;
    
    if (data.length < 9) return;
    
    const tid = data.readUInt16BE(0);
    if (tid !== this._pendingRequest.tid) return;
    
    clearTimeout(this._pendingRequest.timeout);
    const req = this._pendingRequest;
    this._pendingRequest = null;
    
    const unitId = data.readUInt8(6);
    const fc = data.readUInt8(7);
    
    // 异常响应检查：FC 最高位为 1 表示异常
    if (fc & 0x80) {
      const exceptionCode = data.readUInt8(8);
      const codeMap = {
        1: '非法功能码', 2: '非法数据地址', 3: '非法数据值',
        4: '设备故障'
      };
      rejectSafely(req, new Error(`Modbus异常: ${codeMap[exceptionCode] || '未知'} (code=${exceptionCode})`));
      return;
    }
    
    const byteCount = data.readUInt8(8);
    if (data.length < 9 + byteCount) {
      rejectSafely(req, new Error(`响应长度不足：期望${9 + byteCount}，实际${data.length}`));
      return;
    }
    
    // 解析寄存器值数组（大端）
    const regs = [];
    for (let i = 0; i < byteCount; i += 2) {
      regs.push(data.readUInt16BE(9 + i));
    }
    
    req.resolve(regs);
  }
}

function rejectSafely(req, err) {
  try { req.reject(err); } catch (e) {}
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

module.exports = { ModbusTcpLink, MockLink };
