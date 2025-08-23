// ──────────────────────────────────────────────────────────────────────────────
// Service Worker (MV3)
//  - Opens side panel on toolbar click 
//  - Adds right-click menu "Enable Transcription" 
//  - Uploads audio chunks to the backend with retry/backoff
// ──────────────────────────────────────────────────────────────────────────────
console.log("[SW] starting…");

let failedQueue = [];
let isProcessingQueue = false;

function backoff(fn, maxRetries = 3, baseDelay = 1000) {
  return async (...args) => {
    let lastError;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn(...args);
      } catch (error) {
        lastError = error;
        
        if (attempt === maxRetries) {
          throw error;
        }
        
        const delay = baseDelay * Math.pow(2, attempt) + Math.random() * 1000;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
    
    throw lastError;
  };
}

async function processChunk(msg) {
  try {
    const formData = new FormData();
    formData.append('audio', new Blob([msg.audioArrayBuffer], { type: msg.mimeType }));
    formData.append('sessionId', msg.sessionId);
    formData.append('chunkIndex', msg.chunkIndex);
    formData.append('overlap', msg.overlap);
    formData.append('offsetMs', msg.offsetMs);
    formData.append('channel', msg.channel);
    formData.append('provider', msg.provider);
    
    const response = await fetch(msg.endpoint, {
      method: 'POST',
      body: formData
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const result = await response.json();
    
    chrome.runtime.sendMessage({
      type: "transcription:result",
      text: result.text,
      confidence: result.confidence,
      provider: result.provider,
      sessionId: msg.sessionId,
      chunkIndex: msg.chunkIndex,
      overlap: msg.overlap
    });
    
    return result;
  } catch (error) {
    console.error('[SW] Failed to process chunk:', error);
    throw error;
  }
}

async function processFailedQueue() {
  if (isProcessingQueue || failedQueue.length === 0) return;
  
  isProcessingQueue = true;
  
  while (failedQueue.length > 0) {
    const msg = failedQueue.shift();
    
    try {
      await processChunk(msg);
      console.log(`[SW] Successfully processed queued chunk ${msg.chunkIndex}`);
    } catch (error) {
      console.error(`[SW] Failed to process queued chunk ${msg.chunkIndex}:`, error);
      failedQueue.push(msg);
      break;
    }
  }
  
  isProcessingQueue = false;
}

// Install/setup
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "enableTranscription",
    title: "Enable Transcription",
    contexts: ["page"]
  });
});

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "enableTranscription") {
    chrome.sidePanel.open({ tabId: tab.id });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "upload:chunk") {
    handleChunkUpload(msg, sendResponse);
    return true;
  }
  
  if (msg.type === "queue:get") {
    sendResponse({ size: failedQueue.length });
    return false;
  }
  
  if (msg.type === "queue:update") {
    chrome.runtime.sendMessage({ type: "queue:update", size: failedQueue.length });
    return false;
  }
  
  if (msg.type === "config:set") {
    chrome.storage.local.set(msg);
    return false;
  }
});

async function handleChunkUpload(msg, sendResponse) {
  try {
    const { endpoint = "http://localhost:3001/transcribe" } = 
      await chrome.storage.local.get({ endpoint: "http://localhost:3001/transcribe" });
    
    msg.endpoint = endpoint;
    
    const result = await backoff(() => processChunk(msg), 3, 1000);
    
    chrome.runtime.sendMessage({
      type: "transcription:result",
      text: result.text,
      confidence: result.confidence,
      provider: result.provider,
      sessionId: msg.sessionId,
      chunkIndex: msg.chunkIndex,
      overlap: msg.overlap
    });
    
    console.log(`[SW] Successfully processed chunk ${msg.chunkIndex}`);
    
    sendResponse({ ok: true });
    
    if (failedQueue.length > 0) {
      processFailedQueue();
    }
    
  } catch (error) {
    console.error(`[SW] Failed to process chunk ${msg.chunkIndex}:`, error);
    
    failedQueue.push(msg);
    
    sendResponse({ 
      ok: false, 
      error: error.message,
      retryCount: failedQueue.length
    });
    
    chrome.runtime.sendMessage({ 
      type: "queue:update", 
      size: failedQueue.length 
    });
  }
}
