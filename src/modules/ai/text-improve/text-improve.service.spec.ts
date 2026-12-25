import { AiModule, AiService } from '@nestjs/ai';
import { FakeModel } from '@nestjs/ai/testing';
import { Test } from '@nestjs/testing';
import type { ModelSetup } from '../ai-models.js';
import type { AiBudgetService } from '../usage/ai-budget.service.js';
import { checkRewrite, numbersIn, urduShare } from './checks.js';
import { TextImproveService } from './text-improve.service.js';

async function setup(main: FakeModel) {
  const moduleRef = await Test.createTestingModule({
    imports: [AiModule.forRoot({ models: { main: { model: main } } as never, defaults: { timeout: 200, retry: { attempts: 1 } } })],
  }).compile();
  const budget = { canSpend: vi.fn().mockResolvedValue(true), record: vi.fn() };
  const setups = [{ name: 'main', provider: 'openai', modelId: 'fake' }] as ModelSetup[];
  return new TextImproveService(budget as unknown as AiBudgetService, setups, moduleRef.get(AiService));
}

const hasContact = (t: string) => /\d{7,}/.test(t);

describe('rewrite checks', () => {
  it('reads Urdu digits as numbers', () => {
    expect([...numbersIn('۱۰ saal, 5 din')]).toEqual(['10', '5']);
  });

  it('tells Urdu script from Roman Urdu', () => {
    expect(urduShare('میں پلمبر ہوں')).toBe(1);
    expect(urduShare('main plumber hoon')).toBe(0);
  });

  it('accepts a polished rewrite', () => {
    expect(checkRewrite('main plumbr hu 10 saal', 'Main plumber hoon, 10 saal ka tajurba hai.', { maxLength: 200, hasContact })).toBeNull();
  });

  it('rejects invented numbers, a changed script, contacts and overlong text', () => {
    const opts = { maxLength: 40, hasContact };
    expect(checkRewrite('main plumber hu', 'Main 15 saal se plumber hoon.', opts)).toBe('new_number');
    expect(checkRewrite('main plumber hu', 'میں پلمبر ہوں۔', opts)).toBe('script_changed');
    expect(checkRewrite('main plumber hu', 'Main plumber hoon, call 03001234567', { ...opts, maxLength: 200 })).toBe('new_number');
    expect(checkRewrite('call 03001234567', 'Call 03001234567', opts)).toBe('contact');
    expect(checkRewrite('a', 'x'.repeat(41), opts)).toBe('too_long');
  });
});

describe('TextImproveService', () => {
  it('returns the polished words', async () => {
    const main = new FakeModel([{ object: { text: 'Main plumber hoon. Nalkay aur tankiyan theek karta hoon.' } }]);
    const service = await setup(main);
    const result = await service.improve({ text: 'main plumbr hu nalkay tanki theek krta', kind: 'about', userId: 'u1' });
    expect(result).toEqual({ text: 'Main plumber hoon. Nalkay aur tankiyan theek karta hoon.', changed: true });
  });

  it('keeps the original when the rewrite invents a fact', async () => {
    const main = new FakeModel([{ object: { text: 'Main 20 saal se plumber hoon.' } }]);
    const service = await setup(main);
    const result = await service.improve({ text: 'main plumber hu', kind: 'about', userId: 'u1' });
    expect(result).toMatchObject({ text: 'main plumber hu', changed: false, problem: 'new_number' });
  });

  it('never sends a phone number to the model', async () => {
    const main = new FakeModel([{ object: { text: 'Main plumber hoon.' } }]);
    const service = await setup(main);
    await service.improve({ text: 'main plumber hu 0300 1234567', kind: 'about', userId: 'u1' });
    expect(main.lastCall?.lastUserMessage).not.toMatch(/1234567/);
  });
});
