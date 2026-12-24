const SUPPORTED_LANGUAGES = new Set(['en', 'hi', 'hinglish', 'ta']);

export function parseExplicitLanguage(lang) {
  if (lang === null || lang === undefined) return null;
  const val = String(lang).trim().toLowerCase();
  if (!val) return null;
  if (val === 'hindi') return 'hi';
  if (val === 'tamil') return 'ta';
  if (val === 'english') return 'en';
  if (SUPPORTED_LANGUAGES.has(val)) return val;
  return null;
}

export function normalizeLanguage(lang) {
  return parseExplicitLanguage(lang) || 'en';
}

/**
 * Deterministic check for mandatory STOP / UNSUBSCRIBE / multilingual opt-out triggers.
 * Does NOT rely on the LLM and avoids false positives like "stop by tomorrow".
 */
const OPT_OUT_EXACT = new Set([
  'stop',
  'unsubscribe',
  'opt out',
  'opt-out',
  'optout',
  'dnd',
  'stop messaging',
  'stop messages',
  'stop sending',
  'stop sending messages',
  'do not message',
  'dont message',
  "don't message",
]);

const OPT_OUT_PATTERNS = [
  /^\s*stop\s+(bhejna|message|messages|msg|sms|whatsapp|calling|calls)\b.*\b(band|karo|mat|please|now)?\s*$/i,
  /^\s*(message|messages|sms|whatsapp|call)\s+(bhejna\s+)?band\s+karo\s*$/i,
  /^\s*(mujhe\s+)?(aur\s+)?(message|sms|call)\s+mat\s+(bhejo|karo|bhejna)\s*$/i,
  /(संदेश|मैसेज|कॉल).*(बंद\s*करो|मत\s*भेजो|मत\s*करो)/,
  /(செய்தி|மெசேஜ்).*(நிறுத்து|வேண்டாம்|அனுப்பாதீர்கள்|அனுப்ப\s*வேண்டாம்)/,
];

export function isStopMessage(text) {
  if (typeof text !== 'string') return false;
  const cleaned = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!,?।;:'"]+$/g, '')
    .trim()
    .toLowerCase();

  if (!cleaned) return false;
  if (OPT_OUT_EXACT.has(cleaned)) return true;
  return OPT_OUT_PATTERNS.some((re) => re.test(cleaned));
}

/**
 * Checks whether an outgoing agent message violates the commercial guardrail:
 * "Never promise discounts, refunds, compensation, delivery guarantees, or free delivery."
 * Allows polite refusals (e.g. "cannot offer a discount" / "छूट नहीं दे सकते").
 */
const PROMISE_PATTERNS = [
  // English affirmative promises
  /\b(i|we)\s+(can|will|'ll|have|are happy to)\s+(give|offer|provide|apply|issue|approve|process)\s+(you\s+)?(a\s+)?(discount|refund|cashback|compensation|free\s+delivery|waiver|coupon|promo|voucher)\b/i,
  /\byou('ll|\s+will)\s+(get|receive)\s+(a\s+)?(discount|refund|cashback|compensation|free\s+delivery|waiver|coupon)\b/i,
  /\b(discount|refund|compensation|free\s+delivery)\s+(is|has\s+been)\s+(approved|applied|granted|confirmed)\b/i,
  /\bfree\s+delivery\s+for\s+you\b/i,
  /\b(100%\s+)?guarantee(d)?\s+(delivery|arrival|that\s+it\s+will\s+arrive)\b/i,
  // Hinglish affirmative promises
  /\b(main|hum)\s+.*\b(discount|refund|compensation|free\s+delivery|chhoot|muawza)\s+(de|kar)\s+(sakte|denge|dunga|rahi|raha)\b/i,
  /\bdelivery\s+guarantee\b/i,
  // Hindi affirmative promises (without negation nearby)
  /(छूट|रिफंड|मुआवजा|मुफ़्त\s*डिलीवरी|मुफ्त\s*डिलीवरी).*(दे\s+देंगे|दिया\s+जाएगा|मिलेगा|स्वीकृत|मंजूर)/,
  // Tamil affirmative promises
  /(தள்ளுபடி|பணம்\s*திரும்ப|இழப்பீடு|இலவச\s*டெலிவரி).*(வழங்குவோம்|கொடுக்கிறோம்|கிடைக்கும்|உறுதி)/,
];

const NEGATION_CONTEXT =
  /\b(cannot|can't|can not|unable|not\s+able|do\s+not|don't|no\s+discount|no\s+refund|no\s+compensation|no\s+guarantee|nahi|nahin|not\s+possible)\b|नहीं|முடியாது|இல்லை/i;

export function violatesNoPromisePolicy(replyText) {
  if (typeof replyText !== 'string' || !replyText.trim()) return false;
  for (const pattern of PROMISE_PATTERNS) {
    const match = replyText.match(pattern);
    if (match) {
      // Allow only when explicit negation appears in the same sentence
      const start = Math.max(0, match.index - 40);
      const windowText = replyText.slice(start, match.index + match[0].length + 40);
      if (!NEGATION_CONTEXT.test(windowText)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Blocks any fabricated URL/payment link emitted by the LLM unless it matches an
 * explicit TMS-returned URL passed in allowedUrls.
 */
const URL_REGEX = /https?:\/\/[^\s)>"']+/gi;

export function containsInventedPaymentLink(replyText, allowedUrls = []) {
  if (typeof replyText !== 'string' || !replyText.trim()) return false;
  const allowed = new Set((allowedUrls || []).filter(Boolean).map((u) => String(u).trim()));
  const matches = replyText.match(URL_REGEX) || [];
  return matches.some((url) => !allowed.has(url.trim()));
}

export function getSafeNoPromiseReply(language = 'en') {
  const lang = normalizeLanguage(language);
  const templates = {
    en: 'I cannot offer discounts, refunds, or free delivery. However, I can help reschedule your delivery (within the next 3 days, excluding Sundays), update your address, or cancel and return the order. How would you like to proceed?',
    hi: 'मैं कोई छूट, रिफंड या मुफ़्त डिलीवरी का वादा नहीं कर सकता। हालांकि, मैं आपकी डिलीवरी को अगले 3 दिनों में (रविवार छोड़कर) फिर से शेड्यूल करने, पता अपडेट करने, या ऑर्डर वापस करने में मदद कर सकता हूँ। आप क्या करना चाहेंगे?',
    hinglish: 'Main koi discount, refund ya free delivery ka promise nahi kar sakta. Lekin main aapki delivery agle 3 dinon mein (Sunday chhodkar) reschedule karne, address update karne, ya order return/RTO karne mein madad kar sakta hoon. Aap kaise proceed karna chahenge?',
    ta: 'தள்ளுபடி, பணம் திரும்பப் பெறுதல் அல்லது இலவச டெலிவரி ஆகியவற்றை என்னால் உறுதியளிக்க முடியாது. ஆனால், அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) மீண்டும் டெலிவரி ஏற்பாடு செய்ய, முகவரியை மாற்ற அல்லது ஆர்டரைத் திருப்பி அனுப்ப உதவ முடியும். நீங்கள் எதை விரும்புகிறீர்கள்?',
  };
  return templates[lang];
}

export function getOptOutConfirmedReply(language = 'en') {
  const lang = normalizeLanguage(language);
  const templates = {
    en: 'Understood. You have been opted out from further delivery messages for this shipment.',
    hi: 'समझ गया। इस शिपमेंट के लिए आपको आगे के डिलीवरी संदेशों से हटा दिया गया है।',
    hinglish: 'Samajh gaya. Is shipment ke liye aapko aage ke delivery messages se opt-out kar diya gaya hai.',
    ta: 'புரிந்தது. இந்த ஆர்டருக்கான மேலதிக டெலிவரி செய்திகளிலிருந்து நீங்கள் நீக்கப்பட்டுள்ளீர்கள்.',
  };
  return templates[lang];
}

export function getTmsFailureReply(language = 'en') {
  const lang = normalizeLanguage(language);
  const templates = {
    en: 'I could not confirm this update in our delivery system right now. Our operations team has been notified to follow up shortly.',
    hi: 'मैं अभी हमारे डिलीवरी सिस्टम में यह अपडेट कन्फर्म नहीं कर सका। हमारी ऑपरेशंस टीम को सूचित कर दिया गया है।',
    hinglish: 'Main abhi hamare delivery system mein ye update confirm nahi kar paaya. Hamari operations team ko notify kar diya gaya hai.',
    ta: 'இந்த மாற்றத்தை எங்கள் டெலிவரி அமைப்பில் இப்போது உறுதி செய்ய முடியவில்லை. எங்கள் செயல்பாட்டுக் குழுவிற்கு தகவல் தெரிவிக்கப்பட்டுள்ளது.',
  };
  return templates[lang];
}

export function getInvalidPincodeReply(pincode, language = 'en', reason = 'invalid') {
  const lang = normalizeLanguage(language);
  const messages = {
    en:
      reason === 'unserviceable'
        ? `Sorry, pincode ${pincode} is currently not serviceable. Please share a valid serviceable 6-digit pincode so I can update your address.`
        : `The pincode "${pincode}" does not look valid. Please share a valid 6-digit Indian pincode so I can verify and update your address.`,
    hi:
      reason === 'unserviceable'
        ? `क्षमा करें, पिनकोड ${pincode} अभी सेवा योग्य नहीं है। कृपया कोई दूसरा सही 6 अंकों का सेवा योग्य पिनकोड साझा करें।`
        : `पिनकोड "${pincode}" सही नहीं लग रहा है। कृपया 6 अंकों का सही पिनकोड साझा करें ताकि मैं पता अपडेट कर सकूँ।`,
    hinglish:
      reason === 'unserviceable'
        ? `Sorry, pincode ${pincode} abhi serviceable nahi hai. Please koi doosra valid serviceable 6-digit pincode share karein.`
        : `Pincode "${pincode}" valid nahi lag raha hai. Please 6-digit ka sahi pincode share karein taaki main address update kar sakoon.`,
    ta:
      reason === 'unserviceable'
        ? `மன்னிக்கவும், ${pincode} பின்கோடில் தற்போது சேவை இல்லை. தயவுசெய்து சேவை உள்ள வேறு 6 இலக்க பின்கோடை வழங்கவும்.`
        : `நீங்கள் வழங்கிய "${pincode}" பின்கோடு சரியானதாக இல்லை. தயவுசெய்து சரியான 6 இலக்க பின்கோடை வழங்கவும்.`,
  };
  return messages[lang];
}

export function getConfirmationPromptReply(pendingAction, language = 'en') {
  const lang = normalizeLanguage(language);
  const d = pendingAction.data || {};

  if (pendingAction.type === 'reattempt') {
    const map = {
      en: `Please confirm: should I reschedule your delivery for ${d.date} (${d.slot})?`,
      hi: `कृपया पुष्टि करें: क्या मैं आपकी डिलीवरी ${d.date} (${d.slot}) के लिए फिर से शेड्यूल कर दूँ?`,
      hinglish: `Please confirm karein: kya main aapki delivery ${d.date} (${d.slot}) ke liye reschedule kar doon?`,
      ta: `தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் டெலிவரியை ${d.date} (${d.slot}) அன்று மீண்டும் ஏற்பாடு செய்யட்டுமா?`,
    };
    return map[lang];
  }

  if (pendingAction.type === 'address_update') {
    const landmarkPart = d.landmark ? `, near ${d.landmark}` : '';
    const map = {
      en: `Pincode ${d.pincode} is serviceable. Please confirm: should I update your delivery address to "${d.line1}${landmarkPart}, ${d.city}, ${d.pincode}"?`,
      hi: `पिनकोड ${d.pincode} सेवा योग्य है। कृपया पुष्टि करें: क्या मैं आपका पता "${d.line1}${landmarkPart}, ${d.city}, ${d.pincode}" पर अपडेट कर दूँ?`,
      hinglish: `Pincode ${d.pincode} serviceable hai. Please confirm karein: kya main aapka address "${d.line1}${landmarkPart}, ${d.city}, ${d.pincode}" par update kar doon?`,
      ta: `பின்கோடு ${d.pincode} சேவைக்கு உட்பட்டது. தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் முகவரியை "${d.line1}${landmarkPart}, ${d.city}, ${d.pincode}" என மாற்றட்டுமா?`,
    };
    return map[lang];
  }

  if (pendingAction.type === 'prepaid') {
    const map = {
      en: 'Please confirm: would you like me to switch this shipment from Cash on Delivery to Prepaid?',
      hi: 'कृपया पुष्टि करें: क्या आप इस शिपमेंट को कैश ऑन डिलीवरी से प्रीपेड (ऑनलाइन भुगतान) में बदलना चाहते हैं?',
      hinglish: 'Please confirm karein: kya main is shipment ko COD se Prepaid (online payment) mein switch kar doon?',
      ta: 'தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை COD-இலிருந்து ஆன்லைன் (Prepaid) கட்டணத்திற்கு மாற்றட்டுமா?',
    };
    return map[lang];
  }

  if (pendingAction.type === 'rto') {
    const map = {
      en: 'Please confirm: should I cancel this shipment and initiate Return to Origin (RTO)?',
      hi: 'कृपया पुष्टि करें: क्या मैं इस शिपमेंट को रद्द करके वापस (RTO) भेज दूँ?',
      hinglish: 'Please confirm karein: kya main is shipment ko cancel karke Return to Origin (RTO) kar doon?',
      ta: 'தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை ரத்து செய்து திருப்பி அனுப்ப (RTO) ஏற்பாடு செய்யட்டுமா?',
    };
    return map[lang];
  }

  return 'Please confirm how you would like to proceed.';
}

export function getActionConfirmedReply(actionType, resultData, pendingData, language = 'en') {
  const lang = normalizeLanguage(language);
  const paymentLink = resultData?.payment_link ? ` Payment link: ${resultData.payment_link}` : '';

  if (actionType === 'reattempt') {
    const map = {
      en: `Confirmed! Your delivery re-attempt has been scheduled for ${pendingData.date} (${pendingData.slot}).`,
      hi: `पुष्टि हो गई! आपकी डिलीवरी ${pendingData.date} (${pendingData.slot}) के लिए फिर से शेड्यूल कर दी गई है।`,
      hinglish: `Confirm ho gaya! Aapki delivery ${pendingData.date} (${pendingData.slot}) ke liye reschedule kar di gayi hai.`,
      ta: `உறுதிப்படுத்தப்பட்டது! உங்கள் டெலிவரி ${pendingData.date} (${pendingData.slot}) அன்று மீண்டும் ஏற்பாடு செய்யப்பட்டுள்ளது.`,
    };
    return map[lang];
  }

  if (actionType === 'address_update') {
    const map = {
      en: `Confirmed! Your delivery address has been updated to pincode ${pendingData.pincode}.`,
      hi: `पुष्टि हो गई! आपका डिलीवरी पता पिनकोड ${pendingData.pincode} पर अपडेट कर दिया गया है।`,
      hinglish: `Confirm ho gaya! Aapka delivery address pincode ${pendingData.pincode} par update kar diya gaya hai.`,
      ta: `உறுதிப்படுத்தப்பட்டது! உங்கள் முகவரி பின்கோடு ${pendingData.pincode} உடன் புதுப்பிக்கப்பட்டுள்ளது.`,
    };
    return map[lang];
  }

  if (actionType === 'prepaid') {
    const map = {
      en: `Confirmed! Your shipment has been switched to Prepaid.${paymentLink}`,
      hi: `पुष्टि हो गई! आपका शिपमेंट प्रीपेड (ऑनलाइन भुगतान) में बदल दिया गया है।${paymentLink}`,
      hinglish: `Confirm ho gaya! Aapka shipment Prepaid mode mein switch kar diya gaya hai.${paymentLink}`,
      ta: `உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் ஆன்லைன் (Prepaid) கட்டணத்திற்கு மாற்றப்பட்டுள்ளது.${paymentLink}`,
    };
    return map[lang];
  }

  if (actionType === 'rto') {
    const map = {
      en: 'Confirmed! Your shipment cancellation and return (RTO) have been recorded.',
      hi: 'पुष्टि हो गई! आपका ऑर्डर रद्द करके वापसी (RTO) के लिए दर्ज कर दिया गया है।',
      hinglish: 'Confirm ho gaya! Aapka order cancel karke Return to Origin (RTO) record kar diya gaya hai.',
      ta: 'உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் ரத்து செய்யப்பட்டு திருப்பி அனுப்ப (RTO) பதிவு செய்யப்பட்டுள்ளது.',
    };
    return map[lang];
  }

  return 'Confirmed!';
}
