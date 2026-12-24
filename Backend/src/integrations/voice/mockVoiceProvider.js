import { BaseVoiceProvider } from './voiceProvider.js';
import { normalizeLanguage } from '../../agents/policyGuardrails.js';

export const VOICE_SCENARIOS = [
  'confirm_delivery',
  'reschedule_slot',
  'address_correction',
  'never_ordered',
  'no_answer',
  'busy',
  'failed',
];

const SCRIPTS = {
  en: {
    greeting: (brand) =>
      `Hello, this is a mock automated call from Dellivery regarding your ${brand} Cash-on-Delivery shipment that could not be delivered.`,
    confirm_delivery: {
      customer: 'Yes, I want this delivery. Please send it again.',
      agent: 'Thank you. I have noted your confirmation and will follow up to confirm your preferred date and time slot before scheduling.',
    },
    reschedule_slot: {
      customer: 'I was not home. Can you deliver in another slot?',
      agent: 'Sure. I have noted your request for another delivery slot. Please confirm a valid date within the next 3 days (excluding Sundays) and slot.',
    },
    address_correction: {
      customer: 'The delivery address on the parcel needs a correction.',
      agent: 'Understood. I have noted your address correction request. We will validate your 6-digit pincode and confirm before updating.',
    },
    never_ordered: {
      customer: 'I never ordered this parcel. Please cancel and return it.',
      agent: 'Understood. I have recorded your request to review cancellation and Return to Origin (RTO) pending confirmation.',
    },
    no_answer: {
      customer: null,
      agent: 'No answer on the simulated call. Handing the shipment over to our operations team.',
    },
    busy: {
      customer: null,
      agent: 'Customer line was busy on the simulated call. Handing the shipment over to our operations team.',
    },
    failed: {
      customer: null,
      agent: 'Simulated call could not be connected.',
    },
  },
  hi: {
    greeting: (brand) =>
      `नमस्ते, यह Dellivery की ओर से एक मॉक स्वचालित कॉल है। आपका ${brand} कैश-ऑन-डिलीवरी पार्सल डिलीवर नहीं हो पाया था।`,
    confirm_delivery: {
      customer: 'हाँ, मुझे यह डिलीवरी चाहिए। कृपया दोबारा भेज दीजिए।',
      agent: 'धन्यवाद। मैंने आपकी सहमति दर्ज कर ली है। शेड्यूल करने से पहले तारीख और समय स्लॉट की पुष्टि ली जाएगी।',
    },
    reschedule_slot: {
      customer: 'मैं घर पर नहीं था। क्या आप किसी दूसरे समय स्लॉट में डिलीवरी कर सकते हैं?',
      agent: 'जी हाँ। मैंने दूसरे स्लॉट का अनुरोध दर्ज कर लिया है। कृपया अगले 3 दिनों (रविवार छोड़कर) में सही तारीख और स्लॉट की पुष्टि करें।',
    },
    address_correction: {
      customer: 'पार्सल पर डिलीवरी का पता गलत है, उसे ठीक करना है।',
      agent: 'समझ गया। पता अपडेट करने से पहले हम आपके 6 अंकों के पिनकोड की सेवा उपलब्धता जांचकर पुष्टि लेंगे।',
    },
    never_ordered: {
      customer: 'मैंने यह ऑर्डर कभी नहीं किया था। कृपया इसे रद्द करके वापस कर दें।',
      agent: 'समझ गया। पुष्टि के बाद वापसी (RTO) प्रक्रिया के लिए आपका अनुरोध दर्ज कर लिया गया है।',
    },
    no_answer: {
      customer: null,
      agent: 'सिम्युलेटेड कॉल का कोई उत्तर नहीं मिला। मामला ऑपरेशंस टीम को सौंपा जा रहा है।',
    },
    busy: {
      customer: null,
      agent: 'सिम्युलेटेड कॉल पर ग्राहक की लाइन व्यस्त थी। मामला ऑपरेशंस टीम को सौंपा जा रहा है।',
    },
    failed: {
      customer: null,
      agent: 'सिम्युलेटेड कॉल कनेक्ट नहीं हो सकी।',
    },
  },
  hinglish: {
    greeting: (brand) =>
      `Namaste, yeh Dellivery ki taraf se ek mock automated call hai. Aapka ${brand} COD parcel deliver nahi ho paaya tha.`,
    confirm_delivery: {
      customer: 'Haan, mujhe yeh delivery chahiye. Please dubara bhej dijiye.',
      agent: 'Thank you. Maine aapki confirmation note kar li hai. Schedule karne se pehle date aur slot confirm karenge.',
    },
    reschedule_slot: {
      customer: 'Main ghar pe nahi tha. Kya kisi aur slot mein deliver kar sakte ho?',
      agent: 'Bilkul. Maine reschedule request note kar li hai. Agle 3 dinon mein (Sunday chhodkar) date aur slot confirm kar denge.',
    },
    address_correction: {
      customer: 'Parcel ka address galat hai, mujhe correct karwana hai.',
      agent: 'Samajh gaya. Address update se pehle hum 6-digit pincode validate karke aapse confirm karenge.',
    },
    never_ordered: {
      customer: 'Maine yeh order kabhi nahi kiya. Please cancel karke return kar do.',
      agent: 'Samajh gaya. Confirmation ke baad RTO process karne ke liye aapka request note kar liya hai.',
    },
    no_answer: {
      customer: null,
      agent: 'Simulated call pe koi jawab nahi mila. Case operations team ko escalate kiya ja raha hai.',
    },
    busy: {
      customer: null,
      agent: 'Simulated call pe customer ki line busy thi. Case operations team ko escalate kiya ja raha hai.',
    },
    failed: {
      customer: null,
      agent: 'Simulated call connect nahi ho paayi.',
    },
  },
  ta: {
    greeting: (brand) =>
      `வணக்கம், இது Dellivery சார்பில் ஒரு மாதிரி (mock) தானியங்கி அழைப்பு. உங்களது ${brand} COD பார்சலை டெலிவரி செய்ய முடியவில்லை.`,
    confirm_delivery: {
      customer: 'ஆம், எனக்கு இந்த டெலிவரி வேண்டும். தயவுசெய்து மீண்டும் அனுப்புங்கள்.',
      agent: 'நன்றி. உங்கள் விருப்பம் பதிவு செய்யப்பட்டுள்ளது. தேதி மற்றும் நேரத்தை உறுதிப்படுத்திய பிறகே மீண்டும் திட்டமிடப்படும்.',
    },
    reschedule_slot: {
      customer: 'நான் வீட்டில் இல்லை. வேறு நேரத்தில் டெலிவரி செய்ய முடியுமா?',
      agent: 'சரி. அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) தேதி மற்றும் நேரத்தை உறுதிப்படுத்திய பிறகு ஏற்பாடு செய்வோம்.',
    },
    address_correction: {
      customer: 'பார்சலின் முகவரியை மாற்ற வேண்டும்.',
      agent: 'புரிந்தது. முகவரியைப் புதுப்பிக்கும் முன் 6 இலக்க பின்கோடை சரிபார்த்து உங்களிடம் உறுதிப்படுத்துவோம்.',
    },
    never_ordered: {
      customer: 'நான் இந்த ஆர்டரை செய்யவில்லை. தயவுசெய்து ரத்து செய்து திருப்பி அனுப்புங்கள்.',
      agent: 'புரிந்தது. உறுதிப்படுத்திய பிறகு ஆர்டரைத் திருப்பி அனுப்ப (RTO) உங்கள் கோரிக்கை பதிவு செய்யப்பட்டுள்ளது.',
    },
    no_answer: {
      customer: null,
      agent: 'மாதிரி அழைப்பிற்கு பதில் இல்லை. செயல்பாட்டுக் குழுவிற்கு மாற்றப்படுகிறது.',
    },
    busy: {
      customer: null,
      agent: 'மாதிரி அழைப்பில் வாடிக்கையாளரின் தொலைபேசி வரிசை பிஸியாக இருந்தது. செயல்பாட்டுக் குழுவிற்கு மாற்றப்படுகிறது.',
    },
    failed: {
      customer: null,
      agent: 'மாதிரி அழைப்பு இணைக்கப்பட முடியவில்லை.',
    },
  },
};

const OUTCOME_BY_SCENARIO = {
  confirm_delivery: 'delivery_confirmed',
  reschedule_slot: 'slot_requested',
  address_correction: 'address_correction_requested',
  never_ordered: 'rto_requested',
  no_answer: 'no_answer_escalated',
  busy: 'line_busy_escalated',
  failed: 'call_failed',
};

/**
 * Simulated outbound voice provider.
 * - Makes ZERO external network calls and requires NO API keys or real phone numbers.
 * - Generates native-script Hindi (Devanagari) and Tamil transcripts.
 */
export class MockVoiceProvider extends BaseVoiceProvider {
  getProviderName() {
    return 'mock';
  }

  async initiateCall({
    brand = 'Dellivery partner',
    language = 'en',
    scenario = 'confirm_delivery',
    now = new Date(),
  } = {}) {
    const lang = normalizeLanguage(language);
    const chosenScenario = VOICE_SCENARIOS.includes(scenario) ? scenario : 'no_answer';
    const script = SCRIPTS[lang] || SCRIPTS.en;
    const scenarioLines = script[chosenScenario];

    const t0 = new Date(now.getTime());
    const tRing = new Date(t0.getTime() + 2000);
    const stateHistory = [
      { status: 'initiated', at: t0, note: 'Mock outbound call initiated (no real telephony call placed).' },
      { status: 'ringing', at: tRing, note: 'Simulated ringing state.' },
    ];

    const transcript = [];
    let finalStatus = 'completed';
    let answeredAt = null;
    let endedAt = new Date(tRing.getTime() + 10000);
    let durationSeconds = 0;
    let failureReason = null;

    if (chosenScenario === 'failed') {
      finalStatus = 'failed';
      failureReason = 'SIMULATED_CARRIER_FAILURE';
      endedAt = new Date(tRing.getTime() + 4000);
      stateHistory.push({ status: 'failed', at: endedAt, note: failureReason });
    } else if (chosenScenario === 'busy') {
      finalStatus = 'busy';
      failureReason = 'SIMULATED_LINE_BUSY';
      endedAt = new Date(tRing.getTime() + 6000);
      stateHistory.push({ status: 'busy', at: endedAt, note: 'Simulated customer line was busy.' });
    } else if (chosenScenario === 'no_answer') {
      finalStatus = 'no_answer';
      endedAt = new Date(tRing.getTime() + 18000);
      stateHistory.push({ status: 'no_answer', at: endedAt, note: 'Simulated customer did not answer.' });
    } else {
      answeredAt = new Date(tRing.getTime() + 5000);
      durationSeconds = 28;
      endedAt = new Date(answeredAt.getTime() + durationSeconds * 1000);
      finalStatus = 'completed';

      stateHistory.push({ status: 'answered', at: answeredAt, note: 'Simulated customer answered.' });
      stateHistory.push({ status: 'completed', at: endedAt, note: `Call completed (${OUTCOME_BY_SCENARIO[chosenScenario]}).` });

      transcript.push({
        speaker: 'agent',
        text: script.greeting(brand),
        timestamp: answeredAt,
      });
      if (scenarioLines.customer) {
        transcript.push({
          speaker: 'customer',
          text: scenarioLines.customer,
          timestamp: new Date(answeredAt.getTime() + 9000),
        });
      }
      transcript.push({
        speaker: 'agent',
        text: scenarioLines.agent,
        timestamp: new Date(answeredAt.getTime() + 18000),
      });
    }

    return {
      provider: this.getProviderName(),
      isMock: true,
      language: lang,
      scenario: chosenScenario,
      status: finalStatus,
      outcome: OUTCOME_BY_SCENARIO[chosenScenario],
      transcript,
      stateHistory,
      initiatedAt: t0,
      ringingAt: tRing,
      answeredAt,
      endedAt,
      durationSeconds,
      failureReason,
    };
  }
}

export const defaultMockVoiceProvider = new MockVoiceProvider();
