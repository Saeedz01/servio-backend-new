import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { screenContacts } from '../../../common/contact-screening.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { DEVANAGARI, devanagariToUrdu } from './devanagari.js';
import { AiBudgetService } from '../usage/ai-budget.service.js';
import {
  ElevenLabsEngine,
  MockEngine,
  groqEngine,
  OpenAiEngine,
  SpeechEngineError,
  type SpeechEngine,
} from './speech.providers.js';

export const MAX_AUDIO_BYTES = 8 * 1024 * 1024; // ~2 min of Opus/WebM speech
const MIN_AUDIO_BYTES = 1_000;
const ALLOWED_TYPES = /^(audio\/(webm|ogg|mp4|m4a|x-m4a|aac|mpeg|mp3|wav|x-wav|wave)|video\/webm)(;.*)?$/i;

export interface TranscriptEntity {
  /** What was said, with phone numbers / handles masked. */
  text: string;
  /** True when contact details were found and masked. */
  screened: boolean;
  language: string | null;
  engine: string;
}

// Server-side dictation. The engine order comes from SPEECH_PROVIDER
// (openai | groq | elevenlabs | mock); when it is not set, every engine
// that has an API key is used, OpenAI first. If an engine fails
// (outage, rate limit) or writes Hindi script, the next one is tried,
// so one vendor's bad day does not stop people posting jobs.
@Injectable()
export class SpeechService {
  private readonly logger = new Logger(SpeechService.name);
  private readonly engines: SpeechEngine[];

  constructor(
    @Optional() private readonly budget?: AiBudgetService,
    @Optional() private readonly knowledge?: KnowledgeService,
  ) {
    this.engines = buildEngines();
    this.logger.log(
      this.engines.length
        ? `Speech-to-text engines: ${this.engines.map((e) => e.name).join(' → ')}`
        : 'Speech-to-text is not configured (set GROQ_API_KEY, OPENAI_API_KEY or ELEVENLABS_API_KEY); apps fall back to on-device dictation.',
    );
  }

  status() {
    return { available: this.engines.length > 0, engines: this.engines.map((e) => e.name), maxBytes: MAX_AUDIO_BYTES };
  }

  async transcribe(
    audio: unknown,
    mimeType: string | undefined,
    language?: 'ur' | 'en',
    userId?: string,
  ): Promise<TranscriptEntity> {
    if (!this.engines.length) {
      throw new ServiceUnavailableException({ message: 'Voice typing is not available right now.', code: 'STT_UNAVAILABLE' });
    }
    if (!Buffer.isBuffer(audio) || audio.length < MIN_AUDIO_BYTES) {
      throw new BadRequestException({ message: 'No audio received. Please record again.', code: 'STT_NO_AUDIO' });
    }
    if (audio.length > MAX_AUDIO_BYTES) {
      throw new PayloadTooLargeException({ message: 'Recording is too long. Keep it under 2 minutes.', code: 'STT_TOO_LONG' });
    }
    const type = (mimeType ?? '').trim();
    if (!ALLOWED_TYPES.test(type)) {
      throw new BadRequestException({ message: 'Unsupported audio format.', code: 'STT_BAD_FORMAT' });
    }
    // Over the monthly AI budget, only free engines are used.
    const paidOk = this.budget ? await this.budget.canSpend() : true;
    const engines = this.engines.filter((e) => paidOk || !e.paid);
    if (!engines.length) {
      throw new ServiceUnavailableException({ message: 'Voice typing is not available right now.', code: 'STT_UNAVAILABLE' });
    }
    const hints = this.knowledge ? await this.knowledge.sttHints() : undefined;
    const input = { audio, mimeType: type.split(';')[0], hints };
    let lastError: unknown;
    // A transcript in Hindi (Devanagari) script, kept in case no
    // engine writes Urdu script: then it is converted letter by letter.
    let hindi: { engine: SpeechEngine; text: string; language: string | null } | null = null;
    for (const engine of engines) {
      try {
        let result = await engine.transcribe({ ...input, language });
        // Auto-detect hears Urdu as Hindi and writes Devanagari, which our
        // users cannot read. Redo it as Urdu so the text is in Urdu script.
        if (!language && DEVANAGARI.test(result.text)) {
          this.recordCost(engine, result, userId);
          result = await engine.transcribe({ ...input, language: 'ur' });
        }
        this.recordCost(engine, result, userId);
        if (DEVANAGARI.test(result.text)) {
          // Even told "Urdu", some engines write Hindi script: try the next one.
          this.logger.warn(`STT engine ${engine.name} wrote Hindi script; trying the next engine.`);
          hindi ??= { engine, text: result.text, language: result.language };
          continue;
        }
        return this.done(result.text, result.language, engine.name);
      } catch (error) {
        lastError = error;
        const detail = error instanceof SpeechEngineError ? `${error.status} ${error.message}` : String(error);
        this.logger.warn(`STT engine ${engine.name} failed: ${detail}`);
      }
    }
    if (hindi) return this.done(devanagariToUrdu(hindi.text), hindi.language, hindi.engine.name);
    this.logger.error(`All STT engines failed: ${String(lastError)}`);
    throw new ServiceUnavailableException({
      message: 'Could not understand the recording right now. Please try again or type instead.',
      code: 'STT_FAILED',
    });
  }

  private done(text: string, language: string | null, engine: string): TranscriptEntity {
    const screened = screenContacts(text);
    return { text: screened.clean, screened: screened.flagged, language, engine };
  }

  private recordCost(engine: SpeechEngine, result: { costUsd?: number; audioSeconds?: number }, userId?: string): void {
    if (!engine.paid || !this.budget || !result.costUsd) return;
    void this.budget.record({
      kind: 'stt',
      label: 'transcribe',
      model: engine.model,
      audioSeconds: result.audioSeconds,
      costUsd: result.costUsd,
      userId,
    });
  }
}


function buildEngines(): SpeechEngine[] {
  const eleven = process.env.ELEVENLABS_API_KEY?.trim();
  const openai = process.env.OPENAI_API_KEY?.trim();
  const groq = process.env.GROQ_API_KEY?.trim();
  const make: Record<string, () => SpeechEngine | null> = {
    elevenlabs: () => (eleven ? new ElevenLabsEngine(eleven, process.env.ELEVENLABS_STT_MODEL?.trim() || 'scribe_v1') : null),
    groq: () => (groq ? groqEngine(groq, process.env.GROQ_STT_MODEL?.trim() || 'whisper-large-v3') : null),
    openai: () => (openai ? new OpenAiEngine(openai, process.env.OPENAI_STT_MODEL?.trim() || 'gpt-4o-transcribe') : null),
    mock: () => (process.env.NODE_ENV === 'production' ? null : new MockEngine()),
  };
  const configured = (process.env.SPEECH_PROVIDER ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  // Best for Urdu first (scripts/stt-eval.ts, Dec 2026: gpt-4o-transcribe
  // got every synthetic voice note right and always wrote Urdu script;
  // Groq's free Whisper mis-hears words like "kal" and is rate limited;
  // ElevenLabs often writes Hindi script). Within the monthly AI budget
  // only; over it, the free engine answers alone.
  const DEFAULT_ORDER = ['openai', 'groq', 'elevenlabs'];
  const order = configured.length ? configured : DEFAULT_ORDER;
  const engines: SpeechEngine[] = [];
  for (const name of order) {
    const engine = make[name]?.();
    if (engine) engines.push(engine);
  }
  // A single named engine still gets the other keyed one as a fallback.
  if (configured.length === 1 && configured[0] !== 'mock') {
    for (const name of DEFAULT_ORDER) {
      if (!order.includes(name)) {
        const engine = make[name]();
        if (engine) engines.push(engine);
      }
    }
  }
  return engines;
}
