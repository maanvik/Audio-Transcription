const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const multer = require("multer");

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 }});
const PORT = process.env.PORT || 3001;

app.get("/", (req, res) => res.send("✅ Realtime Transcriber backend is running"));
app.get("/health", (req, res) => res.json({ ok: true, ts: new Date().toISOString(), msg: "HEALTHY" }));

app.post("/transcribe", upload.single("audio"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No audio file" });
  const { sessionId, chunkIndex, overlap, offsetMs, channel, provider } = req.body;
  
  // TODO: Replace this mock with real transcription API calls
  // FIXME: Currently just returns dummy text - need Gemini/OpenAI integration
  const text = `MOCK transcript (provider=${provider||"mock"}; chunk=${chunkIndex}; overlap=${overlap}; offsetMs=${offsetMs}; channel=${channel})`;
  res.json({ text });
});

app.listen(PORT, () => console.log(`🚀 Backend listening on http://localhost:${PORT}`));
