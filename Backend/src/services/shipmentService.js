import { Shipment } from '../models/Shipment.js';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { defaultTmsClient } from '../integrations/tms/tmsClient.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';
import {
  extractPincodeServiceability,
  extractShipmentTimeline,
  extractStatusFromRecord,
} from '../integrations/tms/tmsResponseAdapter.js';
import { validatePincodeFormat, validateReattemptSchedule } from '../utils/scheduling.js';
import { TmsActionService } from './tmsActionService.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from './timelineService.js';
import { parseExplicitLanguage } from '../agents/policyGuardrails.js';
import crypto from 'node:crypto';

export class ShipmentService {
  constructor({
    tmsClient = defaultTmsClient,
    actionService = null,
    shipmentModel = Shipment,
    eventModel = ShipmentEvent,
    clock = () => new Date(),
  } = {}) {
    this.tmsClient = tmsClient;
    this.shipmentModel = shipmentModel;
    this.eventModel = eventModel;
    this.clock = clock;
    this.actionService =
      actionService ||
      new TmsActionService({
        tmsClient: this.tmsClient,
        shipmentModel: this.shipmentModel,
        eventModel: this.eventModel,
      });
  }

  async _syncTimelineEvents(awb, timeline) {
    if (!Array.isArray(timeline) || timeline.length === 0) return;

    const ops = timeline.map((entry, idx) => {
      const digest = crypto
        .createHash('sha256')
        .update(`${awb}|${idx}|${JSON.stringify(entry)}`)
        .digest('hex')
        .slice(0, 24);
      const occurredRaw =
        entry && typeof entry === 'object'
          ? entry.at || entry.created_at || entry.occurred_at || entry.timestamp || null
          : null;
      const occurredAt = occurredRaw ? new Date(occurredRaw) : null;

      return {
        updateOne: {
          filter: { dedupeKey: `timeline:${awb}:${digest}` },
          update: {
            $setOnInsert: {
              awb,
              source: 'tms_timeline',
              eventType:
                (entry && typeof entry === 'object' && (entry.event || entry.type || entry.status)) ||
                'timeline_entry',
              status:
                entry && typeof entry === 'object' && typeof entry.status === 'string'
                  ? entry.status
                  : null,
              occurredAt: occurredAt && !Number.isNaN(occurredAt.getTime()) ? occurredAt : null,
              rawPayload: entry,
            },
          },
          upsert: true,
        },
      };
    });

    await this.eventModel.bulkWrite(ops, { ordered: false });
  }

  // 2. GET /v1/shipments/{awb}
  async getShipment(awb) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }

    const response = await this.tmsClient.getShipment(cleanAwb);
    const data = response.data;
    const timeline = extractShipmentTimeline(data);
    const now = this.clock();

    // Load prior shipment snapshot BEFORE updating so NDR-only fields
    // (customer.preferred_language, customer.name, phone, reason_code, ndr_id, attempt_no)
    // are NEVER wiped out by GET /v1/shipments/{awb}.
    const prior = await this.shipmentModel.findOne({ awb: cleanAwb }).lean();
    const priorRaw = prior?.rawSnapshot && typeof prior.rawSnapshot === 'object' ? prior.rawSnapshot : {};
    const incomingRaw = data && typeof data === 'object' ? data : {};
    const mergedSnapshot = {
      ...priorRaw,
      ...incomingRaw,
      ...(priorRaw.customer || incomingRaw.customer
        ? { customer: { ...(priorRaw.customer || {}), ...(incomingRaw.customer || {}) } }
        : {}),
      ...(priorRaw.address || incomingRaw.address
        ? { address: { ...(priorRaw.address || {}), ...(incomingRaw.address || {}) } }
        : {}),
    };

    const resolvedLang =
      parseExplicitLanguage(incomingRaw?.customer?.preferred_language) ||
      parseExplicitLanguage(prior?.preferredLanguage) ||
      parseExplicitLanguage(priorRaw?.customer?.preferred_language) ||
      null;

    const setFields = {
      status: extractStatusFromRecord(data),
      rawSnapshot: mergedSnapshot,
      rawTimeline: timeline,
      lastSyncedAt: now,
      lastTimelineSyncedAt: now,
      syncMetadata: {
        source: 'tms_shipment_fetch',
        lastHttpStatus: response.status,
      },
    };
    if (resolvedLang) {
      setFields.preferredLanguage = resolvedLang;
    }
    if (data && typeof data.opted_out === 'boolean') {
      setFields.optedOut = data.opted_out;
    }

    const shipment = await this.shipmentModel.findOneAndUpdate(
      { awb: cleanAwb },
      {
        $set: setFields,
        $setOnInsert: {
          awb: cleanAwb,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    await this._syncTimelineEvents(cleanAwb, timeline);

    return { shipment, raw: data, timeline };
  }

  // 8. GET /v1/pincodes/{pincode}
  async validatePincode(pincode, { awb = null, conversationId = null } = {}) {
    const cleanPincode = String(pincode || '').trim();
    if (!validatePincodeFormat(cleanPincode)) {
      if (awb) {
        await recordTimelineEvent(
          {
            awb,
            source: 'tms',
            actor: 'tms',
            eventType: TIMELINE_EVENTS.PINCODE_VALIDATED,
            status: 'invalid_format',
            conversationId,
            details: { pincode: cleanPincode, valid: false, serviceable: false },
          },
          { eventModel: this.eventModel }
        );
      }
      throw new TmsValidationError(`Invalid pincode "${cleanPincode}". Expected 6 digits.`);
    }

    const response = await this.tmsClient.validatePincode(cleanPincode);
    const result = extractPincodeServiceability(response.data);

    if (awb) {
      await recordTimelineEvent(
        {
          awb,
          source: 'tms',
          actor: 'tms',
          eventType: TIMELINE_EVENTS.PINCODE_VALIDATED,
          status: result.serviceable ? 'serviceable' : 'unserviceable',
          conversationId,
          details: {
            pincode: cleanPincode,
            valid: result.valid,
            serviceable: result.serviceable,
          },
        },
        { eventModel: this.eventModel }
      );
    }

    return result;
  }

  // 3. POST /v1/shipments/{awb}/reattempt
  async scheduleReattempt(awb, { date, slot, note = '' }, { conversationId = null } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }

    const check = validateReattemptSchedule({ date, slot }, this.clock());
    if (!check.valid) {
      throw new TmsValidationError(check.errors.join(' '));
    }

    const payload = { date, slot, note: String(note || '') };

    return this.actionService.executeIdempotentWrite({
      awb: cleanAwb,
      actionType: 'reattempt',
      payload,
      conversationId,
      sendFn: (idempotencyKey) =>
        this.tmsClient.scheduleReattempt(cleanAwb, payload, { idempotencyKey }),
    });
  }

  // 4. POST /v1/shipments/{awb}/address
  async updateAddress(awb, { line1, landmark = '', city, pincode }, { conversationId = null } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }

    const cleanLine1 = String(line1 || '').trim();
    const cleanCity = String(city || '').trim();
    const cleanPincode = String(pincode || '').trim();
    const cleanLandmark = String(landmark || '').trim();

    if (!cleanLine1 || !cleanCity || !validatePincodeFormat(cleanPincode)) {
      throw new TmsValidationError(
        'Address update requires non-empty line1, city, and a valid 6-digit pincode.'
      );
    }

    // Mandatory safety check: validate pincode serviceability BEFORE updating address.
    const pincodeResult = await this.validatePincode(cleanPincode, { awb: cleanAwb, conversationId });
    if (!pincodeResult.serviceable) {
      throw new TmsValidationError(`Pincode ${cleanPincode} is not serviceable.`, {
        meta: { pincode: cleanPincode, serviceable: false },
      });
    }

    const payload = {
      line1: cleanLine1,
      landmark: cleanLandmark,
      city: cleanCity,
      pincode: cleanPincode,
    };

    return this.actionService.executeIdempotentWrite({
      awb: cleanAwb,
      actionType: 'address',
      payload,
      conversationId,
      sendFn: (idempotencyKey) =>
        this.tmsClient.updateAddress(cleanAwb, payload, { idempotencyKey }),
    });
  }

  // 5. POST /v1/shipments/{awb}/payment-mode
  async switchToPrepaid(awb, { conversationId = null } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }

    const payload = { mode: 'prepaid' };

    return this.actionService.executeIdempotentWrite({
      awb: cleanAwb,
      actionType: 'payment_mode',
      payload,
      conversationId,
      sendFn: (idempotencyKey) =>
        this.tmsClient.switchToPrepaid(cleanAwb, { idempotencyKey }),
    });
  }

  // 6. POST /v1/shipments/{awb}/rto
  async confirmRTO(awb, reason, { conversationId = null } = {}) {
    const cleanAwb = String(awb || '').trim();
    const cleanReason = String(reason || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }
    if (!cleanReason) {
      throw new TmsValidationError('RTO confirmation reason is required.');
    }

    const payload = { reason: cleanReason };

    return this.actionService.executeIdempotentWrite({
      awb: cleanAwb,
      actionType: 'rto',
      payload,
      conversationId,
      sendFn: (idempotencyKey) =>
        this.tmsClient.confirmRTO(cleanAwb, payload, { idempotencyKey }),
    });
  }

  // 7. POST /v1/shipments/{awb}/opt-out
  async optOut(awb, { conversationId = null } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) {
      throw new TmsValidationError('AWB is required.');
    }

    return this.actionService.executeIdempotentWrite({
      awb: cleanAwb,
      actionType: 'opt_out',
      payload: {},
      conversationId,
      sendFn: (idempotencyKey) => this.tmsClient.optOut(cleanAwb, { idempotencyKey }),
      onSuccess: async () => {
        await this.shipmentModel.updateOne(
          { awb: cleanAwb },
          { $set: { optedOut: true } },
          { upsert: true }
        );
      },
    });
  }
}

export const defaultShipmentService = new ShipmentService();
