import mongoose from 'mongoose';

const transcriptEntrySchema = new mongoose.Schema(
  {
    speaker: {
      type: String,
      enum: ['agent', 'customer'],
      required: true,
    },
    text: {
      type: String,
      required: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const stateHistoryEntrySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ['initiated', 'ringing', 'answered', 'no_answer', 'busy', 'failed', 'completed'],
      required: true,
    },
    at: {
      type: Date,
      required: true,
    },
    note: {
      type: String,
      default: '',
    },
  },
  { _id: false }
);

const voiceCallSchema = new mongoose.Schema(
  {
    awb: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    conversationId: {
      type: String,
      required: true,
      index: true,
    },
    reminderCycleKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    provider: {
      type: String,
      default: 'mock',
    },
    isMock: {
      type: Boolean,
      default: true,
    },
    isTestCall: {
      type: Boolean,
      default: false,
      index: true,
    },
    language: {
      type: String,
      enum: ['en', 'hi', 'hinglish', 'ta'],
      default: 'en',
    },
    status: {
      type: String,
      enum: ['initiated', 'ringing', 'answered', 'no_answer', 'busy', 'failed', 'completed'],
      default: 'initiated',
      index: true,
    },
    attemptNumber: {
      type: Number,
      default: 1,
      min: 1,
    },
    scenario: {
      type: String,
      enum: [
        'confirm_delivery',
        'reschedule_slot',
        'address_correction',
        'never_ordered',
        'no_answer',
        'busy',
        'failed',
        null,
      ],
      default: null,
    },
    outcome: {
      type: String,
      enum: [
        'delivery_confirmed',
        'slot_requested',
        'address_correction_requested',
        'rto_requested',
        'no_answer_escalated',
        'line_busy_escalated',
        'call_failed',
        null,
      ],
      default: null,
    },
    requiresConfirmation: {
      type: Boolean,
      default: true,
    },
    triggerSource: {
      type: String,
      enum: ['reminder_worker', 'operator', 'api'],
      default: 'operator',
    },
    transcript: {
      type: [transcriptEntrySchema],
      default: [],
    },
    stateHistory: {
      type: [stateHistoryEntrySchema],
      default: [],
    },
    durationSeconds: {
      type: Number,
      default: 0,
    },
    initiatedAt: {
      type: Date,
      default: () => new Date(),
    },
    ringingAt: {
      type: Date,
      default: null,
    },
    answeredAt: {
      type: Date,
      default: null,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

voiceCallSchema.index({ createdAt: -1 });
voiceCallSchema.index({ awb: 1, createdAt: -1 });

export const VoiceCall = mongoose.model('VoiceCall', voiceCallSchema);
