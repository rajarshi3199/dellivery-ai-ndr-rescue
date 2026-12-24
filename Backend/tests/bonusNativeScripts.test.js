import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  getActionConfirmedReply,
  getConfirmationPromptReply,
  getInvalidPincodeReply,
  getOptOutConfirmedReply,
  getSafeNoPromiseReply,
  getTmsFailureReply,
} from '../src/agents/policyGuardrails.js';
import { Conversation } from '../src/models/Conversation.js';

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const TAMIL_RE = /[\u0B80-\u0BFF]/;
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_bonus_script_test';

function collectTemplates(lang) {
  return [
    getSafeNoPromiseReply(lang),
    getOptOutConfirmedReply(lang),
    getTmsFailureReply(lang),
    getInvalidPincodeReply('41102', lang, 'invalid'),
    getInvalidPincodeReply('999999', lang, 'unserviceable'),
    getConfirmationPromptReply({ type: 'reattempt', data: { date: '2026-12-24', slot: 'morning' } }, lang),
    getConfirmationPromptReply(
      { type: 'address_update', data: { line1: 'Flat 1', landmark: 'Park', city: 'Pune', pincode: '411021' } },
      lang
    ),
    getConfirmationPromptReply({ type: 'prepaid', data: {} }, lang),
    getConfirmationPromptReply({ type: 'rto', data: {} }, lang),
    getActionConfirmedReply('reattempt', {}, { date: '2026-12-24', slot: 'morning' }, lang),
    getActionConfirmedReply('address_update', {}, { pincode: '411021' }, lang),
    getActionConfirmedReply('prepaid', {}, {}, lang),
    getActionConfirmedReply('rto', {}, {}, lang),
  ];
}

describe('Bonus Audit: Native Hindi & Tamil Scripts + EN/Hinglish Preservation', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Conversation.deleteMany({});
  });

  it('outputs Devanagari script for all Hindi (hi) templates and never falls back to Romanized Hinglish', () => {
    for (const msg of collectTemplates('hi')) {
      assert.match(msg, DEVANAGARI_RE, `Expected Devanagari script in Hindi template: ${msg}`);
      assert.doesNotMatch(msg, TAMIL_RE);
    }
  });

  it('outputs Tamil script for all Tamil (ta) templates and never falls back to Romanized Tamil', () => {
    for (const msg of collectTemplates('ta')) {
      assert.match(msg, TAMIL_RE, `Expected Tamil script in Tamil template: ${msg}`);
      assert.doesNotMatch(msg, DEVANAGARI_RE);
    }
  });

  it('preserves Latin script for English (en) and Hinglish (hinglish) templates', () => {
    for (const lang of ['en', 'hinglish']) {
      for (const msg of collectTemplates(lang)) {
        assert.doesNotMatch(msg, DEVANAGARI_RE, `Unexpected Devanagari in ${lang} template: ${msg}`);
        assert.doesNotMatch(msg, TAMIL_RE, `Unexpected Tamil in ${lang} template: ${msg}`);
      }
    }
  });

  it('persists Hindi Devanagari and Tamil native-script messages accurately in MongoDB (UTF-8 round-trip)', async () => {
    const hiText = 'पुष्टि हो गई! आपकी डिलीवरी 2026-12-24 (morning) के लिए फिर से शेड्यूल कर दी गई है।';
    const taText = 'உறுதிப்படுத்தப்பட்டது! உங்கள் டெலிவரி 2026-12-24 (evening) அன்று மீண்டும் ஏற்பாடு செய்யப்பட்டுள்ளது.';

    const hiConv = await Conversation.create({
      awb: 'SCRIPT-HI-1',
      language: 'hi',
      messages: [
        { role: 'customer', text: 'हाँ चाहिए, कल सुबह आ जाइए।', language: 'hi' },
        { role: 'agent', text: hiText, language: 'hi' },
      ],
    });
    const taConv = await Conversation.create({
      awb: 'SCRIPT-TA-1',
      language: 'ta',
      messages: [
        { role: 'customer', text: 'ஆம் வேண்டும். நாளை மாலை வாருங்கள்.', language: 'ta' },
        { role: 'agent', text: taText, language: 'ta' },
      ],
    });

    const hiReloaded = await Conversation.findById(hiConv._id).lean();
    const taReloaded = await Conversation.findById(taConv._id).lean();

    assert.equal(hiReloaded.messages[1].text, hiText);
    assert.match(hiReloaded.messages[1].text, DEVANAGARI_RE);
    assert.equal(taReloaded.messages[1].text, taText);
    assert.match(taReloaded.messages[1].text, TAMIL_RE);
  });
});
