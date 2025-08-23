/* global chrome */
let state = {
  sessionId: null,
  startedAt: null,
  pausedAt: null,
  totalPausedTime: 0,
  timers: { ui: null, stagger: null },
  recorders: { a: null, b: null },
  chunkSecs: 30,
  overlapEnabled: true,
  tabId: null,
  provider: "gemini"
};

const $ = (id) => document.getElementById(id);
let statusRec, statusConn, queueSizeEl, transcriptEl, currentTabLabel;

function setRecBadge(mode, text){ statusRec.className = "badge " + mode; statusRec.textContent = text; }
function setConnBadge(mode, text){ statusConn.className = "badge " + mode; statusConn.textContent = text; }
function fmtTime(ms){ const s=Math.floor(ms/1000); return `${String(Math.floor(s/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}`; }
function now(){ return performance.now(); }
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function msgOf(e){ 
  if(!e) return "Unknown error"; 
  if(typeof e==="string") return e; 
  if(e.message) return e.message; 
  try{return JSON.stringify(e);}catch(e){return String(e);} 
}

function showError(e, where=""){ 
  const m = msgOf(e); 
  console.error(`[UI ERROR]${where?` (${where})`:""}: ${m}`); 
  setRecBadge("error","Error"); 
  
  let userMessage = `Transcriber error${where?` (${where})`:""}:\n${m}`;
  
  if (m.includes("Failed to fetch") || m.includes("NetworkError")) {
    userMessage += "\n\nSUGGESTED ACTIONS:\n1. Check your internet connection\n2. Verify the backend server is running\n3. Check the endpoint URL in settings";
  } else if (m.includes("API key") || m.includes("unauthorized")) {
    userMessage += "\n\nSUGGESTED ACTIONS:\n1. Check your Gemini API key\n2. Verify the API key is valid\n3. Check API usage limits";
  } else if (m.includes("permission") || m.includes("denied")) {
    userMessage += "\n\nSUGGESTED ACTIONS:\n1. Grant microphone permissions\n2. Allow tab capture permissions\n3. Refresh the page and try again";
  }
  
  alert(userMessage);
}

function pickMime(){
  try{
    if (typeof MediaRecorder==="undefined") return null;
    if (typeof MediaRecorder.isTypeSupported==="function"){
      if (MediaRecorder.isTypeSupported("audio/wav")) return "audio/wav";
      if (MediaRecorder.isTypeSupported("audio/mp4")) return "audio/mp4";
      if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
      if (MediaRecorder.isTypeSupported("audio/webm")) return "audio/webm";
      if (MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")) return "audio/ogg;codecs=opus";
    }
    return "audio/webm";
  }catch(e){ return "audio/webm"; }
}

document.addEventListener("DOMContentLoaded", init);

async function init(){
  try{
    statusRec = $("status-recording");
    statusConn = $("status-conn");
    queueSizeEl = $("queueSize");
    transcriptEl = $("transcript");
    currentTabLabel = $("currentTabLabel");
    
    if (!statusRec || !statusConn || !queueSizeEl || !transcriptEl || !currentTabLabel) {
      throw new Error("Required DOM elements not found. Please refresh the page.");
    }
    
    await refreshTabs();
    state.provider = $("providerSelect").value;

    $("startBtn").addEventListener("click", start);
    $("stopBtn").addEventListener("click", stopAll);
    $("pauseBtn").addEventListener("click", pause);
    $("resumeBtn").addEventListener("click", resume);
    $("refreshBtn").addEventListener("click", refreshPermissions);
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
      
      // Test if backend is reachable
      fetch(`${endpoint}/health`)
        .then(() => setConnBadge("ok", `API: ${state.provider}`))
        .catch(() => setConnBadge("error", "Backend offline"));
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
    o.textContent = `${t.audible?"[AUDIO] ":""}${t.title?.slice(0,40)||"Untitled"} (${t.id})`;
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
  if (!state.startedAt) {
    state.startedAt = now();
    state.totalPausedTime = 0;
  }
  $("timer").textContent = "00:00";
  state.timers.ui = setInterval(() => {
    const elapsed = now() - state.startedAt - state.totalPausedTime;
    $("timer").textContent = fmtTime(elapsed);
  }, 500);
}

/** Safely “invoke” the tab so activeTab is satisfied.
 * Falls back gracefully if chrome.scripting is unavailable.
 */
async function ensureActiveTabInvoked(tabId) {
  try {
    if (chrome.scripting && typeof chrome.scripting.executeScript === "function") {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          return true;
        }
      });
      console.log("Successfully invoked extension on tab", tabId);
      return;
    }
  } catch (e) {
    console.warn("Scripting failed:", e);
  }
  
  // Fallback: focus the tab and wait
  try {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(200);
    console.log("Fallback: focused tab", tabId);
  } catch (e) {
    console.warn("Tab focus failed:", e);
  }
}

// Quick fix for YouTube permissions - TODO: make this more generic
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
    logInfo("Starting new recording session");
    
    
    if (state.recorders.a || state.recorders.b) {
      logWarning("Cannot start: recorders still exist in state", {
        recorderA: !!state.recorders.a,
        recorderB: !!state.recorders.b,
        sessionId: state.sessionId,
        startedAt: state.startedAt
      });
      
      if (state.sessionId || state.startedAt) {
        logInfo("Forcing state reset due to stale session data");
        forceResetState();
      } else {
        return; // Still can't start
      }
    }

    // Generate new session ID
    state.sessionId = `sess_${Date.now()}`;
    state.startedAt = now();
    
    transcriptEl.textContent = "";
    setRecBadge("recording","Recording");
    $("startBtn").disabled = true;
    $("pauseBtn").disabled = false;
    $("stopBtn").disabled = false;
    $("resumeBtn").disabled = true;
    
    logInfo("Starting new session", { sessionId: state.sessionId });

    const tab = await chrome.tabs.get(state.tabId).catch(()=>null);
    if (!tab) throw new Error("Selected tab not found.");
    await chrome.tabs.update(state.tabId, { active: true }).catch(()=>{});
    await chrome.windows.update(tab.windowId, { focused: true }).catch(()=>{});
    await sleep(150);

    try {
      await ensureActiveTabInvoked(state.tabId);
    } catch (e) {
      const errorMsg = e?.message || String(e);
      // Only block actual chrome:// pages, not regular websites
      if (errorMsg.includes("Cannot access") && tab.url.startsWith("chrome://")) {
        throw new Error("Cannot access Chrome internal pages. Try a regular website.");
      }
      console.warn("Scripting failed, trying manual invocation:", errorMsg);
    }

    // Optional: request YouTube site permission once
    await ensureYouTubePermission(tab.url);

    // Capture the active tab (tabCapture.capture() captures the currently active tab)
    const tabStream = await new Promise((resolve, reject)=>{
      chrome.tabCapture.capture({ audio:true, video:false }, (stream)=>{
        if (chrome.runtime.lastError || !stream) {
          const error = chrome.runtime.lastError;
          if (error && error.message.includes("activeTab")) {
            reject(new Error(
              "Extension needs to be invoked on this tab first.\n\n" +
              "SOLUTION:\n" +
              "1. Click the Realtime Transcriber toolbar icon (R) on the YouTube tab\n" +
              "2. Or right-click on the page and select 'Enable Transcription'\n" +
              "3. Then try Start again\n\n" +
              "This grants the extension permission to capture audio from this tab."
            ));
          } else if (error && error.message.includes("Permission")) {
            reject(new Error(
              "Tab capture permission denied.\n\n" +
              "SOLUTION:\n" +
              "1. Refresh the page\n" +
              "2. Click the extension icon again\n" +
              "3. Grant permissions when prompted\n" +
              "4. Try Start again"
            ));
          } else if (error && error.message.includes("already")) {
            reject(new Error(
              "Tab is already being captured by another extension.\n\n" +
              "SOLUTION:\n" +
              "1. Close other extensions that might be capturing audio\n" +
              "2. Refresh the page\n" +
              "3. Try Start again"
            ));
          } else {
            reject(error || new Error("Failed to capture tab audio"));
          }
        } else resolve(stream);
      });
    });

    if (typeof MediaRecorder === "undefined") throw new Error("MediaRecorder is not available in this browser.");

    // Mix tab + optional mic
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const srcTab = ctx.createMediaStreamSource(tabStream);
    srcTab.connect(ctx.destination);
    const mixed = ctx.createMediaStreamDestination();
    srcTab.connect(mixed);

    // Audio preprocessing for better transcription quality
    if (typeof ctx.createBiquadFilter === 'function') {
      try {
        const highpassFilter = ctx.createBiquadFilter();
        highpassFilter.type = 'highpass';
        highpassFilter.frequency.value = 80;
        highpassFilter.Q.value = 1.0;
        
        const lowpassFilter = ctx.createBiquadFilter();
        lowpassFilter.type = 'lowpass';
        lowpassFilter.frequency.value = 8000;
        lowpassFilter.Q.value = 1.0;
        
        // Compressor to normalize audio levels
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -24;
        compressor.knee.value = 30;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;
        
        srcTab.disconnect(mixed);
        srcTab.connect(highpassFilter);
        highpassFilter.connect(lowpassFilter);
        lowpassFilter.connect(compressor);
        compressor.connect(mixed);
        
        console.log("Audio preprocessing enabled");
      } catch (e) {
        console.warn("Audio preprocessing failed, using direct connection:", e);
        srcTab.connect(mixed);
      }
    } else {
      srcTab.connect(mixed);
    }

    if ($("micToggle").checked) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ 
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: 48000,
            channelCount: 1
          } 
        });
        const srcMic = ctx.createMediaStreamSource(mic);
        srcMic.connect(mixed);
      } catch (e) {
        console.warn("Mic unavailable:", e);
        alert("Microphone permission denied or unavailable.");
      }
    }

    state.chunkSecs = Math.max(10, Math.min(120, parseInt($("chunkSecs").value||"30",10)));
    state.overlapEnabled = $("overlapToggle").checked;

    const adaptiveChunkSize = () => {
      const baseSize = state.chunkSecs;
      
      const isLikelyMusic = tab.url.includes('youtube.com') || tab.url.includes('spotify.com') || tab.url.includes('music');
      
      if (isLikelyMusic) {
        return Math.min(60, baseSize * 1.5);
      } else {
        return Math.max(20, baseSize * 0.8);
      }
    };
    
    const finalChunkSize = adaptiveChunkSize();
    console.log(`Using adaptive chunk size: ${finalChunkSize}s (base: ${state.chunkSecs}s)`);

    const mime = pickMime();
    const stream = mixed.stream;

    let idxA = 0;
    const recA = new MediaRecorder(stream, { 
      mimeType: mime,
      audioBitsPerSecond: 320000
    });
    recA.addEventListener("error", ev=> showError(ev.error||ev,"recA"));
    recA.ondataavailable = async (ev)=>{
      if (!ev.data || ev.data.size===0) return;
      const chunkIndex = idxA++;
      const offsetMs = chunkIndex * finalChunkSize * 1000;
      try { await sendChunk(ev.data, { channel:"mix", chunkIndex, offsetMs, overlap:false, mime }); }
      catch(e){ showError(e,"sendChunk A"); }
    };
    recA.start(finalChunkSize * 1000);
    state.recorders.a = recA;

    if (state.overlapEnabled) {
      const delay = Math.max(0, (finalChunkSize - 3) * 1000);
      state.timers.stagger = setTimeout(()=>{
        let idxB = 0;
        const recB = new MediaRecorder(stream, { 
          mimeType: mime,
          audioBitsPerSecond: 320000
        });
        recB.addEventListener("error", ev=> showError(ev.error||ev,"recB"));
        recB.ondataavailable = async (ev)=>{
          if (!ev.data || ev.data.size===0) return;
          const chunkIndex = idxB++;
          const offsetMs = (finalChunkSize - 3) * 1000 + chunkIndex * finalChunkSize * 1000;
          try { await sendChunk(ev.data, { channel:"mix", chunkIndex, offsetMs, overlap:true, mime }); }
          catch(e){ showError(e,"sendChunk B"); }
        };
        recB.start(finalChunkSize * 1000);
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
    if (!state.recorders.a && !state.recorders.b) {
      console.warn("Cannot pause: no active recorders");
      return;
    }
    
    if (state.recorders.a?.state==="recording") state.recorders.a.pause();
    if (state.recorders.b?.state==="recording") state.recorders.b.pause();
    
    if (state.timers.ui) {
      clearInterval(state.timers.ui);
      state.timers.ui = null;
      state.pausedAt = now();
    }
    
    setRecBadge("idle","Paused");
    $("pauseBtn").disabled = true;
    $("resumeBtn").disabled = false;
  }catch(e){ 
    console.error("Error in pause:", e);
    showError(e,"pause"); 
  }
}

function resume(){
  try{
    if (!state.recorders.a && !state.recorders.b) {
      console.warn("Cannot resume: no active recorders");
      return;
    }
    
    if (state.recorders.a?.state==="paused") state.recorders.a.resume();
    if (state.recorders.b?.state==="paused") state.recorders.b.resume();
    
    if (state.pausedAt) {
      const pauseDuration = now() - state.pausedAt;
      state.totalPausedTime += pauseDuration;
      state.pausedAt = null;
    }
    
    if (!state.timers.ui) {
      startTimer();
    }
    
    setRecBadge("recording","Recording");
    $("pauseBtn").disabled = false;
    $("resumeBtn").disabled = true;
  }catch(e){ 
    console.error("Error in resume:", e);
    showError(e,"resume"); 
  }
}
function stopAll(){
  try{ 
    logInfo("Stopping all recording and cleaning up resources");
    
    if (state.recorders.a) {
      try { 
        if (state.recorders.a.state !== 'inactive') {
          state.recorders.a.stop(); 
        }
        state.recorders.a = null;
      } catch(e){
        logError("Error stopping recorder A", e);
      }
    }
    if (state.recorders.b) {
      try { 
        if (state.recorders.b.state !== 'inactive') {
          state.recorders.b.stop(); 
        }
        state.recorders.b = null;
      } catch(e){
        logError("Error stopping recorder B", e);
      }
    }
    
    if (state.timers.stagger){ 
      clearTimeout(state.timers.stagger); 
      state.timers.stagger = null; 
    }
    if (state.timers.ui){ 
      clearInterval(state.timers.ui); 
      state.timers.ui = null; 
    }
    
    state.recorders = { a: null, b: null };
    state.sessionId = null;
    state.startedAt = null;
    state.pausedAt = null;
    state.totalPausedTime = 0;
    
    setRecBadge("idle","Ready");
    $("startBtn").disabled = false;
    $("pauseBtn").disabled = true;
    $("resumeBtn").disabled = true;
    $("stopBtn").disabled = true;
    
    $("timer").textContent = "00:00";
    
    logInfo("All state reset successfully");
  } catch(e){ 
    logError("Error in stopAll", e);
    forceResetState();
  }
}

function forceResetState(){
  logWarning("Force resetting state due to error");
  state.recorders = { a: null, b: null };
  state.sessionId = null;
  state.startedAt = null;
  state.pausedAt = null;
  state.totalPausedTime = 0;
  state.timers = { ui: null, stagger: null };
  
  setRecBadge("idle","Ready");
  $("startBtn").disabled = false;
  $("pauseBtn").disabled = true;
  $("resumeBtn").disabled = true;
  $("stopBtn").disabled = true;
  
  $("timer").textContent = "00:00";
  
  logInfo("Force reset completed");
}

async function refreshPermissions(){
  try {
    logInfo("Refreshing tab capture permissions");
    setRecBadge("idle","Refreshing...");
    
    forceResetState();
    
    await refreshTabs();
    
    const tab = await chrome.tabs.get(state.tabId).catch(()=>null);
    if (tab) {
      logInfo("Testing permissions for tab", { tabId: state.tabId, url: tab.url });
      
      try {
        await ensureActiveTabInvoked(state.tabId);
        logInfo("Successfully refreshed permissions");
        setRecBadge("idle","Ready - Permissions refreshed");
        
        setTimeout(() => {
          setRecBadge("idle","Ready");
        }, 2000);
        
      } catch (e) {
        logWarning("Permission refresh failed", e);
        setRecBadge("idle","Ready - Click toolbar icon on tab");
      }
    }
    
  } catch (e) {
    logError("Error refreshing permissions", e);
    setRecBadge("error","Refresh failed");
    setTimeout(() => {
      setRecBadge("idle","Ready");
    }, 2000);
  }
}

function logInfo(message, data = null) {
  const timestamp = new Date().toISOString();
  if (data) {
    console.log(`[${timestamp}] INFO: ${message}`, data);
  } else {
    console.log(`[${timestamp}] INFO: ${message}`);
  }
}

function logError(message, error = null) {
  const timestamp = new Date().toISOString();
  if (error) {
    console.error(`[${timestamp}] ERROR: ${message}`, error);
  } else {
    console.error(`[${timestamp}] ERROR: ${message}`);
  }
}

function logWarning(message, data = null) {
  const timestamp = new Date().toISOString();
  if (data) {
    console.warn(`[${timestamp}] WARN: ${message}`, data);
  } else {
    console.warn(`[${timestamp}] WARN: ${message}`);
  }
}

async function sendChunk(blob, meta){
  try {
    const buf = await blob.arrayBuffer();
    
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Upload timeout - service worker not responding"));
      }, 10000);
      
      const processInBackground = () => {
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
          clearTimeout(timeout);
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(`Service worker error: ${err.message}`));
          else if (resp && resp.ok) resolve();
          else reject(new Error("Upload response not ok"));
        });
      };

      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(processInBackground);
      } else {
        processInBackground();
      }
    });
  } catch (e) {
    logError("Failed to process audio chunk", e);
    throw new Error(`Failed to process audio chunk: ${e.message}`);
  }
}

function ingestTranscript(text, { chunkIndex=0, overlap=false, confidence, provider } = {}){
  const tsOffset = overlap ? (state.chunkSecs - 3) * 1000 : 0;
  const ts = fmtTime(chunkIndex * state.chunkSecs * 1000 + tsOffset);
  const div = document.createElement("div");
  
  const sp = document.createElement("span");
  sp.className = "timestamp";
  sp.textContent = `[${ts}]`;
  div.appendChild(sp);
  
  if (confidence !== undefined) {
    const confSpan = document.createElement("span");
    confSpan.className = `confidence confidence-${confidence >= 0.8 ? 'high' : confidence >= 0.6 ? 'medium' : 'low'}`;
    confSpan.textContent = ` [${Math.round(confidence * 100)}%]`;
    div.appendChild(confSpan);
  }
  
  if (provider) {
    const provSpan = document.createElement("span");
    provSpan.className = "provider";
    provSpan.textContent = ` (${provider})`;
    div.appendChild(provSpan);
  }
  
  div.appendChild(document.createTextNode(text));
  transcriptEl.appendChild(div);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
  
  const maxTranscriptLines = 1000;
  const transcriptLines = transcriptEl.querySelectorAll("div");
  if (transcriptLines.length > maxTranscriptLines) {
    const linesToRemove = transcriptLines.length - maxTranscriptLines;
    logInfo(`Removing ${linesToRemove} old transcript lines for memory management`);
    
    for (let i = 0; i < linesToRemove; i++) {
      transcriptLines[i].remove();
    }
  }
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