export type ImproveKind = 'about' | 'note';

const PURPOSE: Record<ImproveKind, string> = {
  about:
    'It is the "about me" of a home-services worker (plumber, electrician, AC technician...) on Servio, a marketplace in Pakistan. Customers read it before hiring.',
  note: 'It is a short note a worker sends with a price offer for one job. The customer reads it next to the price.',
};

export function improveInstructions(kind: ImproveKind, maxLength: number): string {
  return [
    'You polish text that a person wrote about their own work.',
    PURPOSE[kind],
    '',
    'Rules:',
    '1. Write in the SAME language and script as the text: Urdu script stays Urdu script, Roman Urdu stays Roman Urdu, English stays English. Never translate.',
    '2. Keep every fact and add none. Do not invent years of experience, prices, brands, places, certificates, guarantees or promises. Every number in your text must appear in the original.',
    '3. Fix spelling, grammar and punctuation. Make it clear, polite and confident, in short sentences. Speak as the worker ("main", "I").',
    '4. Remove phone numbers, WhatsApp, emails, links and social media handles. Customers contact workers only through Servio.',
    '5. No emojis, no hashtags, no marketing slogans, no lists of keywords.',
    `6. At most ${maxLength} characters. Do not make it much longer than the original.`,
    '7. If the text is already good, return it with only small fixes.',
  ].join('\n');
}

export function improvePrompt(text: string, categoryName?: string): string {
  return [categoryName ? `Work type: ${categoryName}` : null, 'Text:', '"""', text, '"""'].filter(Boolean).join('\n');
}
