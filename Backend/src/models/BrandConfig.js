import mongoose from 'mongoose';

const brandConfigSchema = new mongoose.Schema(
  {
    brandKey: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    brandName: {
      type: String,
      required: true,
      trim: true,
    },
    defaultLanguage: {
      type: String,
      enum: ['en', 'hi', 'hinglish', 'ta'],
      default: 'en',
    },
    reminderDelayMinutes: {
      type: Number,
      default: 30,
      min: 5,
      max: 240,
    },
    escalationDelayMinutes: {
      type: Number,
      default: 60,
      min: 10,
      max: 480,
    },
    allowPrepaidSwitch: {
      type: Boolean,
      default: true,
    },
    allowRtoConfirmation: {
      type: Boolean,
      default: true,
    },
    // Policy-locked guardrail: cannot be disabled via API
    noPromiseGuardrailEnabled: {
      type: Boolean,
      default: true,
      immutable: true,
    },
    supportContact: {
      type: String,
      default: '',
      trim: true,
    },
    updatedBy: {
      type: String,
      default: 'operator',
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const BrandConfig = mongoose.model('BrandConfig', brandConfigSchema);
