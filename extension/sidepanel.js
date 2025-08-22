/* global chrome */
let state = {
  sessionId: null,
  startedAt: null,
  timers: { ui: null, stagger: null },
  recorders: { a: null, b: null },
  chunkSecs: 30,
  overlapEnabled: true,
  tabId: null,
  provider: "gemini"
};

const $ = (id) => document.getElementById(id);
const statusRec = $("status-recording");
const statusConn = $("status-conn");
const queueSizeEl = $("queueSize");
const transcriptEl = $("transcript");
const currentTabLabel = $("currentTabLabel");

// ── helpers ─────────────────────────────────────────────────────────────
function setRecBadge(mode, text){ statusRec.className = "badge " + mode; statusRec.textContent = text; }
function setConnBadge(mode, text){ statusConn.className = "badge " + mode; statusConn.textContent = text; }
function fmtTime(ms){ const s=Math.floor(ms/1000); return `${String(Math.floor(s/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}`;}
function now(){ return performance.now(); }
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function msgOf(e){ if(!e) return "Unknown error"; if(typeof e==="string") return e; if(e.message) return e.message; try{return JSON.stringify(e);}catch{return String(e);} }
function showError(e, where=""){ const m=msgOf(e); console.error(`[UI ERROR]${where?` (${where})`:""}:`,e); setRecBadge("error","Error"); alert(`Transcriber error${where?` (${where})`:""}:\n${m}`); }

function pickMime(){
  try{
    if (typeof MediaRecorder==="undefined") return null;
    if (typeof MediaRecorder.isTypeSupported==="function"){
      if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
      if (MediaRecorder.isTypeSupported("audio/webm")) return "audio/webm";
      if (MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")) return "audio/ogg;codecs=opus";
    }
    return "audio/webm";
  }catch{ return "audio/webm"; }
}

// ── init ────────────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", init);

async function init(){
  try{
    await refreshTabs();
    state.provider = $("providerSelect").value;

    $("startBtn").addEventListener("click", start);
    $("stopBtn").addEventListener("click", stopAll);
    $("pauseBtn").addEventListener("click", pause);
    $("resumeBtn").addEventListener("click", resume);
    $("copyBtn").addEventListener("click", copyTranscript);
    $("downloadTxtBtn").addEventListener("click", ()=>downloadTranscript("txt"));
    $("downloadJsonBtn").addEventListener("click", ()=>downloadTranscript("json"));

    $("chunkSecs").addEventListener("change", e=>{
      state.chunkSecs = Math.max(10, Math.min(120, parseInt(e.target.value||"30",10)));
    });
    $("overlapToggle").addEventListener("change", e=> state.overlapEnabled = !!e.target.checked);
    $("providerSelect").addEventListener("change", e=>{
      state.provider = e.target.value;
      chrome.runtime.sendMessage({ type:"config:set", provider: state.provider, endpoint: $("endpoint").value });
      setConnBadge("ok", `API: ${state.provider}`);
    });
    $("endpoint").addEventListener("change", e=>{
      chrome.runtime.sendMessage({ type:"config:set", endpoint: e.target.value, provider: state.provider });
    });
    $("tabSelect").addEventListener("change", e=>{
      state.tabId = parseInt(e.target.value, 10);
      const opt = e.target.options[e.target.selectedIndex];
      currentTabLabel.textContent = opt.textContent || `Tab ${state.tabId}`;
    });

    chrome.storage.local.get({ endpoint:"http://localhost:3001/transcribe" }, ({ endpoint })=>{
      $("endpoint").value = endpoint;
      chrome.runtime.sendMessage({ type:"config:set", endpoint, provider: state.provider });
      setConnBadge("ok", `API: ${state.provider}`);
    });

    chrome.runtime.onMessage.addListener((msg)=>{
      if (msg.type==="queue:update") queueSizeEl.textContent = String(msg.size||0);
      if (msg.type==="transcription:result") ingestTranscript(msg.text, msg);
    });
    chrome.runtime.sendMessage({ type:"queue:get" }, (resp)=>{
      queueSizeEl.textContent = String(resp?.size || 0);
    });

    setRecBadge("idle","Idle");
  }catch(e){ showError(e,"init"); }
}

async function refreshTabs(){
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const sel = $("tabSelect"); sel.innerHTML = "";
  for (const t of tabs){
    const o = document.createElement("option");
    o.value = t.id;
    o.textContent = `${t.audible?"🔊 ":""}${t.title?.slice(0,40)||"Untitled"} (${t.id})`;
    sel.appendChild(o);
  }
  const active = tabs.find(t=>t.active) || tabs[0];
  if (active){
    sel.value = String(active.id);
    state.tabId = active.id;
    currentTabLabel.textContent = active.title?.slice(0,40) || `Tab ${active.id}`;
  }
}

function startTimer(){
  state.startedAt = now();
  $("timer").textContent = "00:00";
  state.timers.ui = setInterval(()=> $("timer").textContent = fmtTime(now()-state.startedAt), 500);
}

/** Safely “invoke” the tab so activeTab is satisfied.
 * Falls back gracefully if chrome.scripting is unavailable.
 */
async function ensureActiveTabInvoked(tabId) {
  if (chrome.scripting && typeof chrome.scripting.executeScript === "function") {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => true
    });
    return;
  }
  // Fallback: focus the tab; user must click the toolbar icon at least once on this tab.
  await chrome.tabs.update(tabId, { active: true }).catch(()=>{});
  await sleep(120);
}

/** Request one-time permission for YouTube (removes need to click every time) */
async function ensureYouTubePermission(url){
  const isYT = /^https?:\/\/([^.]+\.)*youtube\.com/i.test(url||"");
  if (!isYT) return;
  const has = await new Promise(res=> chrome.permissions.contains(
    { origins:["https://*.youtube.com/*","https://youtube.com/*"] },
    ok=>res(!!ok)
  ));
  if (!has){
    const granted = await new Promise(res=> chrome.permissions.request(
      { origins:["https://*.youtube.com/*","https://youtube.com/*"] },
      ok=>res(!!ok)
    ));
    if (!granted) {
      throw new Error(
        "YouTube site permission was not granted.\n" +
        "Fix: chrome://extensions → Realtime Tab Transcriber → Details → Site access → On specific sites → add https://*.youtube.com/*"
      );
    }
  }
}

async function start(){
  try{
    if (state.recorders.a || state.recorders.b) return;

    state.sessionId = `sess_${Date.now()}`;
    transcriptEl.textContent = "";
    setRecBadge("recording","Recording");
    $("startBtn").disabled = true;
    $("pauseBtn").disabled = false;
    $("stopBtn").disabled = false;
    $("resumeBtn").disabled = true;

    // Focus the target tab & window
    const tab = await chrome.tabs.get(state.tabId).catch(()=>null);
    if (!tab) throw new Error("Selected tab not found.");
    await chrome.tabs.update(state.tabId, { active: true }).catch(()=>{});
    await chrome.windows.update(tab.windowId, { focused: true }).catch(()=>{});
    await sleep(150);

    // Ensure activeTab invocation (no-op if scripting missing)
    await ensureActiveTabInvoked(state.tabId).catch((e)=>{
      throw new Error("Extension was not invoked on this tab.\nClick the toolbar icon (R) on this YouTube tab, then press Start.\n\n" + (e?.message||e));
    });

    // Optional: request YouTube site permission once
    await ensureYouTubePermission(tab.url);

    // Capture the active tab (NO targetTabId in tabCapture)
    const tabStream = await new Promise((resolve, reject)=>{
      chrome.tabCapture.capture({ audio:true, video:false }, (stream)=>{
        if (chrome.runtime.lastError || !stream) {
          reject(chrome.runtime.lastError || new Error("No stream (tab not active / no audio / internal page)."));
        } else resolve(stream);
      });
    });

    if (typeof MediaRecorder === "undefined") throw new Error("MediaRecorder is not available in this browser.");

    // Mix tab + optional mic
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const srcTab = ctx.createMediaStreamSource(tabStream);
    srcTab.connect(ctx.destination);
    const mixed = ctx.createMediaStreamDestination();
    srcTab.connect(mixed);

    if ($("micToggle").checked) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        const srcMic = ctx.createMediaStreamSource(mic);
        srcMic.connect(mixed);
      } catch (e) {
        console.warn("Mic unavailable:", e);
        alert("Microphone permission denied or unavailable.");
      }
    }

    // Recorders with optional 3s overlap
    state.chunkSecs = Math.max(10, Math.min(120, parseInt($("chunkSecs").value||"30",10)));
    state.overlapEnabled = $("overlapToggle").checked;

    const mime = pickMime();
    const stream = mixed.stream;

    // A: 0, +chunk, +2*chunk…
    let idxA = 0;
    const recA = new MediaRecorder(stream, { mimeType: mime });
    recA.addEventListener("error", ev=> showError(ev.error||ev,"recA"));
    recA.ondataavailable = async (ev)=>{
      if (!ev.data || ev.data.size===0) return;
      const chunkIndex = idxA++;
      const offsetMs = chunkIndex * state.chunkSecs * 1000;
      try { await sendChunk(ev.data, { channel:"mix", chunkIndex, offsetMs, overlap:false, mime }); }
      catch(e){ showError(e,"sendChunk A"); }
    };
    recA.start(state.chunkSecs * 1000);
    state.recorders.a = recA;

    // B: start (chunk-3)s later
    if (state.overlapEnabled) {
      const delay = Math.max(0, (state.chunkSecs - 3) * 1000);
      state.timers.stagger = setTimeout(()=>{
        let idxB = 0;
        const recB = new MediaRecorder(stream, { mimeType: mime });
        recB.addEventListener("error", ev=> showError(ev.error||ev,"recB"));
        recB.ondataavailable = async (ev)=>{
          if (!ev.data || ev.data.size===0) return;
          const chunkIndex = idxB++;
          const offsetMs = (state.chunkSecs - 3) * 1000 + chunkIndex * state.chunkSecs * 1000;
          try { await sendChunk(ev.data, { channel:"mix", chunkIndex, offsetMs, overlap:true, mime }); }
          catch(e){ showError(e,"sendChunk B"); }
        };
        recB.start(state.chunkSecs * 1000);
        state.recorders.b = recB;
      }, delay);
    }

    startTimer();
  }catch(e){
    showError(e,"start");
    stopAll();
  }
}

function pause(){
  try{
    if (state.recorders.a?.state==="recording") state.recorders.a.pause();
    if (state.recorders.b?.state==="recording") state.recorders.b.pause();
    setRecBadge("idle","Paused");
    $("pauseBtn").disabled = true;
    $("resumeBtn").disabled = false;
  }catch(e){ showError(e,"pause"); }
}
function resume(){
  try{
    if (state.recorders.a?.state==="paused") state.recorders.a.resume();
    if (state.recorders.b?.state==="paused") state.recorders.b.resume();
    setRecBadge("recording","Recording");
    $("pauseBtn").disabled = false;
    $("resumeBtn").disabled = true;
  }catch(e){ showError(e,"resume"); }
}
function stopAll(){
  try{ state.recorders.a?.stop(); }catch{}
  try{ state.recorders.b?.stop(); }catch{}
  state.recorders = { a:null, b:null };
  if (state.timers.stagger){ clearTimeout(state.timers.stagger); state.timers.stagger = null; }
  if (state.timers.ui){ clearInterval(state.timers.ui); state.timers.ui = null; }
  setRecBadge("idle","Stopped");
  $("startBtn").disabled = false;
  $("pauseBtn").disabled = true;
  $("resumeBtn").disabled = true;
  $("stopBtn").disabled = true;
}

async function sendChunk(blob, meta){
  const buf = await blob.arrayBuffer();
  return new Promise((resolve,reject)=>{
    chrome.runtime.sendMessage({
      type: "upload:chunk",
      sessionId: state.sessionId,
      chunkIndex: meta.chunkIndex,
      channel: meta.channel,
      offsetMs: meta.offsetMs,
      overlap: meta.overlap,
      mimeType: meta.mime,
      audioArrayBuffer: buf,
      provider: state.provider,
      filename: `chunk_${String(meta.chunkIndex).padStart(5,"0")}_${meta.overlap?"over":"base"}.webm`
    }, (resp)=>{
      const err = chrome.runtime.lastError;
      if (err) reject(new Error("sendMessage failed: "+err.message));
      else if (resp && resp.ok) resolve();
      else reject(new Error("upload:chunk response not ok"));
    });
  });
}

function ingestTranscript(text, { chunkIndex=0, overlap=false } = {}){
  const tsOffset = overlap ? (state.chunkSecs - 3) * 1000 : 0;
  const ts = fmtTime(chunkIndex * state.chunkSecs * 1000 + tsOffset);
  const div = document.createElement("div");
  const sp = document.createElement("span");
  sp.className = "timestamp";
  sp.textContent = `[${ts}]`;
  div.appendChild(sp);
  div.appendChild(document.createTextNode(text));
  transcriptEl.appendChild(div);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

async function copyTranscript(){
  const lines = [...transcriptEl.querySelectorAll("div")].map(d=>d.textContent);
  await navigator.clipboard.writeText(lines.join("\n"));
}
function downloadTranscript(kind="txt"){
  const lines = [...transcriptEl.querySelectorAll("div")].map(d=>d.textContent);
  const data = kind==="json"
    ? JSON.stringify({ sessionId: state.sessionId, startedAt: Date.now(), transcript: lines }, null, 2)
    : lines.join("\n");
  const mime = kind==="json" ? "application/json" : "text/plain";
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = kind==="json" ? "transcript.json" : "transcript.txt";
  a.click();
  URL.revokeObjectURL(url);
}
