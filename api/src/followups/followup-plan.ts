/**
 * PDF section 11. Pure rules, unit tested: which touches a stage gets, when they are due,
 * and the quiet hours. Every touch adds something new, it is never just "checking in".
 */
const H = 3_600_000;
const D = 24 * H;

export interface TouchPlan {
  key: string;
  delayMs: number;
  /** The last touch closes the chat and moves the lead to Lost. */
  close?: boolean;
}

export const SEQUENCES: Record<string, TouchPlan[]> = {
  NEW: [
    { key: 'start_button', delayMs: 2 * H },
    { key: 'best_pieces', delayMs: 1 * D },
    { key: 'review', delayMs: 3 * D },
    { key: 'slot_note', delayMs: 7 * D },
    { key: 'close', delayMs: 14 * D, close: true },
  ],
  QUALIFYING: [
    { key: 'missing_question', delayMs: 1 * H },
    { key: 'need_to_price', delayMs: 1 * D },
    { key: 'similar_work', delayMs: 3 * D },
    { key: 'final_nudge', delayMs: 7 * D },
    { key: 'close', delayMs: 10 * D, close: true },
  ],
  QUOTED: [
    { key: 'quote_questions', delayMs: 4 * H },
    { key: 'quote_objection', delayMs: 1 * D },
    // Placed 4 hours before the price hold ends, see planTouches.
    { key: 'hold_ends', delayMs: 2 * D },
    { key: 'lower_tier', delayMs: 5 * D },
    { key: 'close_offers', delayMs: 10 * D, close: true },
  ],
  AWAITING_PAYMENT: [
    { key: 'pay_reminder', delayMs: 4 * H },
    { key: 'pay_help', delayMs: 1 * D },
    { key: 'pay_last', delayMs: 3 * D },
    { key: 'lower_tier', delayMs: 5 * D },
    { key: 'close_offers', delayMs: 10 * D, close: true },
  ],
  NURTURE: [
    { key: 'best_pieces', delayMs: 7 * D },
    { key: 'review', delayMs: 14 * D },
    { key: 'nurture_tier', delayMs: 21 * D },
    { key: 'slot_note', delayMs: 28 * D },
    { key: 'close', delayMs: 35 * D, close: true },
  ],
  // A sketch or colour preview waits for the client (PDF section 11: sketch sent, no feedback).
  IN_PRODUCTION: [
    { key: 'review_1', delayMs: 1 * D },
    { key: 'review_2', delayMs: 3 * D },
    { key: 'review_silence', delayMs: 5 * D },
    { key: 'auto_approve', delayMs: 7 * D },
  ],
  DELIVERED: [
    { key: 'review_request', delayMs: 3 * D },
    { key: 'merch', delayMs: 14 * D },
    { key: 'referral', delayMs: 30 * D },
    { key: 'repeat', delayMs: 90 * D },
  ],
};

export const TOUCH_LABEL: Record<string, string> = {
  start_button: 'Tap to start',
  best_pieces: '3 best pieces',
  review: 'Client review',
  slot_note: 'Slot note',
  close: 'Closing message',
  missing_question: 'Missing question',
  need_to_price: 'Needed to price',
  similar_work: 'Similar finished work',
  final_nudge: 'Final nudge',
  quote_questions: 'Any questions',
  quote_objection: 'Top objection',
  hold_ends: 'Price hold ends today',
  lower_tier: 'Lower tier',
  close_offers: 'Close with offers',
  pay_reminder: 'Payment reminder',
  pay_help: 'Payment help',
  pay_last: 'Last payment nudge',
  nurture_tier: 'Simpler option',
  review_request: 'Review request',
  review_1: 'Preview reminder',
  review_2: 'Second preview reminder',
  review_silence: 'Silence means approved',
  auto_approve: 'Approved by silence',
  merch: 'Merch upsell',
  referral: 'Referral code',
  repeat: 'Repeat offer',
  checkout: 'Cart reminder',
  occasion: 'Occasion reminder',
  referral_thanks: 'Referral reward',
};

/**
 * Phase 9: touches that do not belong to a lead stage. They are planned by the growth engine,
 * keep their own reference (ref_id), and are not cancelled when a new stage plan starts.
 */
export const GROWTH_STAGES = ['CHECKOUT', 'OCCASION', 'REFERRAL'];

/** Minutes after midnight for "HH:MM". */
function minutes(clock: string) {
  const [h, m] = clock.split(':').map(Number);
  return h * 60 + m;
}

function partsIn(timeZone: string, at: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

export function safeZone(timeZone: string | null | undefined, country?: string | null) {
  const byCountry: Record<string, string> = {
    PK: 'Asia/Karachi', GB: 'Europe/London', US: 'America/New_York', AE: 'Asia/Dubai', SA: 'Asia/Riyadh',
    IN: 'Asia/Kolkata', CA: 'America/Toronto', AU: 'Australia/Sydney', DE: 'Europe/Berlin', QA: 'Asia/Qatar',
  };
  const zone = timeZone || (country ? byCountry[country.toUpperCase()] : undefined) || 'Asia/Karachi';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone;
  } catch {
    return 'Asia/Karachi';
  }
}

/** Moves a time into the send window (10:00 to 21:00 by default) in the client's time zone. */
export function intoWindow(at: Date, timeZone: string, start = '10:00', end = '21:00') {
  const from = minutes(start);
  const to = minutes(end);
  const now = partsIn(timeZone, at);
  if (now >= from && now < to) return at;
  const wait = now < from ? from - now : 24 * 60 - now + from;
  const moved = new Date(at.getTime() + wait * 60_000);
  // Round to the minute so it lands exactly on the window start.
  moved.setUTCSeconds(0, 0);
  return moved;
}

export function inWindow(at: Date, timeZone: string, start = '10:00', end = '21:00') {
  const now = partsIn(timeZone, at);
  return now >= minutes(start) && now < minutes(end);
}

export interface PlannedTouch {
  key: string;
  touch_no: number;
  scheduled_at: Date;
  close: boolean;
}

/**
 * The touches for one waiting period. Limited to the maximum per stage: when the list is cut,
 * the last kept touch becomes the closing one for stages that close.
 */
export function planTouches(
  stage: string,
  anchor: Date,
  options: {
    timeZone: string;
    start: string;
    end: string;
    maxTouches: number;
    quoteValidUntil?: Date | null;
    links?: { portfolio?: string; reviews?: string; shop?: string };
  },
): PlannedTouch[] {
  // A touch that would show a link we do not have is left out, so no touch is empty.
  const needs: Record<string, 'portfolio' | 'reviews' | 'shop'> = {
    best_pieces: 'portfolio',
    similar_work: 'portfolio',
    review: 'reviews',
    review_request: 'reviews',
    merch: 'shop',
  };
  const sequence = (SEQUENCES[stage] ?? []).filter((touch) => !needs[touch.key] || Boolean(options.links?.[needs[touch.key]]));
  if (!sequence.length) return [];
  const closes = sequence.some((touch) => touch.close);
  let list = sequence
    .map((touch) => {
      let due = new Date(anchor.getTime() + touch.delayMs);
      if (touch.key === 'hold_ends') {
        if (!options.quoteValidUntil) return null;
        due = new Date(options.quoteValidUntil.getTime() - 4 * H);
        // At night, send it earlier (the evening before) instead of after the price has expired.
        for (let step = 0; step < 24 && !inWindow(due, options.timeZone, options.start, options.end); step += 1) {
          due = new Date(due.getTime() - H);
        }
        // Too close to the earlier touches, or already over: skip it.
        if (due.getTime() < anchor.getTime() + 1 * D + H) return null;
      }
      return { ...touch, due };
    })
    .filter((touch): touch is TouchPlan & { due: Date } => touch !== null);
  const max = Math.max(1, options.maxTouches);
  if (list.length > max) {
    list = list.slice(0, max);
    if (closes) list[list.length - 1] = { ...list[list.length - 1], key: stage === 'QUOTED' || stage === 'AWAITING_PAYMENT' ? 'close_offers' : 'close', close: true };
  }
  return list.map((touch, index) => ({
    key: touch.key,
    touch_no: index + 1,
    scheduled_at: intoWindow(touch.due, options.timeZone, options.start, options.end),
    close: Boolean(touch.close),
  }));
}

type Lang = 'en' | 'ur-Latn' | 'ur';

const TEXT: Record<string, Record<Lang, string>> = {
  start_button: {
    en: 'Hi again! Just reply with the artwork you have in mind, for example portrait, character art or illustration, and I will guide you from there.',
    'ur-Latn': 'Dobara salam! Bas bata dein aap ko kaisa artwork chahiye, jaise portrait, character art ya illustration, aur main aage rehnumai karunga.',
    ur: 'دوبارہ سلام! بس بتا دیں آپ کو کیسا آرٹ ورک چاہیے، جیسے پورٹریٹ، کیریکٹر آرٹ یا الیسٹریشن، اور میں آگے رہنمائی کروں گا۔',
  },
  best_pieces: {
    en: 'Here are some of our favourite recent pieces, all hand-made by our artists: {portfolio} Tell me if one of these styles feels right for you.',
    'ur-Latn': 'Yeh hamare artists ke haath se banaye kuch behtareen kaam hain: {portfolio} Bataiye in mein se kaunsa style aap ko pasand aaya.',
    ur: 'یہ ہمارے آرٹسٹس کے ہاتھ سے بنائے کچھ بہترین کام ہیں: {portfolio} بتائیے ان میں سے کون سا انداز آپ کو پسند آیا۔',
  },
  review: {
    en: 'See what our clients say about their artwork: {reviews} Whenever you are ready, I can help you plan yours.',
    'ur-Latn': 'Dekhiye hamare clients apne artwork ke baare mein kya kehte hain: {reviews} Jab aap tayyar hon, main aap ka artwork plan karne mein madad karunga.',
    ur: 'دیکھیے ہمارے کلائنٹس اپنے آرٹ ورک کے بارے میں کیا کہتے ہیں: {reviews} جب آپ تیار ہوں، میں مدد کروں گا۔',
  },
  slot_note: {
    en: 'Our artists\' calendar for the coming weeks is filling up. If you need a piece by a special date, message us and we will plan a slot for you.',
    'ur-Latn': 'Agle kuch hafton ke liye hamare artists ka schedule bhar raha hai. Agar kisi khaas tareekh tak artwork chahiye to message karein, hum aap ke liye waqt rakh lenge.',
    ur: 'اگلے کچھ ہفتوں کے لیے ہمارے آرٹسٹس کا شیڈول بھر رہا ہے۔ کسی خاص تاریخ تک آرٹ ورک چاہیے تو پیغام کریں۔',
  },
  close: {
    en: 'I will close this chat for now so we do not disturb you. Whenever you want custom artwork, just message us here. {shop}',
    'ur-Latn': 'Aap ko pareshan na karne ke liye main abhi yeh chat band kar raha hun. Jab bhi custom artwork chahiye, yahan message kar dein. {shop}',
    ur: 'آپ کو پریشان نہ کرنے کے لیے میں ابھی یہ چیٹ بند کر رہا ہوں۔ جب بھی آرٹ ورک چاہیے، یہاں پیغام کر دیں۔ {shop}',
  },
  missing_question: { en: '{missing}', 'ur-Latn': '{missing}', ur: '{missing}' },
  need_to_price: {
    en: 'To give you an exact price I only need one more thing: {missing}',
    'ur-Latn': 'Exact price batane ke liye mujhe bas ek cheez aur chahiye: {missing}',
    ur: 'درست قیمت بتانے کے لیے مجھے بس ایک چیز اور چاہیے: {missing}',
  },
  similar_work: {
    en: 'Here is similar finished work by our artists: {portfolio} {missing}',
    'ur-Latn': 'Yeh hamare artists ka milta julta mukammal kaam hai: {portfolio} {missing}',
    ur: 'یہ ہمارے آرٹسٹس کا ملتا جلتا مکمل کام ہے: {portfolio} {missing}',
  },
  final_nudge: {
    en: 'Shall we continue with your {art}? Just answer this and we can start: {missing}',
    'ur-Latn': 'Kya hum aap ka {art} aage barhayein? Bas is ka jawab de dein aur hum shuru kar dete hain: {missing}',
    ur: 'کیا ہم آپ کا {art} آگے بڑھائیں؟ بس اس کا جواب دے دیں: {missing}',
  },
  quote_questions: {
    en: 'Do you have any questions about your quote? You can read it again here: {link}',
    'ur-Latn': 'Kya aap ko apne quote ke baare mein koi sawal hai? Yahan dobara dekh sakte hain: {link}',
    ur: 'کیا آپ کو اپنے کوٹ کے بارے میں کوئی سوال ہے؟ یہاں دوبارہ دیکھ سکتے ہیں: {link}',
  },
  quote_objection: {
    en: 'Many clients ask what the price covers: a hand-made piece by a real artist, revisions, and a high resolution file. If something in the quote does not fit, tell me and the team will adjust the scope.',
    'ur-Latn': 'Aksar clients poochte hain ke price mein kya shamil hai: asli artist ka haath se bana kaam, revisions aur high resolution file. Agar quote mein kuch theek na lage to bata dein, team scope badal degi.',
    ur: 'اکثر کلائنٹس پوچھتے ہیں کہ قیمت میں کیا شامل ہے: اصلی آرٹسٹ کا ہاتھ سے بنا کام، ریویژنز اور ہائی ریزولوشن فائل۔ کچھ ٹھیک نہ لگے تو بتا دیں۔',
  },
  hold_ends: {
    en: 'Your quoted price is held until today, {valid}. To keep it, reply AGREE or open: {link}',
    'ur-Latn': 'Aap ki quote wali price aaj {valid} tak hai. Ise rakhne ke liye AGREE likhein ya yeh kholein: {link}',
    ur: 'آپ کی کوٹ والی قیمت آج {valid} تک ہے۔ اسے رکھنے کے لیے AGREE لکھیں یا یہ کھولیں: {link}',
  },
  lower_tier: {
    en: 'If the budget is the concern, we can make a simpler version, for example the Basic tier or a headshot. Reply and the team will send a new quote.',
    'ur-Latn': 'Agar budget ka masla hai to hum simple version bana sakte hain, jaise Basic tier ya sirf headshot. Jawab dein, team naya quote bhej degi.',
    ur: 'اگر بجٹ کا مسئلہ ہے تو ہم سادہ ورژن بنا سکتے ہیں، جیسے بیسک ٹیئر یا صرف ہیڈشاٹ۔ جواب دیں، ٹیم نیا کوٹ بھیج دے گی۔',
  },
  close_offers: {
    en: 'I will close this quote for now. Our current offers and ready designs are here: {shop} Message us anytime to start again.',
    'ur-Latn': 'Main abhi yeh quote band kar raha hun. Hamari offers aur ready designs yahan hain: {shop} Jab chahein dobara message karein.',
    ur: 'میں ابھی یہ کوٹ بند کر رہا ہوں۔ ہماری آفرز اور ریڈی ڈیزائن یہاں ہیں: {shop} جب چاہیں دوبارہ پیغام کریں۔',
  },
  pay_reminder: {
    en: 'Thank you for agreeing to the quote. You can pay {upfront} here: {link} Once it is paid, the artist starts.',
    'ur-Latn': 'Quote manzoor karne ka shukriya. Aap {upfront} yahan pay kar sakte hain: {link} Payment ke baad artist kaam shuru kar dega.',
    ur: 'کوٹ منظور کرنے کا شکریہ۔ آپ {upfront} یہاں ادا کر سکتے ہیں: {link} ادائیگی کے بعد آرٹسٹ کام شروع کر دے گا۔',
  },
  pay_help: {
    en: 'Need help with the payment? You can pay online, or by bank transfer or Easypaisa and send the screenshot here. Details: {link}',
    'ur-Latn': 'Payment mein madad chahiye? Online pay kar sakte hain, ya bank transfer ya Easypaisa se kar ke screenshot yahan bhej dein. Tafseel: {link}',
    ur: 'ادائیگی میں مدد چاہیے؟ آن لائن ادا کریں، یا بینک یا ایزی پیسہ سے ادا کر کے اسکرین شاٹ یہاں بھیج دیں: {link}',
  },
  pay_last: {
    en: 'Your booking is ready to start as soon as the payment of {upfront} is done: {link}',
    'ur-Latn': 'Jaise hi {upfront} ki payment ho, aap ki booking shuru ho jayegi: {link}',
    ur: 'جیسے ہی {upfront} کی ادائیگی ہو، آپ کی بکنگ شروع ہو جائے گی: {link}',
  },
  nurture_tier: {
    en: 'We also make simpler, smaller pieces, such as a single headshot in the Basic tier. Tell me if you would like to see the options.',
    'ur-Latn': 'Hum simple aur chhote artwork bhi banate hain, jaise Basic tier mein ek headshot. Options dekhne hon to bata dein.',
    ur: 'ہم سادہ اور چھوٹے آرٹ ورک بھی بناتے ہیں، جیسے بیسک ٹیئر میں ایک ہیڈشاٹ۔ آپشنز دیکھنے ہوں تو بتا دیں۔',
  },
  review_1: {
    en: 'A reminder: your {kind} is ready to review here: {link} Please approve it, or tell us what to change.',
    'ur-Latn': 'Yaad dehani: aap ka {kind} yahan review ke liye tayyar hai: {link} Approve karein ya batayein kya badalna hai.',
    ur: 'یاد دہانی: آپ کا {kind} یہاں دیکھنے کے لیے تیار ہے: {link} منظور کریں یا بتائیں کیا بدلنا ہے۔',
  },
  review_2: {
    en: 'Your artist is waiting for your answer on the {kind}: {link}',
    'ur-Latn': 'Aap ka artist {kind} par aap ke jawab ka intezar kar raha hai: {link}',
    ur: 'آپ کا آرٹسٹ {kind} پر آپ کے جواب کا انتظار کر رہا ہے: {link}',
  },
  review_silence: {
    en: 'If we do not hear from you in 2 days, the {kind} counts as approved, as in our terms, and the artist will continue: {link}',
    'ur-Latn': 'Agar 2 din mein jawab na aaya to terms ke mutabiq {kind} approve samjha jayega aur artist aage kaam karega: {link}',
    ur: 'اگر 2 دن میں جواب نہ آیا تو شرائط کے مطابق {kind} منظور سمجھا جائے گا: {link}',
  },
  auto_approve: { en: 'auto', 'ur-Latn': 'auto', ur: 'auto' },
  review_request: {
    en: 'We hope you love your artwork! Would you leave a short review? It helps our artists a lot. {reviews}',
    'ur-Latn': 'Umeed hai aap ko artwork pasand aaya! Kya aap ek chhota sa review de denge? Is se hamare artists ki bahut madad hoti hai. {reviews}',
    ur: 'امید ہے آپ کو آرٹ ورک پسند آیا! کیا آپ ایک مختصر ریویو دے دیں گے؟ {reviews}',
  },
  merch: {
    en: 'Your artwork can also be printed on mugs, shirts, posters and frames. See how it looks and the prices here: {merch}',
    'ur-Latn': 'Aap ka artwork mugs, shirts, posters aur frames par bhi print ho sakta hai. Yahan dekhiye kaisa lagega aur qeemat: {merch}',
    ur: 'آپ کا آرٹ ورک مگ، شرٹ، پوسٹر اور فریم پر بھی پرنٹ ہو سکتا ہے۔ یہاں دیکھیں کیسا لگے گا اور قیمت: {merch}',
  },
  referral: {
    en: 'Know someone who would love custom artwork? Share your code {ref}. They get {ref_discount} off their first order, and you get {ref_reward} off your next one.',
    'ur-Latn': 'Kisi ko custom artwork pasand aayega? Apna code {ref} share karein. Unhein pehle order par {ref_discount} discount milega, aur aap ko agle order par {ref_reward}.',
    ur: 'کسی کو کسٹم آرٹ ورک پسند آئے گا؟ اپنا کوڈ {ref} شیئر کریں۔ انہیں پہلے آرڈر پر {ref_discount} رعایت ملے گی، اور آپ کو اگلے آرڈر پر {ref_reward}۔',
  },
  referral_plain: {
    en: 'Know someone who would love custom artwork? Share your code {ref}. When they order, they just mention it.',
    'ur-Latn': 'Kisi ko custom artwork pasand aayega? Apna code {ref} share karein. Order karte waqt woh bas yeh code bata dein.',
    ur: 'کسی کو کسٹم آرٹ ورک پسند آئے گا؟ اپنا کوڈ {ref} شیئر کریں۔ آرڈر کرتے وقت وہ بس یہ کوڈ بتا دیں۔',
  },
  checkout: {
    en: 'You left {items} in your cart. It is still saved for you here: {checkout}',
    'ur-Latn': 'Aap ne cart mein {items} chhoda tha. Yeh abhi bhi aap ke liye save hai: {checkout}',
    ur: 'آپ نے کارٹ میں {items} چھوڑا تھا۔ یہ ابھی بھی آپ کے لیے محفوظ ہے: {checkout}',
  },
  occasion: {
    en: '{occasion} is coming up on {date}. Would you like a new custom artwork for it this year? Our artists need about 3 weeks, so now is a good time to start. Just reply here.',
    'ur-Latn': '{occasion} {date} ko aa raha hai. Kya is saal ke liye naya custom artwork chahiye? Hamare artists ko taqreeban 3 hafte lagte hain, is liye abhi shuru karna behtar hai. Bas yahan jawab dein.',
    ur: '{occasion} {date} کو آ رہا ہے۔ کیا اس سال کے لیے نیا کسٹم آرٹ ورک چاہیے؟ ہمارے آرٹسٹس کو تقریباً 3 ہفتے لگتے ہیں، اس لیے ابھی شروع کرنا بہتر ہے۔ بس یہاں جواب دیں۔',
  },
  referral_thanks: {
    en: 'Good news: a friend you referred has booked their artwork. Thank you! You get {ref_reward} off your next order. Just message us when you want it.',
    'ur-Latn': 'Khushkhabri: aap ke refer kiye hue dost ne apna artwork book kar liya hai. Shukriya! Aap ko agle order par {ref_reward} discount milega. Jab chahein message kar dein.',
    ur: 'خوشخبری: آپ کے ریفر کیے ہوئے دوست نے اپنا آرٹ ورک بک کر لیا ہے۔ شکریہ! آپ کو اگلے آرڈر پر {ref_reward} رعایت ملے گی۔',
  },
  repeat: {
    en: 'Planning another gift or a new piece? We would love to make it. Just message us here.',
    'ur-Latn': 'Koi aur gift ya naya artwork soch rahe hain? Hamein bana kar khushi hogi. Bas yahan message karein.',
    ur: 'کوئی اور تحفہ یا نیا آرٹ ورک سوچ رہے ہیں؟ ہمیں بنا کر خوشی ہوگی۔ بس یہاں پیغام کریں۔',
  },
};

const MISSING: Record<string, Record<Lang, string>> = {
  art_type: {
    en: 'What kind of artwork would you like: portrait, character art or illustration?',
    'ur-Latn': 'Aap ko kis tarah ka artwork chahiye: portrait, character art ya illustration?',
    ur: 'آپ کو کس طرح کا آرٹ ورک چاہیے: پورٹریٹ، کیریکٹر آرٹ یا الیسٹریشن؟',
  },
  purpose: { en: 'Is it a gift, for yourself, or for business use?', 'ur-Latn': 'Yeh gift hai, apne liye hai, ya business ke liye?', ur: 'یہ تحفہ ہے، اپنے لیے ہے، یا کاروبار کے لیے؟' },
  references: { en: 'Could you send a clear reference photo?', 'ur-Latn': 'Kya aap ek saaf reference photo bhej sakte hain?', ur: 'کیا آپ ایک صاف حوالہ تصویر بھیج سکتے ہیں؟' },
  deadline: { en: 'By which date do you need it?', 'ur-Latn': 'Aap ko yeh kis tareekh tak chahiye?', ur: 'آپ کو یہ کس تاریخ تک چاہیے؟' },
  budget_tier: {
    en: 'Which tier suits you: Basic, Standard or Premium?',
    'ur-Latn': 'Aap ke liye kaun sa tier theek hai: Basic, Standard ya Premium?',
    ur: 'آپ کے لیے کون سا ٹیئر ٹھیک ہے: بیسک، اسٹینڈرڈ یا پریمیم؟',
  },
  style: {
    en: 'Which style do you like: realistic, cartoon, watercolor or something else?',
    'ur-Latn': 'Aap ko kaunsa style pasand hai: realistic, cartoon, watercolor ya kuch aur?',
    ur: 'آپ کو کون سا انداز پسند ہے: حقیقی، کارٹون، واٹر کلر یا کچھ اور؟',
  },
};

function lang(language: string | null | undefined): Lang {
  return language === 'ur-Latn' || language === 'ur' ? language : 'en';
}

/** Fills a touch. Empty links are removed so no blank placeholder reaches the client. */
export function touchText(key: string, language: string | null | undefined, values: Record<string, string>) {
  const l = lang(language);
  const missing = values.missing_field ? MISSING[values.missing_field]?.[l] ?? '' : '';
  const template = TEXT[key]?.[l] ?? TEXT[key]?.en ?? '';
  return template
    .replace(/\{(\w+)\}/g, (_, name: string) => (name === 'missing' ? missing : (values[name] ?? '')))
    .replace(/\s+/g, ' ')
    .replace(/\s+([.?!:])/g, '$1')
    .replace(/:\s*$/, '.')
    .trim();
}

/** A short code for referrals, the same every time for one lead. */
export function referralCode(leadId: string) {
  return `DMW-${leadId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}
