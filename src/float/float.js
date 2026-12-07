const api=window.floatApi;
let lastLv=-1;
const LVN=['正常','一级报警','二级报警','三级报警'];
const LVC=['#00d9ff','#ffd23f','#ff9f40','#ff6273'];

api.onData(d=>{
  const s=d.stats||{};
  document.getElementById('mOn').textContent=s.online||0;
  document.getElementById('mOff').textContent=s.offline||0;
  document.getElementById('mAl').textContent=s.alarm||0;
  document.getElementById('mPend').textContent=s.pendingAlarm||0;
  
  const lv=s.worstLevel||0;
  const lvTag=document.getElementById('wLvTag');
  lvTag.textContent = s.total? LVN[lv] : '待采集';
  lvTag.style.background = lv>=1 ? LVC[lv] : '#0f7f9e';
  lvTag.style.color = lv>=1 ? '#04121c' : '#c8f6ff';
  
  const wV=document.getElementById('wV');
  wV.textContent = s.worstValue!=null? ((s.worstValue>0?'+':'')+(s.worstValue*1000).toFixed(0)+' V') : '--';
  wV.style.color = LVC[lv];
  
  document.getElementById('wNm').textContent = s.worstLabel||'';
  document.getElementById('worstBox').style.borderColor = lv>=1? LVC[lv] : '#143458';
  
  const lk=document.getElementById('links');
  const links=d.links||[];
  lk.innerHTML=links.map(l=>`<span class="lk ${l.connected?'on':''}">${l.linkId}${l.connected?'●':'○'}</span>`).join('')||'<span class="lk">未启动</span>';
  
  if(lv>lastLv && lv>=1){ try{const a=new Audio('audio/di.mp3');a.play().catch(()=>{})}catch(e){} }
  lastLv=lv;
});

// 交互
const card=document.getElementById('card');
let dragging=false, moved=0;

card.addEventListener('mousedown',e=>{
  if(e.button===2)return;
  if(e.target.id==='cl'){api.close();return}
  dragging=true;moved=0;
  api.ignoreMouse(false);
  api.dragStart();
});
window.addEventListener('mousemove',e=>{
  if(!dragging){hit(e);return}
  if(e.buttons===0){dragging=false;api.dragEnd();return}
  moved=Math.max(moved, Math.abs(e.screenX)+Math.abs(e.screenY));
  requestAnimationFrame(()=>{if(dragging)api.dragTick()});
});
window.addEventListener('mouseup',()=>{
  if(!dragging)return;
  dragging=false;api.dragEnd();
  if(moved<=4) api.openMain();
});
card.addEventListener('contextmenu',e=>{e.preventDefault();api.contextMenu()});

function hit(e){
  const r=card.getBoundingClientRect();
  const inside=e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
  api.ignoreMouse(!inside);
}
api.ignoreMouse(true);

let lastH=0;
function syncHeight(){
  const h=Math.ceil(card.getBoundingClientRect().height);
  if(Math.abs(h-lastH)>=1){lastH=h;api.resize(h);}
}
if(window.ResizeObserver) new ResizeObserver(syncHeight).observe(card);
window.addEventListener('load',syncHeight);
syncHeight();
