import mongoose from 'mongoose';

const shipmentEventSchema = new mongoose.Schema(
  {
    dedupeKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    awb: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    source: {
      type: String,
      required: true,
      enum: [
        'customer',
        'ai_agent',
        'tms',
        'operator',
        // Preserved M2 source identifiers for backward compatibility
        'tms_ndr_poll',
        'tms_timeline',
        'tms_webhook',
        'local_action',
      ],
      index: true,
    },
    // Normalized high-level actor matching M4 spec: customer | ai_agent | tms | operator
    actor: {
      type: String,
      enum: ['customer', 'ai_agent', 'tms', 'operator'],
      default: 'tms',
      index: true,
    },
    eventType: {
      type: String,
      required: true,
      index: true,
    },
    status: {
      type: String,
      default: null,
    },
    occurredAt: {
      type: Date,
      required: true,
      default: () => new Date(),
      index: true,
    },
    conversationId: {
      type: String,
      default: null,
      index: true,
    },
    tmsActionId: {
      type: String,
      default: null,
      index: true,
    },
    // Strictly PII-masked structured event details.
    details: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    // Raw event payload (PII-masked for agent/customer/operator events).
    rawPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

shipmentEventSchema.index({ awb: 1, occurredAt: 1, createdAt: 1 });
shipmentEventSchema.index({ awb: 1, eventType: 1 });

export const ShipmentEvent = mongoose.model('ShipmentEvent', shipmentEventSchema);
