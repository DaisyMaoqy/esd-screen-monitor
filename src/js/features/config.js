import { state } from '../core/state.js';
import { $ } from '../core/dom.js';
import { api } from '../core/api.js';
import { showToast } from '../core/toast.js';
import { playBuzzPattern, updateBuzzerBtn } from './buzzer.js';
import { drawFactoryBar } from './factory-bar.js';

export function cfgFieldLabel(el){ return el.dataset.field || '该字段'; }

// 同一 IP 下已占用的端口（以界面当前填写值为准，包含未保存的修改）
function usedPortsForHost(host, excludeId){
  return Array.from(document.querySelectorAll('#cfgLinkList .cfg-link'))
    .filter(card => card.dataset.id !== excludeId)
    .filter(card => {
      const el = card.querySelector('[data-lk="host"]');
      return el && el.value.trim() === host;
    })
    .map(card => {
      const el = card.querySelector('[data-lk="port"]');
      return el ? parseInt(el.value, 10) : NaN;
    })
    .filter(n => Number.isFinite(n) && n > 0);
}

// 该 IP 下已有端口的“下一个”，没有已用端口时从 4001 开始
function nextPortForHost(host, excludeId){
  const used = usedPortsForHost(host, excludeId);
  let port = used.length ? Math.max(...used) + 1 : 4001;
  if(port > 65535) port = 4001;
  while(used.includes(port) && port < 65535) port++;
  return port;
}

export function showCfgHint(el, msg, persistent){
  const hint = $('cfgFormHint');
  hint.textContent = msg;
  hint.dataset.field = cfgFieldLabel(el);
  hint.dataset.persistent = persistent ? '1' : '0';
  clearTimeout(state.cfgHintTimer);
  if(!persistent){
    state.cfgHintTimer = setTimeout(() => {
      el.classList.remove('cfg-warn');
      if(hint.dataset.field === cfgFieldLabel(el) && hint.dataset.persistent === '0') hint.textContent = '';
    }, 2600);
  }
}

export function clearCfgInvalid(el){
  el.classList.remove('cfg-invalid');
  const hint = $('cfgFormHint');
  if(hint && hint.dataset.field === cfgFieldLabel(el) && hint.dataset.persistent === '1') hint.textContent = '';
}

export function cfgValidationMessage(el){
  if(el.disabled) return '';
  const name = cfgFieldLabel(el), value = el.value.trim();
  if(el.dataset.required === 'true' && !value) return name + '不能为空';
  if(!value) return '';
  const maxLen = parseInt(el.getAttribute('maxlength'), 10);
  if(maxLen > 0 && Array.from(value).length > maxLen) return `${name}最长${maxLen}个字符`;
  const digits = parseInt(el.dataset.digits, 10);
  if(digits > 0 && !/^\d+$/.test(value)) return name + '只能输入整数数字';
  if(el.type === 'number' && value){
    const n = Number(value);
    if(!Number.isFinite(n)) return name + '不是有效数字';
    if(el.min !== '' && n < Number(el.min)) return `${name}不能小于${el.min}`;
    if(el.max !== '' && n > Number(el.max)) return `${name}不能大于${el.max}`;
  }
  return '';
}

export function validateCfgField(el, notify){
  const msg = cfgValidationMessage(el);
  if(msg){
    el.classList.add('cfg-invalid');
    if(notify) showCfgHint(el, msg, true);
    return false;
  }
  clearCfgInvalid(el);
  return true;
}

export function warnCfgInput(el, msg){
  el.classList.add('cfg-warn');
  showCfgHint(el, msg, false);
}

// 生成「链路 L5 通道 1（从站 1）」形式的定位描述，与主进程提示口径一致
function channelLocator(el){
  const row = el.closest('.cfg-slave');
  const card = el.closest('.cfg-link');
  const linkId = (card && card.dataset.id) || '';
  let idx = 0, slave = '';
  if(row && card){
    idx = Array.from(card.querySelectorAll('.cfg-slave')).indexOf(row) + 1;
    const sEl = row.querySelector('[data-sk="slave"]');
    if(sEl) slave = String(sEl.value || '').trim();
  }
  return `链路 ${linkId} 通道 ${idx}${slave ? `（从站 ${slave}）` : ''}`;
}

// 标出重复的通道 ID 输入框（全部冲突项一起标红），返回最后一个冲突字段与提示文案
function markDuplicateDeviceIds(){
  const map = new Map();
  document.querySelectorAll('#cfgLinkList [data-sk="deviceId"]').forEach(el => {
    const v = el.value.trim();
    if(!v) return;
    if(!map.has(v)) map.set(v, []);
    map.get(v).push(el);
  });
  let msg = '', first = null;
  map.forEach((els, v) => {
    if(els.length < 2) return;
    const origin = channelLocator(els[0]);
    const last = els[els.length - 1];
    const text = `${channelLocator(last)}：通道 ID「${v}」与「${origin}」重复`;
    els.forEach((el, i) => {
      el.classList.add('cfg-invalid');
      el.title = i === 0 ? `通道 ID「${v}」与其他链路重复` : text;
    });
    if(!first){ first = last; msg = text; }
  });
  return { msg, el: first };
}

export function validateConfigForm(){
  const fields = Array.from(document.querySelectorAll('#configModal input[data-field]:not(:disabled)'));
  for(const el of fields){
    if(!validateCfgField(el, true)){
      el.focus();
      showToast(cfgValidationMessage(el));
      return false;
    }
  }
  // 同一个 IP 下端口不能重复
  const used = new Map();
  for(const card of document.querySelectorAll('#cfgLinkList .cfg-link')){
    const hostEl = card.querySelector('[data-lk="host"]');
    const portEl = card.querySelector('[data-lk="port"]');
    if(!hostEl || !portEl) continue;
    const host = hostEl.value.trim();
    const port = parseInt(portEl.value, 10);
    if(!host || !Number.isFinite(port)) continue;
    const key = host + ':' + port;
    if(used.has(key)){
      const msg = `同一个 IP 下端口不能重复：${host}:${port} 已被 ${used.get(key)} 使用`;
      portEl.classList.add('cfg-invalid');
      portEl.focus();
      showToast(msg);
      return false;
    }
    used.set(key, card.dataset.id);
  }

  // 通道 ID 全局不可重复（重复会导致点位数据互相覆盖）：把所有冲突的输入框一起标红
  const dup = markDuplicateDeviceIds();
  if(dup.el){
    dup.el.focus();
    showToast(dup.msg);
    return false;
  }

  const groups = [{name:'全局默认',t1:$('cfgT1'),t2:$('cfgT2'),t3:$('cfgT3')}];
  document.querySelectorAll('#cfgLinkList .cfg-slave').forEach((row,i) => {
    if(row.querySelector('.indChk') && row.querySelector('.indChk').checked){
      groups.push({name:`第${i+1}行独立`,t1:row.querySelector('[data-lv="t1"]'),t2:row.querySelector('[data-lv="t2"]'),t3:row.querySelector('[data-lv="t3"]')});
    }
  });
  for(const g of groups){
    if(!(Number(g.t1.value) < Number(g.t2.value) && Number(g.t2.value) < Number(g.t3.value))){
      const msg = g.name + '报警阈值必须满足：一级 < 二级 < 三级';
      showCfgHint(g.t1, msg, true);
      g.t1.classList.add('cfg-invalid'); g.t2.classList.add('cfg-invalid'); g.t3.classList.add('cfg-invalid');
      g.t1.focus(); showToast(msg); return false;
    }
  }
  return true;
}

export async function openConfig(){
  state.cfgCurrent = await api.getConfig();
  window.currentConfig = state.cfgCurrent;
  const lv = state.cfgCurrent.globalLevels || {level1:500, level2:1000, level3:2500};
  $('cfgT1').value = lv.level1;
  $('cfgT2').value = lv.level2;
  $('cfgT3').value = lv.level3;
  const bz = state.cfgCurrent.buzzer || {enabled:true,lv1:true,lv2:true,lv3:true};
  state.buzzCfg = Object.assign({enabled:true,lv1:true,lv2:true,lv3:true}, bz);
  $('cfgBuzzEn').checked = state.buzzCfg.enabled;
  $('cfgBuzzL1').checked = state.buzzCfg.lv1;
  $('cfgBuzzL2').checked = state.buzzCfg.lv2;
  $('cfgBuzzL3').checked = state.buzzCfg.lv3;
  updateBuzzerBtn();
  renderConfigLinks(state.cfgCurrent.links || []);
  $('cfgFormHint').textContent = '';
  document.querySelectorAll('#configModal .cfg-invalid,#configModal .cfg-warn').forEach(el => el.classList.remove('cfg-invalid','cfg-warn'));
  $('configModal').classList.add('show');
}

export function closeConfig(){ $('configModal').classList.remove('show'); }

// 点位名称 = 厂区前缀 + 设备名；下拉选项来自「厂区管理」配置
function cfgAreaList(){
  return (state.cfgCurrent && state.cfgCurrent.areas) || (window.currentConfig && window.currentConfig.areas) || [];
}
function splitPointLabel(label){
  for(const a of cfgAreaList()){
    if(label && a.prefix && label.startsWith(a.prefix)) return { area: a.prefix, device: label.slice(a.prefix.length) };
  }
  return { area: '', device: label || '' };
}
function areaOptionsHtml(selected){
  // 下拉显示厂区编码（前缀去掉尾部横杠），不用厂区显示名，避免中文名影响点位命名判断
  const opts = cfgAreaList().map(a => `<option value="${a.prefix}" ${a.prefix===selected?'selected':''}>${(a.prefix||'').replace(/-+$/,'')}</option>`).join('');
  return `<option value="" ${selected?'':'selected'}>（无厂区）</option>` + opts;
}
// 界面拆成厂区下拉+设备名两个控件，存回配置前拼成完整 label
function joinPointLabel(sl){
  if(sl.labelArea === undefined && sl.labelDevice === undefined) return;
  sl.label = (sl.labelArea || '') + (sl.labelDevice || '');
  delete sl.labelArea;
  delete sl.labelDevice;
}

export function renderConfigLinks(links){
  const list = $('cfgLinkList');
  if(!links.length){ list.innerHTML = '<div style="color:#7fa8d4;text-align:center;padding:30px">暂无链路，点右上角 ＋ 添加</div>'; return; }
  const gl = (state.cfgCurrent && state.cfgCurrent.globalLevels) || {level1:500, level2:1000, level3:1500};
  list.innerHTML = links.map((l) => {
    const enabled = l.enabled !== false;  // 未设置时默认 true
    const linkCls = 'cfg-link' + (enabled ? '' : ' cfg-disabled');
    const linkBorder = enabled ? 'rgba(56,189,248,.2)' : 'rgba(95,118,145,.25)';
    const linkBg = enabled ? 'rgba(8,28,56,.3)' : 'rgba(8,18,36,.35)';
    return `
    <div class="${linkCls}" data-id="${l.linkId}"${l._new?' data-new="1"':''} style="position:relative;border:1px solid ${linkBorder};border-radius:8px;padding:12px 16px;background:${linkBg}">
      ${!enabled ? '<span style="position:absolute;top:8px;right:12px;color:#5f7691;font-size:11px;background:rgba(95,118,145,.12);border:1px solid rgba(95,118,145,.3);padding:1px 6px;border-radius:3px">已停用</span>' : ''}
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;${enabled?'':'opacity:.55'}">
        <span style="color:${enabled?'#22d3ee':'#7fa8d4'};font-weight:600">${l.linkId}</span>
        <label style="color:#a5edff;font-size:12px">IP <input data-lk="host" data-field="${l.linkId} IP地址" data-required="true" maxlength="45" title="IPv4/IPv6地址，最长45个字符" value="${l.host||''}" style="width:110px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.2);border-radius:3px;color:#a5edff;font-size:12px"></label>
        <label style="color:#a5edff;font-size:12px">端口 <input type="number" data-lk="port" data-field="${l.linkId} 端口" data-digits="5" data-required="true" title="1～65535，最多5位数字" min="1" max="65535" step="1" value="${l.port||4001}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px">间隔ms <input type="number" data-lk="interval" data-field="${l.linkId} 采集间隔" data-digits="6" data-required="true" title="200～600000ms，最多6位数字" min="200" max="600000" step="1" value="${l.interval||1000}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px">超时ms <input type="number" data-lk="timeout" data-field="${l.linkId} 超时时间" data-digits="5" data-required="true" title="2000～60000ms，最多5位数字（串口服务器单次往返常接近1秒）" min="2000" max="60000" step="1" value="${l.timeout||3000}" style="width:68px"></label>
        <label style="color:#a5edff;font-size:12px"><input type="checkbox" data-lk="mock" ${l.mock?'checked':''}> 模拟模式</label>
        <label style="color:${enabled?'#a5edff':'#7fa8d4'};font-size:12px"><input type="checkbox" data-lk="enabled" ${enabled?'checked':''}> 启用链路</label>
        <button data-action="testLink" data-id="${l.linkId}" style="display:${l.mock?'none':''};padding:3px 10px;background:rgba(34,211,238,.12);border:1px solid rgba(34,211,238,.35);border-radius:3px;color:#22d3ee;cursor:pointer;font-size:11px">测试连接</button>
        <button data-action="rmLink" data-id="${l.linkId}" style="padding:3px 10px;background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.3);border-radius:3px;color:#fb7185;cursor:pointer;font-size:11px">删除链路</button>
      </div>
      <div style="padding-left:8px;border-left:2px solid rgba(56,189,248,.12);${enabled?'':'opacity:.45'}">
        ${(l.slaves||[]).map((s,si) => `
        <div class="cfg-slave" data-idx="${si}" style="display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap">
          <span style="color:#5f7691;font-size:11px;min-width:36px">从站</span>
          <input type="number" data-sk="slave" data-field="${l.linkId} 第${si+1}行从站地址" data-digits="3" data-required="true" title="1～247，最多3位数字" min="1" max="247" step="1" value="${s.slave||1}" style="width:50px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          <span style="flex:6 1 0;min-width:140px;display:flex;align-items:center;gap:3px">
            <select data-sk="labelArea" title="点位所属厂区编码，来自「厂区管理」；选（无厂区）则点位名称不拼前缀" style="flex:2.2 1 0;min-width:74px;padding:3px 2px;background:#0a1e33;border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">${areaOptionsHtml(splitPointLabel(s.label).area)}</select>
            <span class="labelDash" style="color:#5f7691;font-size:12px;${splitPointLabel(s.label).area?'':'display:none'}">-</span>
            <input data-sk="labelDevice" data-field="${l.linkId} 第${si+1}行点位名称" data-required="true" maxlength="${32 - splitPointLabel(s.label).area.length}" title="设备名，与厂区前缀拼接成完整点位名称（如 BY-ESD01），拼接后最长32个字符" value="${splitPointLabel(s.label).device}" placeholder="设备名，如 ESD01" style="flex:3.8 1 0;min-width:60px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          </span>
          <input data-sk="deviceId" data-field="${l.linkId} 第${si+1}行通道ID" data-required="true" maxlength="32" title="通道编号，所有链路不可重复，重复会导致数据互相覆盖；建议 ESD-01 这类格式，最长32个字符" value="${s.deviceId||''}" placeholder="如 ESD-01，编号不可重复" style="flex:4 1 0;min-width:110px;padding:3px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
          <label style="color:#a5edff;font-size:11px;display:flex;align-items:center;gap:3px"><input type="checkbox" class="indChk" ${s.levels?'checked':''}> 独立阈值</label>
          <span class="lvSet" style="${s.levels?'':'display:none'};display:${s.levels?'flex':'none'};align-items:center;gap:3px">
            <input type="number" data-lv="t1" data-field="${l.linkId} 第${si+1}行一级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="一级(黄)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level1:gl.level1}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,191,36,.4);border-radius:3px;color:#fbbf24;font-size:12px">
            <input type="number" data-lv="t2" data-field="${l.linkId} 第${si+1}行二级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="二级(橙)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level2:gl.level2}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,146,60,.4);border-radius:3px;color:#fb923c;font-size:12px">
            <input type="number" data-lv="t3" data-field="${l.linkId} 第${si+1}行三级独立阈值" data-digits="4" data-required="true" ${s.levels?'':'disabled'} title="三级(红)：1～3000V，最多4位数字" min="1" max="3000" step="1" value="${s.levels?s.levels.level3:gl.level3}" style="width:56px;padding:3px 4px;background:rgba(0,30,60,.6);border:1px solid rgba(251,113,133,.4);border-radius:3px;color:#fb7185;font-size:12px">
          </span>
          <button data-action="rmSlave" data-id="${l.linkId}" data-si="${si}" title="删除此从站通道" style="padding:3px 0;background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.35);border-radius:4px;color:#fb7185;cursor:pointer;font-size:11px">删除</button>
        </div>`).join('')}
        <button data-action="addSlave" data-id="${l.linkId}" style="padding:4px 12px;background:rgba(56,189,248,.08);border:1px dashed rgba(56,189,248,.25);border-radius:3px;color:#7fa8d4;cursor:pointer;font-size:11px;margin-top:6px">＋ 添加从站通道</button>
      </div>
    </div>`;
  }).join('');

  // 厂区下拉切换：「-」分隔符显隐与设备名长度上限联动
  list.querySelectorAll('[data-sk="labelArea"]').forEach(sel => {
    sel.onchange = () => {
      const row = sel.closest('.cfg-slave');
      const dash = row && row.querySelector('.labelDash');
      const dev = row && row.querySelector('[data-sk="labelDevice"]');
      if(dash) dash.style.display = sel.value ? '' : 'none';
      if(dev) dev.maxLength = 32 - sel.value.length;
    };
  });

  // 独立阈值勾选：展开/收起三个阈值输入框
  list.querySelectorAll('.indChk').forEach(chk => {
    chk.onchange = () => {
      const lvSet = chk.closest('.cfg-slave').querySelector('.lvSet');
      lvSet.style.display = chk.checked ? 'flex' : 'none';
      lvSet.querySelectorAll('input').forEach(input => { input.disabled = !chk.checked; clearCfgInvalid(input); });
    };
  });

  // 启用/停用切换：整条链路视觉联动
  list.querySelectorAll('[data-lk="enabled"]').forEach(chk => {
    chk.onchange = () => {
      const card = chk.closest('.cfg-link');
      if(!card) return;
      const on = chk.checked;
      card.classList.toggle('cfg-disabled', !on);
      card.style.border = on ? '1px solid rgba(56,189,248,.2)' : '1px solid rgba(95,118,145,.25)';
      card.style.background = on ? 'rgba(8,28,56,.3)' : 'rgba(8,18,36,.35)';
      card.querySelectorAll(':scope > span').forEach(s => s.remove());
      if(!on){
        const tip = document.createElement('span');
        tip.style.cssText = 'position:absolute;top:8px;right:12px;color:#5f7691;font-size:11px;background:rgba(95,118,145,.12);border:1px solid rgba(95,118,145,.3);padding:1px 6px;border-radius:3px';
        tip.textContent = '已停用';
        card.appendChild(tip);
      }
      card.children[0].style.opacity = on ? 1 : 0.55;
      card.children[1].style.opacity = on ? 1 : 0.45;
    };
  });

  // 模拟模式切换：「测试连接」只在真实链路可用；「启用链路」与模拟模式无关，始终可切换
  list.querySelectorAll('[data-lk="mock"]').forEach(chk => {
    chk.onchange = () => {
      const card = chk.closest('.cfg-link');
      if(!card) return;
      const mockOn = chk.checked;
      card.querySelectorAll('[data-action="testLink"]').forEach(b => b.style.display = mockOn ? 'none' : '');
    };
  });

  // 重渲染前把界面上未保存的修改同步回内存：新增/删除从站会整卡重绘，
  // 若不先同步，链路级的停用状态、IP/端口、模拟模式等会被已保存值覆盖
  function syncLinksFromDom(){
    const listEl = $('cfgLinkList');
    if(!listEl) return;
    listEl.querySelectorAll('.cfg-link').forEach(card => {
      const link = (state.cfgCurrent.links || []).find(x => x.linkId === card.dataset.id);
      if(!link) return;
      card.querySelectorAll('[data-lk]').forEach(i => {
        link[i.dataset.lk] = i.type === 'checkbox' ? i.checked : (i.type === 'number' ? parseInt(i.value, 10) : i.value);
      });
      const oldSlaves = link.slaves || [];
      link.slaves = Array.from(card.querySelectorAll('.cfg-slave')).map(row => {
        const sl = {};
        row.querySelectorAll('[data-sk]').forEach(i => {
          sl[i.dataset.sk] = i.type === 'number' ? parseInt(i.value, 10) : i.value;
        });
        const ind = row.querySelector('.indChk');
        if(ind && ind.checked){
          const gv = k => parseInt(row.querySelector(`[data-lv="${k}"]`).value, 10);
          sl.levels = { level1: gv('t1'), level2: gv('t2'), level3: gv('t3') };
        }
        // 保留 DOM 不编辑的模拟演示字段
        const os = oldSlaves.find(o => o.deviceId === sl.deviceId && String(o.slave) === String(sl.slave));
        if(os) ['mockBase','mockAmp','mockOffline'].forEach(k => { if(os[k] != null) sl[k] = os[k]; });
        joinPointLabel(sl);
        return sl;
      });
    });
  }

  // 绑定按钮
  list.querySelectorAll('[data-action]').forEach(btn => {
    btn.onclick = () => {
      const lid = btn.dataset.id;
      syncLinksFromDom();
      const link = state.cfgCurrent.links.find(x => x.linkId === lid);
      if(!link) return;
      if(btn.dataset.action === 'addSlave'){
        link.slaves = link.slaves || [];
        link.slaves.push({slave: link.slaves.length+1, label:'', deviceId:''});
      } else if(btn.dataset.action === 'rmLink'){
        state.cfgCurrent.links = state.cfgCurrent.links.filter(x => x.linkId !== lid);
      } else if(btn.dataset.action === 'rmSlave'){
        link.slaves.splice(parseInt(btn.dataset.si),1);
      } else if(btn.dataset.action === 'testLink'){
        // 用界面上当前填写的值探测（未保存也能测）
        const row = btn.closest('.cfg-link');
        const field = k => { const el = row && row.querySelector(`[data-lk="${k}"]`); return el ? String(el.value).trim() : ''; };
        const host = field('host'), port = field('port'), timeout = field('timeout');
        const mockEl = row && row.querySelector('[data-lk="mock"]');
        const mock = !!(mockEl && mockEl.checked);
        const slaveEl = row && row.querySelector('.cfg-slave [data-sk="slave"]');
        const slave = slaveEl ? slaveEl.value : '';
        const reset = () => setTimeout(() => { btn.textContent='测试连接'; btn.disabled=false; btn.title=''; }, 2500);
        if(!host || !port){
          showToast('请先填写 IP 地址和端口');
          btn.textContent='请先填IP/端口'; btn.disabled=false; reset(); return;
        }
        if(!api.testLink){
          showToast('测试连接接口未就绪，请稍后重试');
          btn.textContent='接口未就绪'; btn.disabled=false; reset(); return;
        }
        btn.textContent='测试中...'; btn.disabled=true;
        api.testLink({ host, port, timeout, slave, mock }).then(r => {
          btn.disabled=false;
          if(r.stage === 'mock'){
            btn.textContent='模拟模式'; btn.title=r.msg || '';
          } else if(r.ok && r.stage === 'modbus'){
            const vV = (Number(r.value) * 1000);
            btn.textContent = '✓ ' + (Number.isInteger(vV) ? vV.toString() : vV.toFixed(1)) + ' V';
            btn.title = `电压 ${vV.toFixed(1)} V / 温度 ${Number(r.temperature).toFixed(1)} ℃ / 湿度 ${Number(r.humidity).toFixed(1)} %`;
          } else if(r.ok){
            btn.textContent='✓ 通达'; btn.title=r.msg || '';
          } else {
            // 失败时用红色轻提示弹出原因（测试按钮本身也会短暂显示「✗ 失败」作为兜底）
            const stageLabel = r.stage === 'modbus' ? '读数失败' : '连接失败';
            btn.textContent = '✗ ' + stageLabel;
            showToast(`测试${stageLabel}：${r.msg || '未知错误'}`);
          }
          reset();
        }).catch(err => {
          btn.disabled=false; btn.textContent='✗ 超时';
          showToast('测试连接超时：' + String(err && err.message || err || '请求超时'));
          reset();
        });
        return;
      }
      renderConfigLinks(state.cfgCurrent.links);
    };
  });

  // 新链路：填写 IP 后自动带出该 IP 下已有端口的下一个
  list.querySelectorAll('.cfg-link[data-new="1"]').forEach(card => {
    const ipEl = card.querySelector('[data-lk="host"]');
    const portEl = card.querySelector('[data-lk="port"]');
    if(!ipEl || !portEl) return;
    ipEl.addEventListener('change', () => {
      const host = ipEl.value.trim();
      if(!host) return;
      portEl.value = nextPortForHost(host, card.dataset.id);
      portEl.classList.remove('cfg-invalid');
    });
  });
}

// ---------- 厂区管理（点位名称前缀 → 厂区显示名） ----------
function areaRowHtml(a){
  return `<div class="area-row" style="display:flex;gap:6px;align-items:center">
    <input class="areaPrefix" maxlength="16" placeholder="厂区编码，如 BY-" title="厂区编码（点位名称前缀），最长16个字符" value="${a.prefix||''}" style="width:130px;padding:4px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
    <span style="color:#5f7691;font-size:11px">→</span>
    <input class="areaName" maxlength="16" placeholder="厂区显示名，如 白云厂" title="大屏柱状图上的显示名，最长16个字符" value="${a.name||''}" style="flex:1;min-width:110px;padding:4px 6px;background:rgba(0,30,60,.6);border:1px solid rgba(56,189,248,.15);border-radius:3px;color:#a5edff;font-size:12px">
    <button class="areaDel" title="删除该厂区" style="padding:3px 10px;background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.35);border-radius:4px;color:#fb7185;cursor:pointer;font-size:11px">删除</button>
  </div>`;
}

export function openAreaModal(){
  const areas = (state.cfgCurrent && state.cfgCurrent.areas && state.cfgCurrent.areas.length)
    ? state.cfgCurrent.areas
    : ((window.currentConfig && window.currentConfig.areas) || []);
  $('areaList').innerHTML = areas.map(areaRowHtml).join('');
  $('areaHint').textContent = '';
  $('areaModal').classList.add('show');
}

function closeAreaModal(){ $('areaModal').classList.remove('show'); }

async function saveAreas(){
  const rows = Array.from($('areaList').querySelectorAll('.area-row'));
  const areas = [], seen = new Set();
  for(const row of rows){
    const pEl = row.querySelector('.areaPrefix');
    const nEl = row.querySelector('.areaName');
    const prefix = pEl.value.trim(), name = nEl.value.trim();
    // 整行留空：视为未填写的占位行，保存时直接丢弃
    if(!prefix && !name) continue;
    if(!prefix || !name){
      $('areaHint').textContent = '厂区编码和厂区名称需要同时填写';
      (prefix ? nEl : pEl).focus();
      return;
    }
    if(seen.has(prefix)){
      $('areaHint').textContent = `厂区编码重复：${prefix}`;
      pEl.focus();
      return;
    }
    seen.add(prefix);
    areas.push({ prefix, name });
  }
  if(!areas.length){ $('areaHint').textContent = '至少保留一个厂区'; return; }
  // 仅更新厂区映射，不重启采集
  const res = await api.setAreas(areas);
  if(res && res.ok === false){ $('areaHint').textContent = res.error || '厂区保存失败'; return; }
  if(state.cfgCurrent) state.cfgCurrent.areas = areas;
  if(window.currentConfig) window.currentConfig.areas = areas;
  // 配置弹窗若已打开，就地刷新点位行的厂区下拉，保留未保存输入
  document.querySelectorAll('[data-sk="labelArea"]').forEach(sel => {
    const cur = sel.value;
    sel.innerHTML = areaOptionsHtml(cur);
    if(sel.value !== cur) sel.value = '';
    sel.dispatchEvent(new Event('change'));
  });
  drawFactoryBar();
  closeAreaModal();
}

// 配置弹窗事件接线：输入限制/校验、打开关闭、新增链路、保存、恢复默认、试听
export function initConfigModal(){
  // Windows 下偶发：窗口从后台被点击时，首次点击可能只激活窗口而不给输入框光标
  // 这里在 mousedown 后补一次聚焦，避免需要点两次才能输入
  document.addEventListener('mousedown', e => {
    const el = e.target;
    if(!(el instanceof HTMLElement) || !el.matches('#configModal input')) return;
    if(document.activeElement === el) return;
    setTimeout(() => { if(document.activeElement !== el) el.focus({ preventScroll: true }); }, 0);
  }, true);

  // 文本输入在超限前拦截；数字输入在 input 事件中截回超长位数（type=number 不支持 maxlength）
  document.addEventListener('beforeinput', e => {
    const el = e.target;
    if(!el.matches || !el.matches('#configModal input[maxlength]') || el.type === 'number' || e.isComposing) return;
    if(e.inputType.startsWith('delete') || e.inputType === 'insertCompositionText' || !e.data) return;
    const max = parseInt(el.getAttribute('maxlength'), 10);
    const start = el.selectionStart == null ? el.value.length : el.selectionStart;
    const end = el.selectionEnd == null ? start : el.selectionEnd;
    const nextLen = Array.from(el.value).length - (end - start) + Array.from(e.data).length;
    if(nextLen > max){ e.preventDefault(); warnCfgInput(el, `${cfgFieldLabel(el)}最长${max}个字符，超出内容已禁止输入`); }
  });
  document.addEventListener('input', e => {
    const el = e.target;
    if(!el.matches || !el.matches('#configModal input[data-field]')) return;
    el.classList.remove('cfg-warn');
    // 改动任一通道 ID 时，先清掉所有重复红框，保存时重新判定
    if(el.matches('[data-sk="deviceId"]')){
      document.querySelectorAll('#cfgLinkList [data-sk="deviceId"]').forEach(x => {
        x.classList.remove('cfg-invalid');
        if(x.title && x.title.indexOf('重复') >= 0) x.removeAttribute('title');
      });
    }
    let limitMsg = '';
    const maxLen = parseInt(el.getAttribute('maxlength'), 10);
    if(maxLen > 0 && Array.from(el.value).length > maxLen){
      el.value = Array.from(el.value).slice(0, maxLen).join('');
      limitMsg = `${cfgFieldLabel(el)}最长${maxLen}个字符，超出内容已去除`;
    }
    const digits = parseInt(el.dataset.digits, 10);
    if(digits > 0 && el.value.replace(/\D/g,'').length > digits){
      el.value = el.value.replace(/\D/g,'').slice(0, digits);
      limitMsg = `${cfgFieldLabel(el)}最多${digits}位数字，超出位数已禁止输入`;
    }
    validateCfgField(el, true);
    if(limitMsg) warnCfgInput(el, limitMsg);
  });

  // 配置弹窗为表单编辑，点遮罩层不关闭，避免误触丢失未保存的修改（用右上角 ✕ 关闭）
  $('cfgClose').onclick = closeConfig;

  // 厂区管理弹窗
  $('cfgAreas').onclick = openAreaModal;
  $('areaClose').onclick = closeAreaModal;
  $('areaCancel').onclick = closeAreaModal;
  // 同样点遮罩层不关闭，避免误触丢弃未保存的厂区改动
  $('areaAdd').onclick = () => {
    $('areaList').insertAdjacentHTML('beforeend', areaRowHtml({ prefix: '', name: '' }));
    const last = $('areaList').lastElementChild;
    if(last) last.querySelector('.areaPrefix').focus();
  };
  $('areaList').addEventListener('click', e => {
    const btn = e.target.closest('.areaDel');
    if(btn) btn.closest('.area-row').remove();
  });
  $('areaSave').onclick = saveAreas;

  $('cfgAddLink').onclick = () => {
    // 校验：最新链路（列表顶部）的点位信息未填完整时，禁止继续新增
    const firstLink = $('cfgLinkList').querySelector('.cfg-link');
    if(firstLink){
      const rows = firstLink.querySelectorAll('.cfg-slave');
      if(!rows.length){
        showToast(`链路 ${firstLink.dataset.id} 还没有从站通道。\n请先点"＋ 添加从站通道"并填写点位信息，再新增链路。`, { duration: 4000 });
        return;
      }
      for(const row of rows){
        const fields = [
          { key:'slave',    name:'从站地址', el: row.querySelector('[data-sk="slave"]') },
          { key:'labelDevice', name:'点位名称', el: row.querySelector('[data-sk="labelDevice"]') },
          { key:'deviceId', name:'通道ID',   el: row.querySelector('[data-sk="deviceId"]') }
        ];
        const missing = fields.find(f => !f.el.value.trim());
        if(missing){
          showToast(`链路 ${firstLink.dataset.id} 有点位未填写完整：【${missing.name}】为空。\n\n请先完善该链路的点位信息（从站地址 / 点位名称 / 通道ID 均必填），再新增链路。`, { duration: 4000 });
          missing.el.focus();
          missing.el.style.borderColor = '#fb7185';
          missing.el.style.boxShadow = '0 0 8px rgba(251,113,133,.5)';
          setTimeout(() => { missing.el.style.borderColor = ''; missing.el.style.boxShadow = ''; }, 2500);
          return;
        }
      }
    }

    const links = [...(state.cfgCurrent.links || [])];
    const maxIdx = links.reduce((m,l) => Math.max(m, parseInt((l.linkId||'').replace(/\D/g,''),10) || 0), 0);
    const idx = maxIdx + 1;
    const newId = 'L'+idx;
    const defaultHost = '192.168.1.174';
    links.unshift({ linkId: newId, host: defaultHost, port: nextPortForHost(defaultHost, newId), interval:1000, timeout:2000, mock:true, slaves:[{slave:1,label:'',deviceId:''}], _new:true });
    state.cfgCurrent.links = links;
    renderConfigLinks(links);
  };

  $('cfgSave').onclick = async () => {
    if(!validateConfigForm()) return;
    state.cfgCurrent.globalLevels = {
      level1: parseInt($('cfgT1').value) || 500,
      level2: parseInt($('cfgT2').value) || 1000,
      level3: parseInt($('cfgT3').value) || 2500
    };
    state.cfgCurrent.buzzer = {
      enabled: $('cfgBuzzEn').checked,
      lv1: $('cfgBuzzL1').checked,
      lv2: $('cfgBuzzL2').checked,
      lv3: $('cfgBuzzL3').checked
    };
    state.buzzCfg = state.cfgCurrent.buzzer;
    updateBuzzerBtn();
    const links = [];
    document.querySelectorAll('.cfg-link').forEach(el => {
      const link = { linkId: el.dataset.id, slaves: [] };
      el.querySelectorAll('[data-lk]').forEach(i => link[i.dataset.lk] = i.type==='checkbox' ? i.checked : (i.type==='number'?parseInt(i.value,10):i.value));
      el.querySelectorAll('.cfg-slave').forEach(s => {
        const sl = {};
        s.querySelectorAll('[data-sk]').forEach(i => sl[i.dataset.sk] = i.type==='checkbox' ? i.checked : (i.type==='number'?parseInt(i.value,10):i.value));
        delete sl.hasLevels;  // 清理旧版字段
        joinPointLabel(sl);   // 厂区前缀 + 设备名 → 完整点位名称
        // 勾选独立阈值：生成 levels 对象覆盖全局（主进程 levelsFor 读取）
        if(s.querySelector('.indChk') && s.querySelector('.indChk').checked){
          const gv = k => parseInt(s.querySelector(`[data-lv="${k}"]`).value, 10);
          const gl = state.cfgCurrent.globalLevels || {level1:500,level2:1000,level3:1500};
          sl.levels = {
            level1: gv('t1') || gl.level1,
            level2: gv('t2') || gl.level2,
            level3: gv('t3') || gl.level3
          };
        }
        link.slaves.push(sl);
      });
      // 保留旧配置中的模拟演示字段（mockBase/mockAmp/mockOffline），DOM 不编辑这些，避免保存时丢失
      const oldLink = (state.cfgCurrent.links || []).find(x => x.linkId === link.linkId);
      // 协议模式暂未在界面提供下拉框，保存时沿用原值，避免手动配置的 tcp 被重置为 rtu
      if(oldLink && oldLink.protocol === 'tcp') link.protocol = 'tcp';
      link.slaves.forEach(sl => {
        const os = oldLink && (oldLink.slaves || []).find(o => o.deviceId === sl.deviceId && String(o.slave) === String(sl.slave));
        if(os) ['mockBase','mockAmp','mockOffline'].forEach(k => { if(os[k] != null) sl[k] = os[k]; });
      });
      links.push(link);
    });
    state.cfgCurrent.links = links;
    const saved = await api.setConfig(state.cfgCurrent);
    if(saved && saved.ok === false){
      showToast(saved.error || '配置保存失败');
      // 主进程兜底拒绝时，同步把冲突的通道 ID 输入框标红
      markDuplicateDeviceIds();
      return;
    }
    window.currentConfig = state.cfgCurrent;
    closeConfig();
  };

  $('cfgReset').onclick = openConfig;

  // 恢复上一次保存前的配置（当前配置会先自动备份，可反复切换）
  $('cfgRestore').onclick = async () => {
    if(!window.confirm('恢复上一次保存前的配置？\n当前配置会先自动备份，之后仍可点此切回。')) return;
    const r = await api.restoreConfigBackup();
    if(!r || !r.ok){
      showToast((r && r.msg) || '没有可用的配置备份');
      return;
    }
    await openConfig();
    const hint = $('cfgFormHint');
    if(hint){
      hint.style.color = '#22d3ee';
      hint.textContent = '已恢复到 ' + new Date(r.time).toLocaleString() + ' 保存前的配置';
    }
  };

  // 试听：按当前勾选的最高等级播放一组蜂鸣
  $('cfgBuzzTest').onclick = () => {
    const lv = $('cfgBuzzL3').checked ? 3 : $('cfgBuzzL2').checked ? 2 : 1;
    playBuzzPattern(lv);
  };
}
