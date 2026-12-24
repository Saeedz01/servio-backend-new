// Built-in worked examples. The few most similar to a request are
// shown to the model with it (KnowledgeService.similarExamples), next
// to approved examples learned from people's corrections (table
// ai_examples). Each one teaches a pattern that is easy to get wrong.

export interface ExampleExpectation {
  category: string | null;
  dayOffset: number | null;
  timeSlot: 'MORNING' | 'AFTERNOON' | 'EVENING' | null;
  urgent: boolean;
  budgetMin: number | null;
  budgetMax: number | null;
}

export interface WorkedExample {
  text: string;
  expected: ExampleExpectation;
  /** Why the example is there: shown to the model as a note. */
  note?: string;
}

const x = (
  text: string,
  expected: Partial<ExampleExpectation> & { category: string | null },
  note?: string,
): WorkedExample => ({
  text,
  expected: { dayOffset: null, timeSlot: null, urgent: false, budgetMin: null, budgetMax: null, ...expected },
  note,
});

export const BUILT_IN_EXAMPLES: readonly WorkedExample[] = [
  x('kitchen ka nalka tapak raha hai kal subah koi aa jaye', { category: 'plumber', dayOffset: 1, timeSlot: 'MORNING' }),
  x('gizer garam pani nahi de raha', { category: 'geyser-appliance-repair' }, '"gizer" is a mis-spelling of geyser'),
  x('AC ki gas khatam ho gayi hai cooling nahi kar raha 3 hazar tak budget hai', {
    category: 'ac-technician',
    budgetMax: 3000,
  }),
  x('pankhay se awaz aa rahi hai aur dheere chalta hai', { category: 'electrician' }),
  x('ghar mein shot circuit ho gaya hai abhi kisi ko bhejein', { category: 'electrician', dayOffset: 0, urgent: true }, '"shot" is short circuit; "abhi" means urgent'),
  x('کل نہیں، پرسوں شام کو الماری کا دروازہ ٹھیک کروانا ہے', { category: 'carpenter', dayOffset: 2, timeSlot: 'EVENING' }, '"not tomorrow" means it is NOT tomorrow: use the day that is meant'),
  x('makan number 42 mein deewar pe rang karwana hai dedh se do hazar', { category: 'painter', budgetMin: 1500, budgetMax: 2000 }, 'a house number is never a budget; "dedh se do hazar" is 1,500 to 2,000'),
  x('washing machine ka pani nahi nikal raha', { category: 'geyser-appliance-repair' }, 'washing machines are appliance repair, not plumbing'),
  x('AC se pani gir raha hai kamre mein', { category: 'ac-technician' }, 'water dripping from an AC is an AC job, not a plumbing job'),
  x('UPS ki battery change karwani hai', { category: 'electrician' }, 'a UPS battery is electrical, not mobile repair'),
  x('phone ki battery jaldi khatam ho jati hai', { category: 'mobile-repair' }),
  x('laptop on nahi ho raha jumme ko dikha dein', { category: 'computer-laptop-repair', dayOffset: 1 }, 'Friday is found in the calendar given with the request'),
  x('dukaan pe 4 camere lagwane hain', { category: 'cctv-installation' }, '4 is a number of cameras, not a budget'),
  x('My kitchen sink is blocked, need someone this evening, budget around 2000', {
    category: 'plumber',
    dayOffset: 0,
    timeSlot: 'EVENING',
    budgetMax: 2000,
  }),
  x('assalam o alaikum', { category: null }, 'a greeting only: not a service request yet'),
  x('kuch kaam hai ghar ka', { category: null }, 'too vague to choose a service: ask what needs fixing'),
  x('parde ki rod lagani hai aur do frame tangne hain', { category: 'handyman' }),
  x('Dharmewala mein AC ki service karwani hai kal', { category: 'ac-technician', dayOffset: 1 }, 'a named village or area goes in placeText ("Dharmewala"); never ask where the work is'),
  x('paanch sau rupay mein tonti badal dein', { category: 'plumber', budgetMax: 500 }, '"paanch sau" is 500'),
];
