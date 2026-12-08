// 全局轻提示：居中浮层，自动消失，不阻塞操作
// type: error（红，默认）| success（绿）| info（蓝）
let toastBox = null;
let toastTimer = null;

export function showToast(msg, { type = 'error', duration = 3000 } = {}){
  if(!msg) return;
  if(!toastBox){
    toastBox = document.createElement('div');
    toastBox.id = 'appToast';
    toastBox.setAttribute('role', 'status');
    document.body.appendChild(toastBox);
  }
  toastBox.className = 'app-toast ' + type;
  toastBox.textContent = msg;
  // 先移除再添加，保证连续提示时也能重新触发过渡
  toastBox.classList.remove('show');
  requestAnimationFrame(() => toastBox.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, duration);
}

export function hideToast(){
  if(!toastBox) return;
  toastBox.classList.remove('show');
}
