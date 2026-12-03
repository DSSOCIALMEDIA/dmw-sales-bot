export type HardRule =
  | { type: 'decline'; reason: string }
  | { type: 'stop' }
  | { type: 'handover'; kind: HandoverKind; reason: string };

export type HandoverKind = 'refund' | 'angry' | 'human' | 'custom' | 'legal' | 'ip' | 'bot_failed' | 'qualified' | 'general' | 'unsure' | 'payment' | 'payment_late' | 'deadline';

/** Tasks for the team only. The chat keeps its stage and the bot keeps answering. */
// Tasks for the team while the bot keeps talking. 'unsure' is the AI itself asking for help: it should not go silent.
export const TASK_KINDS: HandoverKind[] = ['qualified', 'payment', 'payment_late', 'deadline', 'unsure'];

/** The client wants to keep talking to the assistant, not wait for a person. */
export const WANTS_BOT = /\b(tum|tumse|aap|aapse|bot|assistant)\s*(hi\s*)?se\s*(hi\s*)?(baat|bat)\b|\b(talk|chat|speak)\s+(to|with)\s+(you|the bot|the assistant)\b|\b(no|don'?t)\s+(need|want)\s+(a\s+)?(human|person|team)\b|\bteam\s+(nahi|nahin)\b/i;

export const HANDOVER_RULES: Record<HandoverKind, { role: 'SUPER_ADMIN' | 'SELLER'; hours: number }> = {
  refund: { role: 'SUPER_ADMIN', hours: 2 },
  legal: { role: 'SUPER_ADMIN', hours: 2 },
  ip: { role: 'SUPER_ADMIN', hours: 4 },
  angry: { role: 'SELLER', hours: 1 },
  human: { role: 'SELLER', hours: 1 },
  bot_failed: { role: 'SELLER', hours: 1 },
  custom: { role: 'SELLER', hours: 2 },
  qualified: { role: 'SELLER', hours: 2 },
  general: { role: 'SELLER', hours: 2 },
  unsure: { role: 'SELLER', hours: 2 },
  payment: { role: 'SELLER', hours: 1 },
  payment_late: { role: 'SUPER_ADMIN', hours: 1 },
  deadline: { role: 'SUPER_ADMIN', hours: 4 },
};

const RULES: { test: RegExp; rule: HardRule }[] = [
  { test: /\b(nsfw|nude|nudes|naked|porn|hentai|erotic|sexy)\b|\bnangi\b/i, rule: { type: 'decline', reason: 'NSFW request' } },
  { test: /\b(nazi|swastika|kkk)\b/i, rule: { type: 'decline', reason: 'Hate content' } },
  { test: /\b(exact|same to same|hubahu)\s+(copy|replica)\b|\bcopy (this|that|his|her) artist\b/i, rule: { type: 'decline', reason: 'Exact copy of another artist' } },
  { test: /\b(won'?t|will not|never)\s+pay\s+(any\s+)?(upfront|advance)\b|\b(advance|upfront)\s+(nahi|nahin)\s+(dunga|dungi|denge|doon)\b/i, rule: { type: 'decline', reason: 'Refused upfront payment' } },
  { test: /\b(fuck|bitch|bastard|asshole|chutiya|harami|bhenchod|madarchod)\b/i, rule: { type: 'decline', reason: 'Abusive language' } },
  { test: /\b(refund|chargeback|money back|paise wapas)\b|ریفنڈ|پیسے واپس/i, rule: { type: 'handover', kind: 'refund', reason: 'Client asked about a refund' } },
  { test: /\b(lawyer|legal action|sue you|take you to court)\b|\bwakeel\b/i, rule: { type: 'handover', kind: 'legal', reason: 'Legal question' } },
  { test: /\b(scam|fraud|cheat|cheater|worst|terrible|disgusting|so angry|dhoka|bakwas|fazool)\b|دھوکہ/i, rule: { type: 'handover', kind: 'angry', reason: 'Client sounds upset' } },
  { test: /\b(talk|speak|chat) (to|with) (a |an |your |the )?(real )?(person|human|agent|manager|representative|someone|team)\b|\bcall me\b|\b(team se baat|kisi insaan se baat|kisi se baat)\b/i, rule: { type: 'handover', kind: 'human', reason: 'Client asked for a person' } },
  { test: /\b(bulk|wholesale|custom deal|discount for|special price)\b/i, rule: { type: 'handover', kind: 'custom', reason: 'Custom or bulk deal' } },
  { test: /\b(disney|marvel|pixar|naruto|pokemon|pokémon|mickey mouse|spider-?man|batman|nike logo|adidas logo)\b/i, rule: { type: 'handover', kind: 'ip', reason: 'Possible copyright or brand request' } },
  { test: /^\s*(stop|unsubscribe)\s*[.!]*\s*$|\b(not interested|no longer interested|don'?t message|stop messaging|nahi chahiye|nahin chahiye|mat bhejo|band karo)\b|نہیں چاہیے/i, rule: { type: 'stop' } },
];

/** Runs before Claude. The first match wins, so serious cases come first. */
/** The client accepts the quote terms in chat. */
export function isAgreement(text: string) {
  return /^\s*(i\s+)?agree[d.!]*\s*$|^\s*(main|mai|hum)\s+agree\s+(karta|karti|karte)\s+(hoon|hun|hain)[.!]*\s*$|^\s*منظور\s*$/i.test(text);
}

export function checkHardRules(text: string): HardRule | null {
  return RULES.find(({ test }) => test.test(text))?.rule ?? null;
}

const PRICE = /(?:rs\.?|pkr|usd|gbp|aed|sar|eur|\$|£|€|روپے)\s*\d|\d[\d,.]*\s*(?:k\b|rs\b|pkr|usd|gbp|aed|sar|eur|\$|£|€|rupees?|dollars?|pounds?|روپے)/i;
const PAYMENT_CLAIM = /\b(confirmed|paid|payment (received|done)|payment mil gay[ai]|booked)\b|ادائیگی موصول/i;
const FORBIDDEN_PROMISE = /\b(guarantee(d)? refund|full refund|we will refund|refund (milega|mil jayega)|ai[- ]generated art|free of charge)\b/i;

/** Money written with a currency, with the whole number captured. */
const MONEY = /(?:rs\.?|pkr|usd|gbp|aed|sar|eur|\$|£|€|روپے)\s*\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s*(?:k\b|rs\b|pkr|usd|gbp|aed|sar|eur|\$|£|€|rupees?|dollars?|pounds?|روپے)/gi;

function amountOf(text: string) {
  const digits = text.match(/\d[\d,]*(?:\.\d+)?/)?.[0] ?? '';
  const value = Number(digits.replace(/,/g, ''));
  return /\d\s*k\b/i.test(text) ? value * 1000 : value;
}

/**
 * Returns why a reply may not be sent. Before a quote no price may appear.
 * After a quote, only the exact computed amounts may appear.
 */
export function replyProblem(reply: string, allowed: number[] = []): string | null {
  if (!reply.trim()) return 'The reply is empty.';
  if (PRICE.test(reply)) {
    const amounts = (reply.match(MONEY) ?? []).map(amountOf);
    const unknown = amounts.length === 0 || amounts.some((amount) => !allowed.some((ok) => Math.abs(ok - amount) < 0.01));
    if (unknown) return allowed.length ? 'Only use the exact amounts from the quote. Do not change or round them.' : 'Do not state any price or amount yet.';
  }
  if (PAYMENT_CLAIM.test(reply)) return 'Do not say anything is confirmed, paid or booked.';
  if (FORBIDDEN_PROMISE.test(reply)) return 'Do not promise refunds, free work or AI art.';
  return null;
}

type Lang = 'en' | 'ur-Latn' | 'ur' | 'ar';
const lang = (language?: string | null): Lang =>
  language === 'ur' || language === 'ar' || language === 'ur-Latn' ? language : 'en';

const TEXT: Record<string, Record<Lang, string>> = {
  disclosure: {
    en: "Hi, I'm the virtual assistant for {brand}.",
    'ur-Latn': 'Assalam o Alaikum, main {brand} ka virtual assistant hoon.',
    ur: 'السلام علیکم، میں {brand} کا ورچوئل اسسٹنٹ ہوں۔',
    ar: 'مرحبًا، أنا المساعد الافتراضي لـ {brand}.',
  },
  team_will_check: {
    en: 'Let me check that with our team. They will confirm it here shortly.',
    'ur-Latn': 'Main yeh team se confirm kar leta hoon, woh jald yahin bata denge.',
    ur: 'میں یہ ٹیم سے معلوم کر لیتا ہوں، وہ جلد یہیں بتا دیں گے۔',
    ar: 'سأتحقق من ذلك مع فريقنا وسيؤكدون هنا قريبًا.',
  },
  how_can_i_help: {
    en: 'How can I help you today?',
    'ur-Latn': 'Main aap ki kya madad kar sakta hoon?',
    ur: 'میں آپ کی کیا مدد کر سکتا ہوں؟',
    ar: 'كيف يمكنني مساعدتك اليوم؟',
  },
  handover: {
    en: 'Connecting you with our team. They will reply within {hours} hours.',
    'ur-Latn': 'Main aapko hamari team se connect kar raha hoon. Woh {hours} ghante mein jawab denge.',
    ur: 'میں آپ کو ہماری ٹیم سے ملا رہا ہوں۔ وہ {hours} گھنٹوں میں جواب دیں گے۔',
    ar: 'سأوصلك بفريقنا. سيردون خلال {hours} ساعات.',
  },
  handover_holding: {
    en: 'Your message has reached our team and they will reply here soon. If you prefer, write "talk to you" and I will continue helping.',
    'ur-Latn': 'Aapka message team tak pohanch gaya hai, woh jald yahin jawab denge. Agar aap mujh se hi baat jari rakhna chahte hain to likhein "tum se baat karni hai".',
    ur: 'آپ کا پیغام ٹیم تک پہنچ گیا ہے، وہ جلد یہیں جواب دیں گے۔ اگر آپ مجھ سے بات جاری رکھنا چاہتے ہیں تو لکھیں "آپ سے بات کرنی ہے"۔',
    ar: 'وصلت رسالتك إلى فريقنا وسيردون هنا قريبًا. إذا أردت المتابعة معي فاكتب "أريد التحدث معك".',
  },
  qualified: {
    en: 'Thank you, I have everything I need. Our team will review your references and share the exact price shortly.',
    'ur-Latn': 'Shukriya, mujhe sari maloomat mil gayi hain. Hamari team references dekh kar jald exact price share karegi.',
    ur: 'شکریہ، مجھے ساری معلومات مل گئی ہیں۔ ہماری ٹیم جلد قیمت بتائے گی۔',
    ar: 'شكرًا، لدي كل ما أحتاجه. سيراجع فريقنا المراجع ويشارك السعر قريبًا.',
  },
  qualified_after_reading: {
    en: 'If that looks right, I have everything I need. Our team will check the design and share the exact price shortly. If anything should change, just tell me.',
    'ur-Latn': 'Agar yeh sahi hai to mujhe sari maloomat mil gayi hain. Hamari team design check kar ke jald exact price share karegi. Kuch badalna ho to bata dein.',
    ur: 'اگر یہ درست ہے تو مجھے ساری معلومات مل گئی ہیں۔ ہماری ٹیم ڈیزائن دیکھ کر جلد قیمت بتائے گی۔ کچھ بدلنا ہو تو بتا دیں۔',
    ar: 'إذا كان هذا صحيحًا فلدي كل ما أحتاجه. سيراجع فريقنا التصميم ويشارك السعر قريبًا. أخبرني إن أردت تغيير شيء.',
  },
  ip_review: {
    en: 'This reference may include a character, brand or another artist\'s work. We can make it for personal use, or create an original design inspired by it. Our team will check and reply within {hours} hours.',
    'ur-Latn': 'Is reference mein koi character, brand ya kisi aur artist ka kaam ho sakta hai. Hum ise personal use ke liye, ya is se inspired ek original design bana sakte hain. Hamari team check kar ke {hours} ghante mein jawab degi.',
    ur: 'اس حوالے میں کوئی کردار، برانڈ یا کسی اور آرٹسٹ کا کام ہو سکتا ہے۔ ہم اسے ذاتی استعمال کے لیے یا اس سے متاثر ایک نیا ڈیزائن بنا سکتے ہیں۔ ہماری ٹیم {hours} گھنٹوں میں جواب دے گی۔',
    ar: 'قد يتضمن هذا المرجع شخصية أو علامة تجارية أو عمل فنان آخر. يمكننا تنفيذه للاستخدام الشخصي أو تصميم أصلي مستوحى منه. سيرد فريقنا خلال {hours} ساعات.',
  },
  quote_sent: {
    en: 'Here is your quote.\n{summary}\nTotal: {total}\nTo pay now: {upfront}\nDelivery by: {date}\nThis price is held until {valid}.\nPlease read the terms and press I agree here: {link}\nOr reply AGREE in this chat.',
    'ur-Latn': 'Yeh raha aap ka quote.\n{summary}\nTotal: {total}\nAbhi payment: {upfront}\nDelivery: {date} tak\nYeh price {valid} tak hai.\nTerms parh kar yahan I agree dabayein: {link}\nYa is chat mein AGREE likh dein.',
    ur: 'یہ رہا آپ کا کوٹ۔\n{summary}\nکل: {total}\nابھی ادائیگی: {upfront}\nڈیلیوری: {date} تک\nیہ قیمت {valid} تک ہے۔\nشرائط پڑھ کر یہاں I agree دبائیں: {link}\nیا اس چیٹ میں AGREE لکھ دیں۔',
    ar: 'هذا عرض السعر.\n{summary}\nالإجمالي: {total}\nالدفع الآن: {upfront}\nالتسليم بحلول: {date}\nهذا السعر صالح حتى {valid}.\nاقرأ الشروط واضغط I agree هنا: {link}\nأو اكتب AGREE هنا.',
  },
  agreed_pay: {
    en: 'Thank you for agreeing to the terms. Please pay {upfront} here: {link}\nIf you pay by bank transfer or Easypaisa, send the payment screenshot in this chat or on the same page.',
    'ur-Latn': 'Terms manzoor karne ka shukriya. Barah e karam {upfront} yahan pay karein: {link}\nAgar bank transfer ya Easypaisa se pay karein to payment ka screenshot isi chat mein ya usi page par bhej dein.',
    ur: 'شرائط منظور کرنے کا شکریہ۔ براہ کرم {upfront} یہاں ادا کریں: {link}\nبینک یا ایزی پیسہ سے ادائیگی کی صورت میں اسکرین شاٹ اسی چیٹ میں بھیج دیں۔',
    ar: 'شكرًا لموافقتك على الشروط. يرجى دفع {upfront} هنا: {link}\nإذا دفعت بتحويل بنكي فأرسل صورة الإيصال هنا.',
  },
  preview_ready: {
    en: 'Your {kind} is ready to review: {link} Please approve it, or tell us what to change.',
    'ur-Latn': 'Aap ka {kind} review ke liye tayyar hai: {link} Barah e karam approve karein, ya batayein kya badalna hai.',
    ur: 'آپ کا {kind} دیکھنے کے لیے تیار ہے: {link} براہ کرم منظور کریں، یا بتائیں کیا بدلنا ہے۔',
    ar: '{kind} جاهز للمراجعة: {link} يرجى الموافقة عليه أو إخبارنا بما يجب تغييره.',
  },
  approved_thanks: {
    en: 'Thank you for approving the {kind}. The artist is moving to the next step.',
    'ur-Latn': '{kind} approve karne ka shukriya. Artist ab agla step shuru kar raha hai.',
    ur: '{kind} منظور کرنے کا شکریہ۔ آرٹسٹ اب اگلا مرحلہ شروع کر رہا ہے۔',
    ar: 'شكرًا لموافقتك على {kind}. ينتقل الفنان الآن إلى الخطوة التالية.',
  },
  auto_approved: {
    en: 'We did not hear back, so as agreed in our terms the {kind} counts as approved. The artist is moving to the next step.',
    'ur-Latn': 'Aap ki taraf se jawab nahi aaya, is liye terms ke mutabiq {kind} approve samjha gaya hai. Artist ab agla step shuru kar raha hai.',
    ur: 'آپ کی طرف سے جواب نہیں آیا، اس لیے شرائط کے مطابق {kind} منظور سمجھا گیا ہے۔',
    ar: 'لم يصلنا رد، لذا وفق الشروط يعتبر {kind} موافقًا عليه. ينتقل الفنان إلى الخطوة التالية.',
  },
  final_pay_balance: {
    en: 'Your final artwork is ready. Please pay the remaining {balance} to download the full file: {link}',
    'ur-Latn': 'Aap ka final artwork tayyar hai. Full file download karne ke liye baqi {balance} pay karein: {link}',
    ur: 'آپ کا فائنل آرٹ ورک تیار ہے۔ مکمل فائل کے لیے باقی {balance} ادا کریں: {link}',
    ar: 'عملك الفني النهائي جاهز. يرجى دفع المتبقي {balance} لتنزيل الملف الكامل: {link}',
  },
  delivered: {
    en: 'Your artwork is ready! Download the full files here: {link} Thank you for choosing us.',
    'ur-Latn': 'Aap ka artwork tayyar hai! Full files yahan se download karein: {link} Hamein chunne ka shukriya.',
    ur: 'آپ کا آرٹ ورک تیار ہے! مکمل فائلیں یہاں سے ڈاؤن لوڈ کریں: {link} ہمیں چننے کا شکریہ۔',
    ar: 'عملك الفني جاهز! نزّل الملفات الكاملة هنا: {link} شكرًا لاختيارك لنا.',
  },
  proof_received: {
    en: 'Thank you, we received your payment screenshot. Our team will check it and reply here soon.',
    'ur-Latn': 'Shukriya, payment ka screenshot mil gaya. Hamari team check kar ke jald yahan jawab degi.',
    ur: 'شکریہ، ادائیگی کا اسکرین شاٹ مل گیا۔ ہماری ٹیم چیک کر کے جلد جواب دے گی۔',
    ar: 'شكرًا، استلمنا صورة الدفع. سيتحقق فريقنا ويرد هنا قريبًا.',
  },
  payment_rejected: {
    en: 'We could not match this payment: {reason}. Please check it and send the screenshot again.',
    'ur-Latn': 'Yeh payment match nahi hui: {reason}. Barah e karam check kar ke screenshot dobara bhej dein.',
    ur: 'یہ ادائیگی میچ نہیں ہوئی: {reason}۔ براہ کرم چیک کر کے اسکرین شاٹ دوبارہ بھیج دیں۔',
    ar: 'لم نتمكن من مطابقة هذا الدفع: {reason}. يرجى التحقق وإرسال الصورة مرة أخرى.',
  },
  booked: {
    en: 'Payment received. Your order is booked and the artist will start now. Expected delivery: {date}.',
    'ur-Latn': 'Payment mil gayi. Aap ka order book ho gaya hai aur artist ab kaam shuru karega. Delivery: {date} tak.',
    ur: 'ادائیگی مل گئی۔ آپ کا آرڈر بک ہو گیا ہے اور آرٹسٹ اب کام شروع کرے گا۔ ڈیلیوری: {date} تک۔',
    ar: 'تم استلام الدفع. تم حجز طلبك وسيبدأ الفنان الآن. التسليم المتوقع: {date}.',
  },
  quote_expired: {
    en: 'This quote has expired. Our team will send you a fresh quote shortly.',
    'ur-Latn': 'Is quote ka waqt khatam ho gaya hai. Hamari team jald naya quote bhejegi.',
    ur: 'اس کوٹ کا وقت ختم ہو گیا ہے۔ ہماری ٹیم جلد نیا کوٹ بھیجے گی۔',
    ar: 'انتهت صلاحية هذا العرض. سيرسل فريقنا عرضًا جديدًا قريبًا.',
  },
  decline: {
    en: "Thank you for asking, but this is something we can't take on. We wish you the best.",
    'ur-Latn': 'Shukriya, lekin yeh kaam hum nahi le sakte. Aapke liye nek tamannayen.',
    ur: 'شکریہ، لیکن یہ کام ہم نہیں لے سکتے۔',
    ar: 'شكرًا لك، لكن لا يمكننا تنفيذ هذا الطلب.',
  },
  stop: {
    en: "No problem, I won't message you about this again. You are welcome back any time.",
    'ur-Latn': 'Koi baat nahi, main is baare mein dobara message nahi karunga. Jab chahein wapas aa sakte hain.',
    ur: 'کوئی بات نہیں، میں دوبارہ پیغام نہیں کروں گا۔',
    ar: 'لا بأس، لن أراسلك مرة أخرى بشأن هذا.',
  },
  ask_art_type: { en: 'What kind of artwork would you like?', 'ur-Latn': 'Aap kis qism ka artwork chahte hain?', ur: 'آپ کس قسم کا آرٹ ورک چاہتے ہیں؟', ar: 'ما نوع العمل الفني الذي تريده؟' },
  ask_purpose: { en: 'Who is it for, and what is the occasion?', 'ur-Latn': 'Yeh kis ke liye hai, aur mauqa kya hai?', ur: 'یہ کس کے لیے ہے اور موقع کیا ہے؟', ar: 'لمن هذا العمل وما المناسبة؟' },
  ask_references: { en: 'Could you share a reference photo or image?', 'ur-Latn': 'Kya aap koi reference photo bhej sakte hain?', ur: 'کیا آپ کوئی حوالہ تصویر بھیج سکتے ہیں؟', ar: 'هل يمكنك إرسال صورة مرجعية؟' },
  ask_deadline: { en: 'By what date do you need it?', 'ur-Latn': 'Aapko yeh kis tareekh tak chahiye?', ur: 'آپ کو یہ کس تاریخ تک چاہیے؟', ar: 'ما التاريخ الذي تحتاجه فيه؟' },
  ask_budget_tier: { en: 'Which level suits you: basic, standard or premium?', 'ur-Latn': 'Aapko kaunsa level chahiye: basic, standard ya premium?', ur: 'آپ کو کون سا لیول چاہیے: basic, standard یا premium؟', ar: 'أي مستوى يناسبك: basic أو standard أو premium؟' },
  ask_style: { en: 'What style do you like?', 'ur-Latn': 'Aapko kaunsa style pasand hai?', ur: 'آپ کو کون سا اسٹائل پسند ہے؟', ar: 'ما الأسلوب الذي تفضله؟' },
};

export function botText(key: string, language: string | null | undefined, values: Record<string, string | number> = {}) {
  return Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), TEXT[key][lang(language)]);
}
