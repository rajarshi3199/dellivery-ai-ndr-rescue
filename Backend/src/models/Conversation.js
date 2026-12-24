import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ['agent', 'customer', 'operator', 'system'],
      required: true,
    },
    operatorId: {
      type: String,
      default: null,
    },
    text: {
      type: String,
      required: true,
    },
    maskedText: {
      type: String,
      default: null,
    },
    language: {
      type: String,
      enum: ['en', 'hi', 'hinglish', 'ta'],
      default: 'en',
    },
    intent: {
      type: String,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
    kind: {
      type: String,
      enum: [
        'outreach',
        'reply',
        'operator_reply',
        'reminder',
        'confirmation_prompt',
        'confirmation',
        'opt_out',
        'guardrail',
        'error',
        'handoff',
      ],
      default: 'reply',
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const conversationSchema = new mongoose.Schema(
  {
    awb: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    ndrId: {
      type: String,
      default: null,
    },
    brand: {
      type: String,
      default: null,
    },
    reasonCode: {
      type: String,
      default: null,
    },
    city: {
      type: String,
      default: null,
    },
    existingPincode: {
      type: String,
      default: null,
    },
    codAmount: {
      type: Number,
      default: null,
    },
    paymentMode: {
      type: String,
      default: null,
    },
    attemptNo: {
      type: Number,
      default: null,
    },
    language: {
      type: String,
      enum: ['en', 'hi', 'hinglish', 'ta'],
      default: 'en',
    },
    status: {
      type: String,
      enum: [
        'active',
        'awaiting_confirmation',
        'human_takeover',
        'resolved',
        'opted_out',
        'closed_politely',
        'escalated_to_ops',
      ],
      default: 'active',
      index: true,
    },
    humanTakeover: {
      active: { type: Boolean, default: false, index: true },
      operatorId: { type: String, default: null },
      reason: { type: String, default: null },
      takenOverAt: { type: Date, default: null },
      resumedAt: { type: Date, default: null },
    },
    lastOutboundAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastCustomerMessageAt: {
      type: Date,
      default: null,
    },
    lastIntent: {
      type: String,
      default: null,
    },
    lastFailureReason: {
      type: String,
      default: null,
    },
    reminderCount: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    reminderSentAt: {
      type: Date,
      default: null,
    },
    reminderState: {
      status: {
        type: String,
        enum: ['none', 'claimed', 'sent', 'skipped', 'escalated'],
        default: 'none',
        index: true,
      },
      claimedAt: { type: Date, default: null },
      sentAt: { type: Date, default: null },
      escalatedAt: { type: Date, default: null },
      workerId: { type: String, default: null },
      lastError: { type: String, default: null },
    },
    messages: {
      type: [messageSchema],
      default: [],
    },
    pendingAction: {
      type: {
        type: String,
        enum: ['reattempt', 'address_update', 'prepaid', 'rto', null],
        default: null,
      },
      data: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
      },
      awaitingConfirmation: {
        type: Boolean,
        default: false,
      },
    },
    rejectedPincodes: {
      type: [String],
      default: [],
    },
    outcome: {
      action: { type: String, default: null },
      status: { type: String, default: null },
      details: { type: mongoose.Schema.Types.Mixed, default: null },
      tmsConfirmed: { type: Boolean, default: false },
      tmsActionId: { type: String, default: null },
      idempotencyKey: { type: String, default: null },
      completedAt: { type: Date, default: null },
    },
    // Stores only a SHA-256 fingerprint for eval sessions — never the raw API key.
    tmsApiKeyRef: {
      type: String,
      default: null,
    },
    isEval: {
      type: Boolean,
      default: false,
      index: true,
    },
    usage: {
      promptTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
      llmCalls: { type: Number, default: 0 },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

conversationSchema.index({ awb: 1, createdAt: -1 });

export const Conversation = mongoose.model('Conversation', conversationSchema);
