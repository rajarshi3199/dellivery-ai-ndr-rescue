import mongoose from 'mongoose';

const pollStateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['idle', 'running', 'completed', 'failed'],
      default: 'idle',
    },
    currentPage: {
      type: Number,
      default: 1,
    },
    lastSuccessfulPage: {
      type: Number,
      default: 0,
    },
    totalRemote: {
      type: Number,
      default: null,
    },
    totalPages: {
      type: Number,
      default: null,
    },
    lastStartedAt: {
      type: Date,
      default: null,
    },
    lastCompletedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      code: { type: String, default: null },
      message: { type: String, default: null },
      at: { type: Date, default: null },
    },
    lastRunStats: {
      pagesFetched: { type: Number, default: 0 },
      recordsSeen: { type: Number, default: 0 },
      recordsUpserted: { type: Number, default: 0 },
      duplicatesSkipped: { type: Number, default: 0 },
      // Extended M5 progress counters
      fetched: { type: Number, default: 0 },
      inserted: { type: Number, default: 0 },
      updated: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      remaining: { type: Number, default: null },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const PollState = mongoose.model('PollState', pollStateSchema);
