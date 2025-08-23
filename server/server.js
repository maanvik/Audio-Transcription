const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const OpenAI = require('openai');
const { Deepgram } = require('@deepgram/sdk');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// Initialize AI providers
const gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const deepgram = new Deepgram(process.env.DEEPGRAM_API_KEY);

const providerHealth = {
  gemini: { status: 'unknown', lastCheck: null, consecutiveFailures: 0, avgResponseTime: null },
  whisper: { status: 'unknown', lastCheck: null, consecutiveFailures: 0, avgResponseTime: null },
  deepgram: { status: 'unknown', lastCheck: null, consecutiveFailures: 0, avgResponseTime: null }
};

const PROVIDER_PRIORITY = ['gemini', 'whisper', 'deepgram'];

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    providers: providerHealth,
    timestamp: new Date().toISOString()
  });
});

// Transcription endpoint with smart fallback
app.post('/transcribe', upload.single('audio'), async (req, res) => {
  try {
    const { provider = 'auto', sessionId, chunkIndex } = req.body;
    const audioBuffer = req.file.buffer;
    
    console.log(`Transcription request: provider=${provider}, sessionId=${sessionId}, chunkIndex=${chunkIndex}`);
    
    let result;
    
    if (provider === 'auto') {
      result = await transcribeWithSmartFallback(audioBuffer, sessionId, chunkIndex);
    } else {
      // Use specific provider
      result = await transcribeWithProvider(provider, audioBuffer, sessionId, chunkIndex);
    }
    
    res.json(result);
  } catch (error) {
    console.error('Transcription error:', error);
    res.status(500).json({
      error: 'Transcription failed',
      message: error.message,
      provider: 'none'
    });
  }
});

// Smart fallback system
async function transcribeWithSmartFallback(audioBuffer, sessionId, chunkIndex) {
  const startTime = Date.now();
  
  for (const providerName of PROVIDER_PRIORITY) {
    try {
      console.log(`Trying provider: ${providerName}`);
      
      if (!isProviderHealthy(providerName)) {
        console.log(`Provider ${providerName} is unhealthy, skipping`);
        continue;
      }
      
      const result = await transcribeWithProvider(providerName, audioBuffer, sessionId, chunkIndex);
      
      // Update provider health on success
      updateProviderHealth(providerName, true, Date.now() - startTime);
      
      console.log(`Successfully transcribed with ${providerName}`);
      return result;
      
    } catch (error) {
      console.error(`Provider ${providerName} failed:`, error.message);
      
      updateProviderHealth(providerName, false, null);
      continue;
    }
  }
  
  // All providers failed
  throw new Error('All transcription providers failed. Please try again later.');
}

async function transcribeWithProvider(provider, audioBuffer, sessionId, chunkIndex) {
  switch (provider) {
    case 'gemini':
      return await transcribeWithGemini(audioBuffer, sessionId, chunkIndex);
    case 'whisper':
      return await transcribeWithWhisper(audioBuffer, sessionId, chunkIndex);
    case 'deepgram':
      return await transcribeWithDeepgram(audioBuffer, sessionId, chunkIndex);
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

async function transcribeWithGemini(audioBuffer, sessionId, chunkIndex) {
  try {
    const model = gemini.getGenerativeModel({ model: "gemini-2.0-flash-exp" });
    
    const prompt = `Please transcribe this audio accurately. Focus on clear speech recognition and maintain proper punctuation. If there are multiple speakers, indicate speaker changes. Return only the transcribed text without any additional commentary.`;
    
    const result = await model.generateContent([
      prompt,
      {
        inlineData: {
          mimeType: "audio/webm",
          data: audioBuffer.toString('base64')
        }
      }
    ]);
    
    const response = await result.response;
    const text = response.text();
    
    return {
      text: text.trim(),
      confidence: 0.85,
      provider: 'gemini',
      sessionId,
      chunkIndex,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('Gemini transcription error:', error);
    throw new Error(`Gemini transcription failed: ${error.message}`);
  }
}

async function transcribeWithWhisper(audioBuffer, sessionId, chunkIndex) {
  try {
    const transcription = await openai.audio.transcriptions.create({
      file: new Blob([audioBuffer], { type: 'audio/webm' }),
      model: "whisper-1",
      response_format: "verbose_json",
      language: "en"
    });
    
    return {
      text: transcription.text,
      confidence: transcription.words?.[0]?.confidence || 0.8,
      provider: 'whisper',
      sessionId,
      chunkIndex,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('Whisper transcription error:', error);
    throw new Error(`Whisper transcription failed: ${error.message}`);
  }
}

async function transcribeWithDeepgram(audioBuffer, sessionId, chunkIndex) {
  try {
    const response = await deepgram.transcription.preRecorded(
      { buffer: audioBuffer, mimetype: 'audio/webm' },
      {
        model: 'nova-2',
        smart_format: true,
        punctuate: true,
        diarize: true
      }
    );
    
    const text = response.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
    const confidence = response.results?.channels?.[0]?.alternatives?.[0]?.confidence || 0.8;
    
    return {
      text: text.trim(),
      confidence,
      provider: 'deepgram',
      sessionId,
      chunkIndex,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('Deepgram transcription error:', error);
    throw new Error(`Deepgram transcription failed: ${error.message}`);
  }
}

function isProviderHealthy(providerName) {
  const health = providerHealth[providerName];
  
  if (!health.lastCheck) return true;
  
  if (health.consecutiveFailures >= 3) return false;
  
  // If last check was more than 5 minutes ago, consider it healthy again
  if (Date.now() - health.lastCheck > 5 * 60 * 1000) return true;
  
  return health.status === 'healthy';
}

function updateProviderHealth(providerName, success, responseTime) {
  const health = providerHealth[providerName];
  const now = Date.now();
  
  if (success) {
    health.status = 'healthy';
    health.consecutiveFailures = 0;
    if (responseTime) {
      health.avgResponseTime = health.avgResponseTime 
        ? (health.avgResponseTime * 0.7 + responseTime * 0.3) 
        : responseTime;
    }
  } else {
    health.status = 'unhealthy';
    health.consecutiveFailures++;
  }
  
  health.lastCheck = now;
  
  console.log(`Provider ${providerName} health updated:`, health);
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('audio/')) {
      cb(null, true);
    } else {
      cb(new Error('Only audio files are allowed'));
    }
  }
});

app.listen(port, () => {
  console.log(` Realtime Transcriber Server running on port ${port}`);
  console.log(` Provider fallback system: ${PROVIDER_PRIORITY.join(' → ')}`);
  console.log(` Health monitoring enabled for all providers`);
});
