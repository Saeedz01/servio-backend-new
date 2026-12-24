// Speech end to end: voice → each speech-to-text engine → job
// understanding → scored against what the person meant. What matters
// is not word accuracy but whether the job comes out right.
//
//   pnpm stt:eval --synthesize --dir /tmp/stt     # make phone-like Urdu voice notes (OpenAI TTS + noise), then score
//   pnpm stt:eval --dir ./recordings              # score real recordings
//
// A recordings folder holds the audio files and a cases.json:
//   [{ "file": "ayesha-1.webm", "said": "kal subah nalka theek karna hai",
//      "category": ["plumber"], "dayOffset": 1, "timeSlot": "MORNING" }, …]
// (fields as in test/ai/job-understanding.gold.ts; "said" is optional, for the report).
// Synthetic voices are cleaner than real people: treat their numbers
// as an upper bound, and real recordings as the truth.
import '../src/load-env.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AiModule, AiService } from '@nestjs/ai';
import { createOpenAI } from '@ai-sdk/openai';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DEFAULT_OPENAI_MODEL, OPENAI_PRICING, isReasoningModel, type ModelSetup } from '../src/modules/ai/ai-models.js';
import { KnowledgeService } from '../src/modules/ai/knowledge/knowledge.service.js';
import { AiBudgetService } from '../src/modules/ai/usage/ai-budget.service.js';
import { JobUnderstandingService } from '../src/modules/ai/job-understanding/job-understanding.service.js';
import { OpenAiEngine, groqEngine, type SpeechEngine } from '../src/modules/ai/speech/speech.providers.js';
import { GOLD_NOW, type GoldCase } from '../test/ai/job-understanding.gold.js';
import { scoreCase } from '../test/ai/score.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = flag('dir') ?? '/tmp/servio-stt';
const verbose = args.includes('--verbose');

type AudioCase = GoldCase & { file: string; said?: string };

// Spoken requests (Urdu script reads most naturally), today = Thu 24 Dec 2026.
const SPOKEN: (Omit<AudioCase, 'file' | 'text'> & { said: string })[] = [
  { said: 'کچن کا نلکا ٹپک رہا ہے، کل صبح کوئی آ جائے', category: ['plumber'], dayOffset: 1, timeSlot: 'MORNING' },
  { said: 'اے سی ٹھنڈا نہیں کر رہا، گیس چیک کروانی ہے، تین ہزار تک بجٹ ہے', category: ['ac-technician'], budgetMax: 3000 },
  { said: 'گیزر گرم پانی نہیں دے رہا', category: ['geyser-appliance-repair'] },
  { said: 'پنکھا بہت آواز کر رہا ہے، پرسوں شام کو آ جائیں', category: ['electrician'], dayOffset: 2, timeSlot: 'EVENING' },
  { said: 'ابھی فوراً کسی کو بھیجیں، گھر میں شارٹ سرکٹ ہو گیا ہے', category: ['electrician'], urgent: true, dayOffset: 0 },
  { said: 'کل نہیں، پرسوں دوپہر کو الماری کا دروازہ ٹھیک کروانا ہے', category: ['carpenter'], dayOffset: 2, timeSlot: 'AFTERNOON' },
  { said: 'مکان نمبر بیالیس میں دیوار پر رنگ کروانا ہے، ڈیڑھ سے دو ہزار', category: ['painter'], budgetMin: 1500, budgetMax: 2000 },
  { said: 'واشنگ مشین کا پانی نہیں نکل رہا', category: ['geyser-appliance-repair'] },
  { said: 'موبائل کی سکرین ٹوٹ گئی ہے', category: ['mobile-repair'] },
  { said: 'لیپ ٹاپ آن نہیں ہو رہا، جمعے کو دکھا دیں', category: ['computer-laptop-repair'], dayOffset: 1 },
  { said: 'دکان پر چار کیمرے لگوانے ہیں', category: ['cctv-installation'], budgetMin: null, budgetMax: null },
  { said: 'فریج کولنگ نہیں کر رہا', category: ['geyser-appliance-repair'] },
  { said: 'یو پی ایس کی بیٹری بدلوانی ہے، بجٹ پچیس ہزار', category: ['electrician'], budgetMax: 25000 },
  { said: 'باتھ روم کی نالی بند ہو گئی ہے، آج شام تک کوئی بھیج دیں', category: ['plumber'], dayOffset: 0, timeSlot: 'EVENING' },
  { said: 'اتوار کو صبح اے سی کی سروس کروانی ہے', category: ['ac-technician'], dayOffset: 3, timeSlot: 'MORNING' },
  { said: 'Mera AC cooling nahi kar raha, kal subah technician bhej dein', category: ['ac-technician'], dayOffset: 1, timeSlot: 'MORNING' },
  { said: 'Geyser ka pilot baar baar bujh jata hai', category: ['geyser-appliance-repair'] },
];

const VOICES = ['alloy', 'ash', 'coral', 'echo', 'sage', 'verse'];

async function synthesize(): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const cases: AudioCase[] = [];
  for (const [i, c] of SPOKEN.entries()) {
    const file = `case-${String(i + 1).padStart(2, '0')}.webm`;
    const raw = join(dir, `case-${i + 1}.mp3`);
    if (!existsSync(join(dir, file))) {
      const response = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini-tts',
          voice: VOICES[i % VOICES.length],
          input: c.said,
          instructions:
            'You are an ordinary person in Lahore leaving a quick WhatsApp voice note in everyday Pakistani Urdu. ' +
            'Casual, slightly hurried, natural Pakistani accent, not a news reader.',
          response_format: 'mp3',
        }),
      });
      if (!response.ok) throw new Error(`TTS failed: ${response.status} ${await response.text()}`);
      writeFileSync(raw, Buffer.from(await response.arrayBuffer()));
      // Phone-like: 16 kHz mono Opus, as the browser records it, with
      // a little room noise and a narrowed band.
      execFileSync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-i', raw,
        '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.02',
        '-filter_complex', '[0:a]highpass=f=200,lowpass=f=3800[v];[v][1:a]amix=inputs=2:duration=first:weights=1 1[a]',
        '-map', '[a]', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k',
        join(dir, file),
      ]);
    }
    cases.push({ ...c, file, text: c.said });
  }
  writeFileSync(join(dir, 'cases.json'), JSON.stringify(cases, null, 2));
  console.log(`${cases.length} voice notes in ${dir}`);
}

function engines(): SpeechEngine[] {
  const list: SpeechEngine[] = [];
  const groq = process.env.GROQ_API_KEY?.trim();
  const openai = process.env.OPENAI_API_KEY?.trim();
  if (groq) {
    list.push(
      groqEngine(groq, 'whisper-large-v3'),
      new OpenAiEngine(groq, 'whisper-large-v3-turbo', 'groq-turbo', 'https://api.groq.com/openai/v1', false),
    );
  }
  if (openai) {
    for (const model of (flag('openai') ?? 'gpt-4o-mini-transcribe,gpt-4o-transcribe,gpt-transcribe').split(',')) {
      list.push(new OpenAiEngine(openai, model, model));
    }
  }
  return list;
}

async function main() {
  if (args.includes('--synthesize')) await synthesize();
  const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as AudioCase[];

  const prisma = new PrismaService();
  await prisma.$connect();
  const modelId = process.env.AI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  const setup: ModelSetup = {
    name: 'main',
    provider: 'openai',
    modelId,
    model: createOpenAI({ apiKey: process.env.OPENAI_API_KEY ?? '' })(modelId),
    pricing: OPENAI_PRICING[modelId],
  };
  @Module({
    imports: [
      AiModule.forRoot({
        models: { main: { model: setup.model, pricing: setup.pricing, temperature: isReasoningModel(modelId) ? undefined : 0 } },
        defaults: { timeout: '40s', retry: { attempts: 2, backoff: { delay: '1s' } }, maxOutputTokens: 1_500 },
      }),
    ],
  })
  class EvalModule {}
  const app = await NestFactory.createApplicationContext(EvalModule, { logger: ['error', 'warn'] });
  const knowledge = new KnowledgeService(prisma);
  const budget = new AiBudgetService(prisma);
  const understanding = new JobUnderstandingService(prisma, knowledge, budget, [setup], app.get(AiService));
  const hints = await knowledge.sttHints();

  for (const engine of engines()) {
    let right = 0;
    let categoryRight = 0;
    let critical = 0;
    let failed = 0;
    const lines: string[] = [];
    // One at a time: free tiers are rate limited.
    for (const c of cases) {
      const audio = readFileSync(join(dir, c.file));
      try {
        const heard = await engine.transcribe({ audio, mimeType: 'audio/webm', language: 'ur', hints });
        const r = await understanding.understand({ text: heard.text || '…', userId: null, log: false }, GOLD_NOW);
        const s = scoreCase(c, r);
        if (!s.misses.length) right++;
        if (!s.misses.includes('category')) categoryRight++;
        critical += s.critical.length;
        if (s.misses.length || verbose) {
          lines.push(`  ${s.critical.length ? 'CRIT' : s.misses.length ? 'miss' : 'ok  '}  said:  ${c.said ?? c.text}\n        heard: ${heard.text}\n        ${s.misses.join(', ') || 'all right'}${s.critical.length ? ` | ${s.critical.join('; ')}` : ''}`);
        }
      } catch (error) {
        failed++;
        lines.push(`  ERROR ${c.file}: ${(error as Error).message.slice(0, 160)}`);
      }
    }
    const pct = (n: number) => `${Math.round((100 * n) / cases.length)}%`;
    console.log(`\n=== ${engine.name} (${engine.model}) ===`);
    console.log(`job fully right ${pct(right)} | category right ${pct(categoryRight)} | CRITICAL ${critical} | failed ${failed}`);
    if (lines.length) console.log(lines.join('\n'));
  }
  await app.close();
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
