import crypto from 'node:crypto';
import { Shipment } from '../models/Shipment.js';
import { TMSAction } from '../models/TMSAction.js';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { buildIdempotencyKey, buildLogicalActionKey } from '../utils/idempotency.js';
import { maskPii } from '../utils/piiMask.js';
import { logger } from '../config/logger.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from './timelineService.js';
import {
  TmsAmbiguousWriteError,
  TmsConflictError,
  classifyAxiosError,
} from '../integrations/tms/tmsErrors.js';
import { extractShipmentTimeline } from '../integrations/tms/tmsResponseAdapter.js';

function hashSnapshot(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

export class TmsActionService {
  constructor({
    tmsClient,
    actionModel = TMSAction,
    shipmentModel = Shipment,
    eventModel = ShipmentEvent,
    log = logger,
  } = {}) {
    this.tmsClient = tmsClient;
    this.actionModel = actionModel;
    this.shipmentModel = shipmentModel;
    this.eventModel = eventModel;
    this.log = log;
  }

  async _acquireReattemptLock(awb, actionId) {
    // Ensure shipment document exists safely before atomic lock claim
    try {
      await this.shipmentModel.updateOne(
        { awb },
        { $setOnInsert: { awb, activeReattemptActionId: null } },
        { upsert: true }
      );
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }

    const locked = await this.shipmentModel.findOneAndUpdate(
      {
        awb,
        $or: [
          { activeReattemptActionId: null },
          { activeReattemptActionId: actionId },
        ],
      },
      { $set: { activeReattemptActionId: actionId } },
      { returnDocument: 'after' }
    );

    if (!locked) {
      throw new TmsConflictError(
        `Shipment ${awb} already has an active or ambiguous reattempt action. Reconcile before scheduling again.`,
        { meta: { awb } }
      );
    }
  }

  async _releaseReattemptLock(awb, actionId) {
    if (!awb) return;
    await this.shipmentModel.updateOne(
      { awb, activeReattemptActionId: actionId },
      { $set: { activeReattemptActionId: null } }
    );
  }

  async _getOrCreateAction({ awb, actionType, payload }) {
    const logicalKey = buildLogicalActionKey({ actionType, awb, payload });
    const idempotencyKey = buildIdempotencyKey(logicalKey);
    const sanitizedPayload = maskPii(payload);

    try {
      const created = await this.actionModel.create({
        awb: awb || null,
        actionType,
        logicalKey,
        idempotencyKey,
        status: 'pending',
        requestPayload: sanitizedPayload,
      });
      return { action: created, existed: false };
    } catch (err) {
      if (err?.code !== 11000) throw err;
      const existing = await this.actionModel.findOne({ logicalKey });
      if (!existing) throw err;
      return { action: existing, existed: true };
    }
  }

  /**
   * Executes a state-changing TMS action with strict MongoDB-backed idempotency:
   * 1. Persists TMSAction and stable Idempotency-Key BEFORE sending the HTTP request.
   * 2. Reuses the exact same key on retry; never generates a new key for the same logical action.
   * 3. Prevents duplicate execution if the action already succeeded/reconciled.
   * 4. Prevents concurrent conflicting reattempt actions on the same shipment.
   * 5. Marks lost responses/timeouts as `ambiguous` so callers reconcile via GET /v1/shipments/{awb}.
   */
  async executeIdempotentWrite({ awb = null, actionType, payload = {}, conversationId = null, sendFn, onSuccess = null }) {
    const { action } = await this._getOrCreateAction({ awb, actionType, payload });
    const actionId = String(action._id);

    if (action.status === 'succeeded' || action.status === 'reconciled') {
      this.log.info(
        { awb, actionType, idempotencyKey: action.idempotencyKey, status: action.status },
        'Skipping duplicate TMS write; logical action already completed'
      );
      return {
        action,
        deduplicated: true,
        data: action.responseMetadata,
      };
    }

    if (action.status === 'ambiguous') {
      throw new TmsAmbiguousWriteError(
        `Action ${action.idempotencyKey} is in ambiguous state; reconcile shipment ${awb} before retrying.`,
        { idempotencyKey: action.idempotencyKey, meta: { actionId, awb, actionType } }
      );
    }

    // Atomically transition pending/failed -> in_flight so concurrent identical callers cannot double-send
    const claimed = await this.actionModel.findOneAndUpdate(
      {
        _id: action._id,
        status: { $in: ['pending', 'failed'] },
      },
      {
        $set: {
          status: 'in_flight',
          lastAttemptAt: new Date(),
        },
        $inc: { attemptCount: 1 },
      },
      { returnDocument: 'after' }
    );

    if (!claimed) {
      throw new TmsConflictError(
        `Action ${action.idempotencyKey} is already in flight for shipment ${awb || 'N/A'}.`,
        { meta: { actionId, awb, actionType } }
      );
    }

    let lockAcquired = false;
    try {
      if (actionType === 'reattempt' && awb) {
        await this._acquireReattemptLock(awb, actionId);
        lockAcquired = true;
      }

      const response = await sendFn(claimed.idempotencyKey);

      const updated = await this.actionModel.findByIdAndUpdate(
        claimed._id,
        {
          $set: {
            status: 'succeeded',
            responseStatus: response.status,
            responseMetadata: response.data ?? null,
            lastError: { code: null, statusCode: null, message: null, retryable: null },
          },
        },
        { returnDocument: 'after' }
      );

      if (awb) {
        await recordTimelineEvent(
          {
            dedupeKey: `local:${claimed.idempotencyKey}:attempt:${updated.attemptCount}:succeeded`,
            awb,
            source: 'local_action',
            actor: 'tms',
            eventType: TIMELINE_EVENTS.TMS_WRITEBACK_SUCCEEDED,
            status: 'succeeded',
            occurredAt: new Date(),
            conversationId,
            tmsActionId: String(updated._id),
            details: {
              actionType,
              idempotencyKey: claimed.idempotencyKey,
              responseStatus: response.status,
              attemptCount: updated.attemptCount,
              tmsStatus: response.data?.status || null,
            },
            rawPayload: {
              idempotencyKey: claimed.idempotencyKey,
              responseStatus: response.status,
              responseBody: response.data ?? null,
            },
          },
          { eventModel: this.eventModel, log: this.log }
        );
      }

      if (lockAcquired) {
        await this._releaseReattemptLock(awb, actionId);
      }

      if (onSuccess) {
        await onSuccess(response, updated);
      }

      return {
        action: updated,
        deduplicated: false,
        data: response.data,
        status: response.status,
      };
    } catch (rawError) {
      const err = classifyAxiosError(rawError);
      const isAmbiguous = err instanceof TmsAmbiguousWriteError;

      // If lock wasn't acquired because another reattempt is already holding it,
      // revert this unclaimed duplicate action back to failed with conflict info.
      if (isAmbiguous) {
        await this.actionModel.findByIdAndUpdate(claimed._id, {
          $set: {
            status: 'ambiguous',
            lastError: {
              code: err.code,
              statusCode: err.statusCode,
              message: err.message,
              retryable: false,
            },
          },
        });
        if (awb) {
          await recordTimelineEvent(
            {
              dedupeKey: `local:${claimed.idempotencyKey}:attempt:${claimed.attemptCount}:ambiguous`,
              awb,
              source: 'local_action',
              actor: 'tms',
              eventType: TIMELINE_EVENTS.TMS_WRITEBACK_FAILED,
              status: 'ambiguous',
              occurredAt: new Date(),
              conversationId,
              tmsActionId: String(claimed._id),
              details: {
                actionType,
                idempotencyKey: claimed.idempotencyKey,
                ambiguous: true,
                errorCode: err.code,
                message: err.message,
                attemptCount: claimed.attemptCount,
              },
            },
            { eventModel: this.eventModel, log: this.log }
          );
        }
        // Intentionally KEEP the reattempt lock until reconciliation clears it.
        throw err;
      }

      await this.actionModel.findByIdAndUpdate(claimed._id, {
        $set: {
          status: 'failed',
          lastError: {
            code: err.code,
            statusCode: err.statusCode,
            message: err.message,
            retryable: err.retryable,
          },
        },
      });

      if (awb) {
        await recordTimelineEvent(
          {
            dedupeKey: `local:${claimed.idempotencyKey}:attempt:${claimed.attemptCount}:failed`,
            awb,
            source: 'local_action',
            actor: 'tms',
            eventType: TIMELINE_EVENTS.TMS_WRITEBACK_FAILED,
            status: 'failed',
            occurredAt: new Date(),
            conversationId,
            tmsActionId: String(claimed._id),
            details: {
              actionType,
              idempotencyKey: claimed.idempotencyKey,
              ambiguous: false,
              errorCode: err.code,
              statusCode: err.statusCode,
              message: err.message,
              attemptCount: claimed.attemptCount,
            },
          },
          { eventModel: this.eventModel, log: this.log }
        );
      }

      if (lockAcquired) {
        await this._releaseReattemptLock(awb, actionId);
      }

      throw err;
    }
  }

  /**
   * Reconciles an ambiguous write by inspecting the latest shipment details & timeline
   * from GET /v1/shipments/{awb}. Does NOT blindly guess completion — it records the
   * observed snapshot and requires explicit confirmation or unambiguous timeline evidence.
   */
  async reconcileAmbiguousAction(actionId, { markAs = null, notes = null } = {}) {
    const action = await this.actionModel.findById(actionId);
    if (!action) {
      throw new Error(`TMSAction not found: ${actionId}`);
    }
    if (!action.awb) {
      throw new Error(`TMSAction ${actionId} has no AWB to reconcile.`);
    }

    const shipmentRes = await this.tmsClient.getShipment(action.awb);
    const timeline = extractShipmentTimeline(shipmentRes.data);
    const snapshotHash = hashSnapshot(shipmentRes.data);

    await this.shipmentModel.findOneAndUpdate(
      { awb: action.awb },
      {
        $set: {
          rawSnapshot: shipmentRes.data,
          rawTimeline: timeline,
          lastSyncedAt: new Date(),
          lastTimelineSyncedAt: new Date(),
          'syncMetadata.source': 'reconciliation',
          'syncMetadata.lastHttpStatus': shipmentRes.status,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    const update = {
      'reconciliation.checkedAt': new Date(),
      'reconciliation.snapshotHash': snapshotHash,
      'reconciliation.notes': notes || 'Fetched live shipment snapshot and timeline for reconciliation.',
      'reconciliation.outcome': markAs || 'manual_review_required',
    };

    if (markAs === 'reconciled' || markAs === 'failed') {
      update.status = markAs;
    }

    const updated = await this.actionModel.findByIdAndUpdate(
      action._id,
      { $set: update },
      { returnDocument: 'after' }
    );

    if (markAs === 'reconciled' || markAs === 'failed') {
      await this._releaseReattemptLock(action.awb, String(action._id));
    }

    return {
      action: updated,
      shipmentSnapshot: shipmentRes.data,
      timelineCount: timeline.length,
    };
  }
}
