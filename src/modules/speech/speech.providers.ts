// Speech-to-text engines. Each gets the raw audio bytes and returns
// plain text. Audio is only held in memory for the request and is
// never written to disk or the database.

export interface TranscribeInput {
  audio: Buffer;
  mimeType: string;
  /** 'ur' (Urdu, also for Roman-Urdu speakers), 'en', or undefined for auto-detect. */
  language?: 'ur' | 'en';
}

export interface TranscribeOutput {
  text: string;
  language: string | null;
}

export interface SpeechEngine {
  readonly name: string;
  transcribe(input: TranscribeInput): Promise<TranscribeOutput>;
}

export class SpeechEngineError extends Error {
  constructor(
    readonly engine: string,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 45_000;

function fileName(mimeType: string): string {
  const ext = mimeType.includes('webm')
    ? 'webm'
    : mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mp4') || mimeType.includes('m4a') || mimeType.includes('aac')
        ? 'm4a'
        : mimeType.includes('mpeg') || mimeType.includes('mp3')
          ? 'mp3'
          : mimeType.includes('wav')
            ? 'wav'
            : 'webm';
  return `speech.${ext}`;
}

// Words people use when describing home-service problems in Pakistan,
// to bias recognition towards them (supported by OpenAI's prompt).
const DOMAIN_HINT =
  'Home services in Pakistan. Plumber, electrician, AC technician, geyser, nalka, tap, pipe leakage, ' +
  'wiring, short circuit, UPS, inverter, fridge, washing machine, painter, carpenter, CCTV, ' +
  'aaj, kal, parson, subah, dopahar, shaam, budget, rupay, hazaar.';

/** ElevenLabs Scribe: POST /v1/speech-to-text (multipart). */
export class ElevenLabsEngine implements SpeechEngine {
  readonly name = 'elevenlabs';
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async transcribe({ audio, mimeType, language }: TranscribeInput): Promise<TranscribeOutput> {
    const form = new FormData();
    form.set('model_id', this.model);
    form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), fileName(mimeType));
    if (language) form.set('language_code', language === 'ur' ? 'urd' : 'eng');
    form.set('tag_audio_events', 'false');
    const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': this.apiKey },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new SpeechEngineError(this.name, response.status, (await response.text()).slice(0, 300));
    }
    const data = (await response.json()) as { text?: string; language_code?: string };
    return { text: (data.text ?? '').trim(), language: data.language_code ?? null };
  }
}

/** OpenAI-style POST {baseUrl}/audio/transcriptions (multipart).
 *  Used for OpenAI itself and for Groq, whose API has the same shape. */
export class OpenAiEngine implements SpeechEngine {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    readonly name: string = 'openai',
    private readonly baseUrl: string = 'https://api.openai.com/v1',
  ) {}

  async transcribe({ audio, mimeType, language }: TranscribeInput): Promise<TranscribeOutput> {
    const form = new FormData();
    form.set('model', this.model);
    form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), fileName(mimeType));
    form.set('response_format', 'json');
    form.set('prompt', DOMAIN_HINT);
    if (language) form.set('language', language);
    const response = await fetch(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new SpeechEngineError(this.name, response.status, (await response.text()).slice(0, 300));
    }
    const data = (await response.json()) as { text?: string; language?: string };
    return { text: (data.text ?? '').trim(), language: data.language ?? language ?? null };
  }
}

/** Groq's hosted Whisper (free tier, rate-limited). */
export function groqEngine(apiKey: string, model: string): SpeechEngine {
  return new OpenAiEngine(apiKey, model, 'groq', 'https://api.groq.com/openai/v1');
}

/** Deterministic engine for tests and offline dev (never in production). */
export class MockEngine implements SpeechEngine {
  readonly name = 'mock';
  async transcribe({ audio }: TranscribeInput): Promise<TranscribeOutput> {
    return { text: process.env.SPEECH_MOCK_TEXT ?? `mock transcript (${audio.length} bytes)`, language: 'ur' };
  }
}
