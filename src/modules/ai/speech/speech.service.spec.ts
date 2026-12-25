import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeechService } from './speech.service.js';

const ENV_KEYS = ['GROQ_API_KEY', 'GROQ_STT_MODEL', 'SPEECH_PROVIDER', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'SPEECH_MOCK_TEXT', 'NODE_ENV'] as const;
const audio = Buffer.alloc(4_000, 1);

describe('SpeechService', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    for (const k of ENV_KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.unstubAllGlobals();
  });

  it('reports unavailable with no keys, and refuses with STT_UNAVAILABLE', async () => {
    const service = new SpeechService();
    expect(service.status().available).toBe(false);
    await expect(service.transcribe(audio, 'audio/webm')).rejects.toMatchObject({ status: 503 });
  });

  it('masks phone numbers in the transcript', async () => {
    process.env.SPEECH_PROVIDER = 'mock';
    process.env.SPEECH_MOCK_TEXT = 'nalka kharab hai, mera number 0300 1234567 hai';
    const result = await new SpeechService().transcribe(audio, 'audio/webm;codecs=opus', 'ur');
    expect(result.screened).toBe(true);
    expect(result.text).not.toMatch(/1234567/);
    expect(result.text).toMatch(/nalka kharab hai/);
    expect(result.engine).toBe('mock');
  });

  it('rejects empty, oversized and non-audio uploads', async () => {
    process.env.SPEECH_PROVIDER = 'mock';
    const service = new SpeechService();
    await expect(service.transcribe(Buffer.alloc(10), 'audio/webm')).rejects.toMatchObject({ status: 400 });
    await expect(service.transcribe({}, 'audio/webm')).rejects.toMatchObject({ status: 400 });
    await expect(service.transcribe(Buffer.alloc(9 * 1024 * 1024), 'audio/webm')).rejects.toMatchObject({ status: 413 });
    await expect(service.transcribe(audio, 'image/png')).rejects.toMatchObject({ status: 400 });
  });

  it('never uses the mock engine in production', () => {
    process.env.SPEECH_PROVIDER = 'mock';
    process.env.NODE_ENV = 'production';
    expect(new SpeechService().status().available).toBe(false);
  });

  it('tries OpenAI (best for Urdu) first, then free Groq, then ElevenLabs', () => {
    process.env.ELEVENLABS_API_KEY = 'el-key';
    process.env.OPENAI_API_KEY = 'oa-key';
    process.env.GROQ_API_KEY = 'gq-key';
    expect(new SpeechService().status().engines).toEqual(['openai', 'groq', 'elevenlabs']);
  });

  it('falls back from OpenAI to Groq, sending an Urdu-script prompt to both', async () => {
    process.env.GROQ_API_KEY = 'gq-key';
    process.env.OPENAI_API_KEY = 'oa-key';
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const body = init.body as FormData;
      expect(body.get('language')).toBe('ur');
      expect(String(body.get('prompt'))).toMatch(/^گھر کی مرمت/);
      if (url.includes('openai.com')) {
        expect(body.get('model')).toBe('gpt-4o-transcribe');
        return new Response('rate limited', { status: 429 });
      }
      expect(body.get('model')).toBe('whisper-large-v3');
      return Response.json({ text: 'nalka tapak raha hai' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await new SpeechService().transcribe(audio, 'audio/webm', 'ur');
    expect(result).toMatchObject({ text: 'nalka tapak raha hai', engine: 'groq' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to ElevenLabs when OpenAI fails', async () => {
    process.env.ELEVENLABS_API_KEY = 'el-key';
    process.env.OPENAI_API_KEY = 'oa-key';
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('openai.com')) {
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer oa-key');
        return new Response('overloaded', { status: 503 });
      }
      expect((init.body as FormData).get('language_code')).toBe('urd');
      return Response.json({ text: 'AC thanda nahi kar raha' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new SpeechService();
    expect(service.status().engines).toEqual(['openai', 'elevenlabs']);
    const result = await service.transcribe(audio, 'audio/webm', 'ur');
    expect(result).toMatchObject({ text: 'AC thanda nahi kar raha', engine: 'elevenlabs', screened: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('redoes an auto-detected Hindi (Devanagari) transcript as Urdu', async () => {
    process.env.GROQ_API_KEY = 'gq-key';
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const lang = (init.body as FormData).get('language');
      return Response.json({ text: lang === 'ur' ? 'نلکا ٹپک رہا ہے' : 'नलका टपक रहा है' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await new SpeechService().transcribe(audio, 'audio/webm');
    expect(result.text).toBe('نلکا ٹپک رہا ہے');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('answers STT_FAILED when every engine fails', async () => {
    process.env.OPENAI_API_KEY = 'oa-key';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 500 })));
    await expect(new SpeechService().transcribe(audio, 'audio/mp4')).rejects.toMatchObject({ status: 503 });
  });
  it('sends learned service words as spelling hints', async () => {
    process.env.OPENAI_API_KEY = 'oa-key';
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(String((init.body as FormData).get('prompt'))).toContain('tonti');
      return Response.json({ text: 'tonti kharab hai' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const knowledge = { sttHints: vi.fn().mockResolvedValue(['tonti']) };
    const service = new SpeechService(undefined, knowledge as never);
    await expect(service.transcribe(audio, 'audio/webm', 'ur')).resolves.toMatchObject({ text: 'tonti kharab hai' });
  });

  it('records what a paid engine cost, and skips paid engines over the monthly budget', async () => {
    process.env.GROQ_API_KEY = 'gq-key';
    process.env.OPENAI_API_KEY = 'oa-key';
    process.env.SPEECH_PROVIDER = 'openai,groq';
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('openai.com') ? Response.json({ text: 'paid', usage: { type: 'duration', seconds: 30 } }) : Response.json({ text: 'free' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const budget = { canSpend: vi.fn().mockResolvedValue(true), record: vi.fn().mockResolvedValue(undefined) };
    const service = new SpeechService(budget as never);
    await expect(service.transcribe(audio, 'audio/webm', 'ur', 'user-1')).resolves.toMatchObject({ engine: 'openai' });
    expect(budget.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'stt', model: 'gpt-4o-transcribe', audioSeconds: 30, costUsd: 0.003, userId: 'user-1' }),
    );
    budget.canSpend.mockResolvedValue(false);
    budget.record.mockClear();
    await expect(service.transcribe(audio, 'audio/webm', 'ur')).resolves.toMatchObject({ engine: 'groq', text: 'free' });
    expect(budget.record).not.toHaveBeenCalled();
  });
  it('moves on to the next engine when one writes Hindi script, even told Urdu', async () => {
    process.env.GROQ_API_KEY = 'gq-key';
    process.env.OPENAI_API_KEY = 'oa-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json({ text: url.includes('openai.com') ? 'नलका टपक रहा है' : 'نلکا ٹپک رہا ہے' }),
      ),
    );
    await expect(new SpeechService().transcribe(audio, 'audio/webm', 'ur')).resolves.toMatchObject({
      text: 'نلکا ٹپک رہا ہے',
      engine: 'groq',
    });
  });

  it('converts Hindi script to Urdu letters when every engine writes it', async () => {
    process.env.OPENAI_API_KEY = 'oa-key';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'नलका टपक रहा है, कल सुबह भेजें।' })));
    const result = await new SpeechService().transcribe(audio, 'audio/webm', 'ur');
    expect(result.text).toBe('نلکا ٹپک رہا ہے، کل سبہ بھیجیں۔');
    expect(result.engine).toBe('openai');
  });
});
