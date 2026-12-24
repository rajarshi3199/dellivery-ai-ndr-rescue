import mongoose from 'mongoose';

const shipmentSchema = new mongoose.Schema(
  {
    awb: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    status: {
      type: String,
      default: null,
      index: true,
    },
    ndrStatus: {
      type: String,
      enum: ['open', 'closed', null],
      default: null,
      index: true,
    },
    latestNdrId: {
      type: String,
      default: null,
    },
    preferredLanguage: {
      type: String,
      enum: ['en', 'hi', 'hinglish', 'ta', null],
      default: null,
      index: true,
    },
    optedOut: {
      type: Boolean,
      default: false,
      index: true,
    },
    activeReattemptActionId: {
      type: String,
      default: null,
    },
    lastSyncedAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastTimelineSyncedAt: {
      type: Date,
      default: null,
    },
    // Preserves actual TMS response payloads untouched without inventing undocumented fields.
    rawSnapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    rawTimeline: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    syncMetadata: {
      source: { type: String, default: null },
      lastPollPage: { type: Number, default: null },
      lastHttpStatus: { type: Number, default: null },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

shipmentSchema.index({ ndrStatus: 1, lastSyncedAt: -1 });

export const Shipment = mongoose.model('Shipment', shipmentSchema);
