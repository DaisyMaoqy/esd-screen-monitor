import { state } from '../core/state.js';
import { $ } from '../core/dom.js';

export function getAudioCtx(){
  if(!state.audioCtx){
    const AC = window.AudioContext || window.webkitAudioContext;
    if(AC) state.audioCtx = new AC();
  }
  if(state.audioCtx && state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(()=>{});
  return state.audioCtx;
}

export function beepOnce(freq, startOffset, duration){
  const ctx = getAudioCtx();
  if(!ctx) return;
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain); gain.connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + duration + 0.02);
}

export function playBuzzPattern(level){
  if(level === 1){ beepOnce(880, 0, 0.28); }
  else if(level === 2){ beepOnce(1200, 0, 0.16); beepOnce(1200, 0.24, 0.16); }
  else if(level === 3){ beepOnce(1600, 0, 0.12); beepOnce(1600, 0.18, 0.12); beepOnce(1600, 0.36, 0.12); }
}

export function maybeBuzz(lvArr){
  if(!state.buzzCfg.enabled) return;
  let level = 0;
  if(lvArr[3] > 0 && state.buzzCfg.lv3) level = 3;
  else if(lvArr[2] > 0 && state.buzzCfg.lv2) level = 2;
  else if(lvArr[1] > 0 && state.buzzCfg.lv1) level = 1;
  if(!level) return;
  const period = level === 3 ? 1000 : level === 2 ? 2000 : 4000;
  const now = Date.now();
  if(now - state.lastBuzzTs >= period){
    state.lastBuzzTs = now;
    playBuzzPattern(level);
  }
}

export function updateBuzzerBtn(){
  $('buzzerBtn').innerHTML = state.buzzCfg.enabled ? '🔊 声音提醒' : '🔇 已静音';
  $('buzzerBtn').style.opacity = state.buzzCfg.enabled ? '1' : '.55';
}
