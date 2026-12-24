// Speech-to-text engines. Each gets the raw audio bytes and returns
// plain text. Audio is only held in memory for the request and is
// never written to disk or the database.

export interface TranscribeInput {
  audio: Buffer;
  mimeType: string;
  /** 'ur' (Urdu, also for Roman-Urdu speakers), 'en', or undefined for auto-detect. */
  language?: 'ur' | 'en';
  /** Local service words to spell right (from the AI vocabulary). */
  hints?: string[];
}

export interface TranscribeOutput {
  text: string;
  language: string | null;
  /** What the call cost in US dollars, for paid engines. */
  costUsd?: number;
  audioSeconds?: number;
}

export interface SpeechEngine {
  readonly name: string;
  /** True for engines that are billed per use (counted in the AI budget). */
  readonly paid: boolean;
  readonly model: string;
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

// Transcribers copy the script of their prompt. Spoken Urdu is
// written in Hindi (Devanagari) script far too often, which Urdu
// readers cannot read, unless the prompt itself is in Urdu script.
const URDU_LEAD = 'گھر کی مرمت کا کام: نلکا، بجلی، پنکھا، اے سی، گیزر، کل صبح، پرسوں شام، دو ہزار روپے۔';

/** The prompt sent with the audio: an Urdu-script lead (for Urdu), the fixed hint and learned words, kept short. */
export function hintPrompt(hints: string[] | undefined, language?: 'ur' | 'en'): string {
  const extra = (hints ?? []).filter((h) => !DOMAIN_HINT.toLowerCase().includes(h.toLowerCase()));
  const words = extra.length ? `${DOMAIN_HINT} ${extra.join(', ')}.` : DOMAIN_HINT;
  return (language === 'en' ? words : `${URDU_LEAD} ${words}`).slice(0, 800);
}

/** US dollars per minute of audio (developers.openai.com/api/docs/pricing, Dec 2026). */
const OPENAI_STT_PER_MINUTE: Record<string, number> = {
  'gpt-transcribe': 0.0045,
  'gpt-4o-transcribe': 0.006,
  'gpt-4o-mini-transcribe': 0.003,
  'whisper-1': 0.006,
};

/** Opus speech from a phone is ~3 kB a second; used when the API reports no duration. */
export function estimateSeconds(bytes: number): number {
  return Math.max(1, bytes / 3_000);
}

/** ElevenLabs Scribe: POST /v1/speech-to-text (multipart). */
export class ElevenLabsEngine implements SpeechEngine {
  readonly name = 'elevenlabs';
  readonly paid = true;
  constructor(
    private readonly apiKey: string,
    readonly model: string,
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
    const audioSeconds = estimateSeconds(audio.length);
    // Scribe: about $0.40 an hour.
    return { text: (data.text ?? '').trim(), language: data.language_code ?? null, audioSeconds, costUsd: (audioSeconds / 3600) * 0.4 };
  }
}

/** OpenAI-style POST {baseUrl}/audio/transcriptions (multipart).
 *  Used for OpenAI itself and for Groq, whose API has the same shape. */
export class OpenAiEngine implements SpeechEngine {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly name: string = 'openai',
    private readonly baseUrl: string = 'https://api.openai.com/v1',
    /** Groq's free tier shares this API but is not billed. */
    readonly paid: boolean = true,
  ) {}

  async transcribe({ audio, mimeType, language, hints }: TranscribeInput): Promise<TranscribeOutput> {
    const form = new FormData();
    form.set('model', this.model);
    form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), fileName(mimeType));
    form.set('response_format', 'json');
    form.set('prompt', hintPrompt(hints, language));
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
    const data = (await response.json()) as {
      text?: string;
      language?: string;
      duration?: number;
      usage?: { type?: string; seconds?: number };
    };
    const audioSeconds = data.usage?.seconds ?? data.duration ?? estimateSeconds(audio.length);
    const perMinute = OPENAI_STT_PER_MINUTE[this.model] ?? 0.006;
    return {
      text: (data.text ?? '').trim(),
      language: data.language ?? language ?? null,
      audioSeconds,
      costUsd: this.paid ? (audioSeconds / 60) * perMinute : 0,
    };
  }
}

/** Groq's hosted Whisper (free tier, rate-limited). */
export function groqEngine(apiKey: string, model: string): SpeechEngine {
  return new OpenAiEngine(apiKey, model, 'groq', 'https://api.groq.com/openai/v1', false);
}

/** Deterministic engine for tests and offline dev (never in production). */
export class MockEngine implements SpeechEngine {
  readonly name = 'mock';
  readonly paid = false;
  readonly model = 'mock';
  async transcribe({ audio }: TranscribeInput): Promise<TranscribeOutput> {
    return { text: process.env.SPEECH_MOCK_TEXT ?? `mock transcript (${audio.length} bytes)`, language: 'ur' };
  }
}
