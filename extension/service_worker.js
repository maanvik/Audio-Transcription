// ──────────────────────────────────────────────────────────────────────────────
// Service Worker (MV3)
//  - Opens side panel on toolbar click (invokes activeTab)
//  - Adds right-click menu "Enable Transcription" (also invokes activeTab)
//  - Uploads audio chunks to the backend with retry/backoff
// ──────────────────────────────────────────────────────────────────────────────
console.log("[SW] starting…");

const DEFAULT_ENDPOINT = "http://localhost:3001/transcribe";

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function backoff(fn, max = 3, base = 600) {
  for (let i = 0; i < max; i++) {
    try { return await fn(); }
    catch (e) {
      if (i === max - 1) throw e;
      await sleep(base * (2 ** i) + Math.random() * 150);
    }
  }
}

let queueSize = 0;

// Install/setup
chrome.runtime.onInstalled.addListener(() => {
  try {
    chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
  } catch (e) { console.warn("[SW] setPanelBehavior failed:", e); }

  try {
    chrome.contextMenus?.create?.({
      id: "rt-transcriber-enable",
      title: "Enable Transcription (open side panel)",
      contexts: ["page", "frame", "video", "audio"]
    });
  } catch (e) { console.warn("[SW] contextMenus.create failed:", e); }
});

// Toolbar click → open side panel (invokes activeTab)
chrome.action?.onClicked?.addListener(async (tab) => {
  try { await chrome.sidePanel?.open?.({ tabId: tab.id }); }
  catch (e) { console.warn("[SW] open side panel failed:", e); }
});

// Context menu click → open side panel (invokes activeTab)
chrome.contextMenus?.onClicked?.addListener(async (info, tab) => {
  if (info.menuItemId === "rt-transcriber-enable" && tab?.id) {
    try { await chrome.sidePanel?.open?.({ tabId: tab.id }); }
    catch (e) { console.warn("[SW] open side panel failed:", e); }
  }
});

// Messaging: config, queue size, and chunk uploads
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "config:set") {
      await chrome.storage.local.set({
        endpoint: msg.endpoint || DEFAULT_ENDPOINT,
        provider: msg.provider || "gemini"
      });
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === "queue:get") {
      sendResponse({ size: queueSize });
      return;
    }

    if (msg.type === "upload:chunk") {
      const { endpoint = DEFAULT_ENDPOINT, provider = "gemini" } =
        await chrome.storage.local.get({ endpoint: DEFAULT_ENDPOINT, provider: "gemini" });

      const form = new FormData();
      form.append("sessionId", msg.sessionId);
      form.append("chunkIndex", String(msg.chunkIndex));
      form.append("channel", msg.channel);
      form.append("offsetMs", String(msg.offsetMs));
      form.append("overlap", String(!!msg.overlap));
      form.append("provider", msg.provider || provider);
      form.append("audio", new Blob([msg.audioArrayBuffer], { type: msg.mimeType }), msg.filename || "audio.webm");

      queueSize++;
      try {
        console.log("[SW] upload chunk", { idx: msg.chunkIndex, overlap: !!msg.overlap, bytes: (msg.audioArrayBuffer||[]).byteLength });
        const resp = await backoff(() => fetch(endpoint, { method: "POST", body: form }), 3, 700);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        chrome.runtime.sendMessage({
          type: "transcription:result",
          sessionId: msg.sessionId,
          chunkIndex: msg.chunkIndex,
          overlap: !!msg.overlap,
          text: data.text || data.transcript || ""
        }).catch(() => {});
      } catch (e) {
        console.warn("[SW] upload failed:", e);
        chrome.runtime.sendMessage({ type: "transcription:result", text: `[UPLOAD FAILED] ${e.message || e}` }).catch(()=>{});
      } finally {
        queueSize = Math.max(0, queueSize - 1);
        chrome.runtime.sendMessage({ type: "queue:update", size: queueSize }).catch(() => {});
      }
      sendResponse({ ok: true });
      return;
    }
  })();

  return true; // keep channel open for async
});

console.log("[SW] loaded");
