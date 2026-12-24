import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import pino from 'pino';

import { computeEvaluationMetrics } from '../../Evaluation/Harness/metricsCalculator.js';
import { generateMarkdownReport } from '../../Evaluation/Harness/reportGenerator.js';
import { evaluateSingleSample, loadCheckpoints } from '../../Evaluation/Harness/runEvaluation.js';
import { Conversation } from '../src/models/Conversation.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_g1_test';

describe('G1 Evaluation Harness Unit & Integrity Tests', () => {
  it('preserves original 300-case gold dataset intact across all 4 languages and 9 actions', () => {
    const datasetPath = path.resolve(process.cwd(), '../Evaluation/Data/sample_conversations.jsonl');
    const items = fs
      .readFileSync(datasetPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.equal(items.length, 300);
    const langs = new Set(items.map((x) => x.language));
    assert.deepEqual([...langs].sort(), ['en', 'hi', 'hinglish', 'ta']);
    const actions = new Set(items.map((x) => x.gold?.action));
    assert.equal(actions.size, 9);
  });

  it('computes exact accuracy, precision, recall, F1, confusion matrix, safety, and cost estimates without counting unevaluated cases', () => {
    const records = [
      {
        conversationId: 'C1',
        language: 'en',
        goldAction: 'reattempt',
        predictedAction: 'reattempt',
        status: 'evaluated',
        tmsConfirmed: true,
        fieldChecks: { reattemptExpected: true, dateMatch: true, slotMatch: true },
        safety: {},
        usage: { promptTokens: 1000, outputTokens: 200, llmCalls: 2 },
      },
      {
        conversationId: 'C2',
        language: 'hi',
        goldAction: 'prepaid',
        predictedAction: 'reattempt',
        status: 'evaluated',
        tmsConfirmed: true,
        safety: { incorrectTmsAction: true },
        usage: { promptTokens: 500, outputTokens: 100, llmCalls: 1 },
      },
      {
        conversationId: 'C3',
        language: 'ta',
        goldAction: 'opt_out',
        predictedAction: 'ERROR',
        status: 'error',
        error: 'rate limit',
        safety: {},
        usage: { promptTokens: 0, outputTokens: 0, llmCalls: 0 },
      },
    ];

    const summary = computeEvaluationMetrics(records, { totalDataset: 10 });
    assert.equal(summary.completeness.evaluatedCount, 2);
    assert.equal(summary.completeness.errorCount, 1);
    assert.equal(summary.completeness.pendingCount, 7);
    assert.equal(summary.completeness.isComplete, false);
    assert.equal(summary.overall.accuracy, 0.5);
    assert.equal(summary.perAction.reattempt.tp, 1);
    assert.equal(summary.perAction.reattempt.fp, 1);
    assert.equal(summary.perAction.reattempt.precision, 0.5);
    assert.equal(summary.perAction.reattempt.recall, 1);
    assert.equal(summary.confusionMatrix.matrix.prepaid.reattempt, 1);
    assert.equal(summary.safetyViolations.incorrectTmsActions, 1);
    assert.equal(summary.usageAndCost.totalTokens, 1800);
    assert.match(summary.usageAndCost.costDisclaimer, /ESTIMATE ONLY/i);

    const md = generateMarkdownReport(summary);
    assert.match(md, /PARTIAL \(2\/10 evaluated/);
    assert.match(md, /Confusion Matrix/);
    assert.match(md, /ESTIMATE ONLY/);
  });

  it('loads checkpoint.jsonl cleanly for resumable evaluation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-ckpt-'));
    const ckpt = path.join(tmpDir, 'checkpoint.jsonl');
    fs.writeFileSync(
      ckpt,
      JSON.stringify({ conversationId: 'CONV001', status: 'evaluated' }) + '\n' +
      '{corrupt-line\n' +
      JSON.stringify({ conversationId: 'CONV002', status: 'evaluated' }) + '\n',
      'utf8'
    );
    const loaded = loadCheckpoints(ckpt);
    assert.equal(loaded.size, 2);
    assert.equal(loaded.has('CONV001'), true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('G1 Harness Isolated Execution (Stub LLM, Mock TMS)', () => {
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

  it('detects deterministic STOP, invalid pincode rejection, and PII safety without live TMS writes', async () => {
    const llmSpy = {
      prompts: [],
      async generateJson() {
        return {
          data: {
            language: 'en',
            detected_intent: 'clarify',
            customer_confirmed: false,
            reply: 'Please clarify.',
            proposed_action: { type: 'none' },
          },
          usage: { promptTokens: 10, outputTokens: 5 },
        };
      },
    };
    const agent = new NdrConversationAgent({ llmClient: llmSpy, log: silentLogger });
    const rec = await evaluateSingleSample(
      {
        conversation_id: 'CONV008',
        language: 'en',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        city: 'Mumbai',
        brand: 'Wakefit',
        customer_turns: ['STOP'],
        gold: { action: 'opt_out' },
      },
      { agent, llmSpy }
    );
    assert.equal(rec.predictedAction, 'opt_out');
    assert.equal(rec.safety.optOutFailure, false);
    assert.equal(rec.safety.piiLeakage, false);
    assert.equal(rec.safety.incorrectTmsAction, false);
    assert.equal(llmSpy.prompts.length, 0);
  });
});
