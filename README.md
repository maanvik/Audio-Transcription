# Realtime Transcriber - Smart Fallback System 

A Chrome extension that captures audio from browser tabs and provides real-time transcription with **intelligent fallback** between multiple AI providers.

##  **Key Features**

###  **Smart Fallback System**
- **Primary**: Google Gemini 2.5 Flash (Free tier available)
- **Fallback 1**: OpenAI Whisper API (High accuracy)
- **Fallback 2**: Deepgram Nova-2 (Professional grade)
- **Automatic switching** when providers fail
- **Health monitoring** for all providers

###  **Audio Processing**
- **Tab audio capture** with 30-second chunks
- **3-second overlap** to prevent word loss
- **Audio preprocessing** (filters, compression)
- **High-quality audio** (320kbps) for better accuracy

###  **Reliability Features**
- **Automatic retry logic** with exponential backoff
- **Queue management** for failed requests
- **Offline buffering** during connection loss
- **Provider health monitoring** and automatic failover

##  **Quick Start**

### 1. **Install Dependencies**
```bash
cd server
npm install
```

### 2. **Set Up API Keys**
Create a `.env` file in the `server` folder:

```env
# Required: Google Gemini API (Primary)
GEMINI_API_KEY=your_gemini_api_key_here

# Optional: OpenAI Whisper (Fallback 1)
OPENAI_API_KEY=your_openai_api_key_here

# Optional: Deepgram (Fallback 2)
DEEPGRAM_API_KEY=your_deepgram_api_key_here

# Optional: Custom port
PORT=3001
```

### 3. **Get API Keys**

#### **Google Gemini (Required)**
1. Go to [Google AI Studio](https://aistudio.google.com/)
2. Create a new project
3. Get your API key
4. **Free tier available** with generous limits

#### **OpenAI Whisper (Optional)**
1. Go to [OpenAI Platform](https://platform.openai.com/)
2. Create an account and get API key
3. Add credits to your account

#### **Deepgram (Optional)**
1. Go to [Deepgram](https://deepgram.com/)
2. Sign up and get API key
3. **Free tier available** (200 hours/month)

### 4. **Start the Server**
```bash
cd server
npm start
```

### 5. **Load the Extension**
1. Open Chrome and go to `chrome://extensions/`
2. Enable "Developer mode"
3. Click "Load unpacked" and select the `extension` folder
4. Click the extension icon on any tab with audio



