// 厂区 / 链路分组口径：中列卡片墙、厂区详情弹窗、报警记录筛选共用同一套规则
// 层级：厂区 → 链路（IP:端口）→ 从站/通道 → 点位

// 厂区配置：[{ prefix, name }]，按列表顺序取第一个命中的 label 前缀，未命中归「其他」
export function areaList(){
  const cfg = window.currentConfig;
  return (cfg && Array.isArray(cfg.areas)) ? cfg.areas.filter(a => a && a.prefix) : [];
}

export function areaOf(label){
  const areas = areaList();
  const lbl = String(label || '');
  if(areas.length){
    for(const a of areas){ if(lbl.startsWith(a.prefix)) return a.name || a.prefix; }
    return '其他';
  }
  // 配置未加载时退化为「-」前的前缀，避免首屏空窗
  const i = lbl.indexOf('-');
  return i > 0 ? lbl.slice(0, i) : '其他';
}

export function areaCode(name){
  const hit = areaList().find(a => (a.name || a.prefix) === name);
  return hit ? hit.prefix.replace(/-+$/, '') : '--';
}

// 四数统计：设备总数 / 正常 / 异常（预警+报警统一口径）/ 离线（未读到的点位不计入）
export function tally(list){
  const out = { total: list.length, normal: 0, abnormal: 0, offline: 0 };
  list.forEach(d => {
    if(d.online){ if((d.grade || 0) >= 1) out.abnormal++; else out.normal++; }
    else if(!d.waiting) out.offline++;
  });
  return out;
}

function linkConfigs(){
  const cfg = window.currentConfig;
  return (cfg && Array.isArray(cfg.links)) ? cfg.links : [];
}

function sortByOrder(names, order){
  return names.sort((x, y) => {
    const ix = order.indexOf(x), iy = order.indexOf(y);
    return (ix < 0 ? 1e6 : ix) - (iy < 0 ? 1e6 : iy);
  });
}

export function groupByArea(devices){
  const order = areaList().map(a => a.name || a.prefix);
  const map = new Map();
  (devices || []).forEach(d => {
    const key = areaOf(d.label || d.deviceId);
    if(!map.has(key)) map.set(key, []);
    map.get(key).push(d);
  });
  return sortByOrder([...map.keys()], order)
    .map(name => ({ key: name, name, code: areaCode(name), devices: map.get(name) }));
}

export function groupByLink(devices){
  const cfgLinks = linkConfigs();
  const map = new Map();
  (devices || []).forEach(d => {
    const key = d.linkId || '--';
    if(!map.has(key)) map.set(key, []);
    map.get(key).push(d);
  });
  return sortByOrder([...map.keys()], cfgLinks.map(l => l.linkId))
    .map(key => {
      const list = map.get(key);
      const first = list[0] || {};
      const port = first.port != null ? first.port : (cfgLinks.find(l => l.linkId === key) || {}).port;
      return {
        key, name: key,
        code: `${areaOf(first.label || first.deviceId)}·${port || '--'}`,
        host: first.host || '', port: port || '',
        devices: list
      };
    });
}
