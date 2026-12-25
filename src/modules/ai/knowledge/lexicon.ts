// Built-in local vocabulary: the words Pakistani customers use for
// home-service problems, in Roman Urdu, Urdu script and English, and
// the common ways speech recognition mis-hears them. It is given to
// the language model as a glossary and to speech-to-text as hint
// words. Learned and admin-added words (table ai_lexicon) are added
// to it at runtime by KnowledgeService.

export interface LexiconEntry {
  /** As people say or write it (lower case for Latin script). */
  term: string;
  /** What it means here, in plain English. */
  meaning: string;
  /** The service category it points to, when it points to one. */
  categorySlug?: string;
}

const e = (term: string, meaning: string, categorySlug?: string): LexiconEntry => ({ term, meaning, categorySlug });

export const BUILT_IN_LEXICON: readonly LexiconEntry[] = [
  // Plumbing
  e('nalka / nalkay / nal / نلکا / نل', 'water tap', 'plumber'),
  e('tonti / tooti / ٹونٹی', 'tap / faucet', 'plumber'),
  e('pani tapak raha / tapakna / ٹپک', 'water dripping (leak)', 'plumber'),
  e('leakage / leak / seepage / لیک', 'water leak', 'plumber'),
  e('seelan / seem / سیلن', 'damp wall from a water leak (plumber first, painter after)', 'plumber'),
  e('tanki / pani ki tanki / ٹینکی', 'water tank', 'plumber'),
  e('pani ki motor / motor / موٹر', 'water pump (plumber unless the wiring is the problem)', 'plumber'),
  e('pani nahi aa raha / پانی نہیں آ رہا', 'no water supply in taps', 'plumber'),
  e('nali / gutter / gatar / band / choke / نالی / گٹر', 'blocked drain or sewer', 'plumber'),
  e('flush / commode / kamod / washbasin / basin / sink / shower', 'bathroom fittings', 'plumber'),
  e('pipe phat gaya / pipe / پائپ', 'burst or broken pipe', 'plumber'),

  // Electrical
  e('bijli / current / کرنٹ / بجلی', 'electricity (an electrician job; a city-wide outage is not a job)', 'electrician'),
  e('short circuit / shot / shot circuit / شارٹ', 'short circuit', 'electrician'),
  e('wiring / wairing / تار', 'electrical wiring', 'electrician'),
  e('switch / socket / board / switch board / سوئچ', 'switch board', 'electrician'),
  e('breaker / mcb / fuse / trip', 'circuit breaker', 'electrician'),
  e('pankha / pankhay / fan / پنکھا', 'ceiling fan', 'electrician'),
  e('tube light / tubelight / bulb / light / بلب / لائٹ', 'lighting', 'electrician'),
  e('ups / u p s / inverter / battery / یو پی ایس', 'UPS / inverter backup power (electrician; a phone battery is mobile repair)', 'electrician'),
  e('meter / earthing / spark / چنگاری', 'meter, earthing, sparks', 'electrician'),

  // AC
  e('ac / a.c / اے سی / split / inverter ac', 'air conditioner', 'ac-technician'),
  e('gas / gas refill / gas khatam / گیس', 'AC gas refill (when about an AC; gas for a geyser is geyser repair)', 'ac-technician'),
  e('cooling nahi / thanda nahi kar raha / ٹھنڈا نہیں', 'AC not cooling', 'ac-technician'),
  e('compressor / outdoor / indoor unit / AC service / dhulai', 'AC parts and service', 'ac-technician'),

  // Carpentry
  e('lakri / لکڑی', 'wood', 'carpenter'),
  e('darwaza / darwaaza / دروازہ', 'door (wooden door work)', 'carpenter'),
  e('almari / almaari / الماری / cupboard / wardrobe', 'wardrobe', 'carpenter'),
  e('kundi / chitkani / qabza / kabza / کنڈی / قبضہ', 'door latch, bolt, hinge', 'carpenter'),
  e('daraz / drawer / palang / bed / cabinet', 'furniture parts', 'carpenter'),

  // Painting
  e('rang / rang-o-rogan / paint / رنگ', 'paint, painting', 'painter'),
  e('safedi / whitewash / chuna / سفیدی', 'whitewash', 'painter'),
  e('distemper / putty / texture / emulsion', 'wall finishing', 'painter'),
  e('polish / پالش', 'wood or furniture polish', 'painter'),

  // Geyser & appliances
  e('geyser / gizer / geezer / gyser / گیزر', 'water heater', 'geyser-appliance-repair'),
  e('garam pani nahi / گرم پانی نہیں', 'no hot water (geyser)', 'geyser-appliance-repair'),
  e('pilot / thermostat / burner', 'geyser parts', 'geyser-appliance-repair'),
  e('washing machine / machine / مشین', 'washing machine', 'geyser-appliance-repair'),
  e('fridge / frij / refrigerator / freezer / فریج', 'fridge', 'geyser-appliance-repair'),
  e('microwave / oven / istri / iron / dispenser', 'small appliances', 'geyser-appliance-repair'),

  // Mobile
  e('mobile / phone / فون / موبائل', 'mobile phone', 'mobile-repair'),
  e('screen toot gayi / touch nahi chal raha / LCD', 'broken phone screen', 'mobile-repair'),
  e('charging nahi / charging port / charger', 'phone charging problem', 'mobile-repair'),

  // Computer
  e('laptop / computer / pc / لیپ ٹاپ', 'laptop or computer', 'computer-laptop-repair'),
  e('window / windows / software dalwana', 'Windows installation', 'computer-laptop-repair'),
  e('hard disk / ram / keyboard / virus / on nahi ho raha', 'computer parts and faults', 'computer-laptop-repair'),

  // CCTV
  e('cctv / camera / کیمرہ / security camera', 'CCTV camera', 'cctv-installation'),
  e('dvr / nvr / recording', 'CCTV recorder', 'cctv-installation'),

  // Handyman
  e('chota mota kaam / har kaam / mazdoor / labour', 'general small jobs or labour', 'handyman'),
  e('parda / curtain rod / frame lagana / drill / tangna', 'fitting and hanging things', 'handyman'),
  e('shifting / saman uthana', 'moving things', 'handyman'),

  // Time words
  e('abhi / foran / fauran / jaldi / emergency / ابھی / فوراً', 'right now, urgent'),
  e('aaj / aj / آج', 'today'),
  e('kal / کل', 'tomorrow (in a request for work, kal means tomorrow)'),
  e('parson / parsoon / پرسوں', 'the day after tomorrow'),
  e('agle hafte / aglay haftay / اگلے ہفتے', 'next week'),
  e('subah / subha / صبح', 'morning'),
  e('dopahar / dopehar / دوپہر', 'afternoon'),
  e('shaam / sham / raat / شام / رات', 'evening'),
  e('peer / pir / somwar / پیر', 'Monday'),
  e('mangal / منگل', 'Tuesday'),
  e('budh / بدھ', 'Wednesday'),
  e('jumerat / جمعرات', 'Thursday'),
  e('jumma / jumme / جمعہ', 'Friday'),
  e('hafta / haftay ko / ہفتہ', 'Saturday (also means "week")'),
  e('itwar / itwaar / اتوار', 'Sunday'),

  // Money words
  e('sau / سو', 'hundred (paanch sau = 500)'),
  e('hazar / hazaar / ہزار', 'thousand (do hazar = 2,000)'),
  e('dedh hazar / ڈیڑھ ہزار', '1,500'),
  e('dhai hazar / ڈھائی ہزار', '2,500'),
  e('sadhe / ساڑھے', 'and a half (sadhe teen hazar = 3,500)'),
  e('lakh / لاکھ', 'hundred thousand'),
  e('budget / rupay / rupees / rs / روپے', 'money, budget'),
];

/** Short words for the speech-to-text prompt, which works best with a plain list. */
export function sttHintWords(entries: readonly LexiconEntry[], limit = 60): string[] {
  const words: string[] = [];
  for (const entry of entries) {
    if (!entry.categorySlug) continue;
    for (const part of entry.term.split('/')) {
      const word = part.trim();
      // Latin-script words only: the transcriber writes Urdu script
      // on its own, and the hint is about spelling English loan words.
      if (word && /^[a-z0-9 .'-]+$/i.test(word) && !words.includes(word)) words.push(word);
    }
  }
  return words.slice(0, limit);
}
