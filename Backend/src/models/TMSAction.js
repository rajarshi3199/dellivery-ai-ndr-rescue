import mongoose from 'mongoose';

const tmsActionSchema = new mongoose.Schema(
  {
    awb: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    actionType: {
      type: String,
      required: true,
      enum: ['reattempt', 'address', 'payment_mode', 'rto', 'opt_out', 'webhook', 'sandbox_ndr'],
      index: true,
    },
    logicalKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    status: {
      type: String,
      required: true,
      enum: ['pending', 'in_flight', 'succeeded', 'failed', 'ambiguous', 'reconciled'],
      default: 'pending',
      index: true,
    },
    requestPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    responseStatus: {
      type: Number,
      default: null,
    },
    responseMetadata: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    reconciliation: {
      checkedAt: { type: Date, default: null },
      outcome: { type: String, default: null },
      snapshotHash: { type: String, default: null },
      notes: { type: String, default: null },
    },
    attemptCount: {
      type: Number,
      default: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    lastError: {
      code: { type: String, default: null },
      statusCode: { type: Number, default: null },
      message: { type: String, default: null },
      retryable: { type: Boolean, default: null },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

tmsActionSchema.index({ awb: 1, actionType: 1, status: 1 });

export const TMSAction = mongoose.model('TMSAction', tmsActionSchema);
