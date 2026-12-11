// 前端文件下载工具（CSV / PNG 导出共用）
export const pad2 = (n) => String(n).padStart(2, '0');

// 2026-12-11 14:32:08
export function fmtDateTime(ts){
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

// 20261211_1432
export function fmtStamp(ts){
  const d = new Date(ts);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

export function csvCell(v){
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// 表头 + 行 → CSV 文本（CRLF），带 UTF-8 BOM，Excel 直接打开不乱码
export function toCsv(head, rows){
  return '\ufeff' + [head, ...rows].map(cols => cols.map(csvCell).join(',')).join('\r\n');
}

export function downloadBlob(blob, filename){
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
