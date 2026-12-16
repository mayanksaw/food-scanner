# FoodScan

Point your camera at a food (like a banana). AI tells you what it is, the likely variety and the calories, and **speaks the answer out loud**. Use **Start live scan** to keep the camera open and scan automatically (stops by itself after 3 minutes).

## Run on your computer

```bash
pip install -r requirements.txt
set GROQ_API_KEY=your_key_here        # Windows (use "export" on Mac/Linux)
python app.py
```

Open http://127.0.0.1:5000 . The camera needs `https://` or `localhost`.

## Deploy on Render

1. Upload this folder to a new GitHub repository (never upload a real `.env`).
2. On https://render.com choose **New + > Blueprint** and pick the repo. `render.yaml` sets everything up.
3. Open the service > **Environment** and add `GROQ_API_KEY` (free key at https://console.groq.com).
4. If scanning says "busy or misconfigured", Groq may have retired the model. Pick a current vision model at
   https://console.groq.com/docs/models and set it as `GROQ_VISION_MODEL`. Render's **Logs** tab shows Groq's real error.

**Talk to AI**: tap the mic and ask about the scanned food by voice, in English, Hinglish or Hindi. The AI answers by voice. Voice input needs Chrome, Edge or Safari; in other browsers you can type. It uses `GROQ_MODEL` (default `llama-3.3-70b-versatile`).

Set `KEEP_AWAKE=0` to turn off the self-ping that stops the free plan from sleeping.

## Files

| File | What it is |
| --- | --- |
| `app.py` | Flask server, `/api/scan` (photo) and `/api/chat` (talk) AI endpoints |
| `index.html` | The page |
| `static/app.js` | Camera, upload and results |
| `static/style.css` | Design |

Calories are AI estimates from a photo, not exact. Not medical advice.
