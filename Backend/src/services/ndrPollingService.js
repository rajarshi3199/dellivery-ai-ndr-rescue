import { Shipment } from '../models/Shipment.js';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { PollState } from '../models/PollState.js';
import { defaultTmsClient } from '../integrations/tms/tmsClient.js';
import { DEFAULT_TMS_PER_PAGE } from '../integrations/tms/tmsConfig.js';
import {
  extractAwbFromRecord,
  extractNdrEventId,
  extractNdrListPage,
  extractOccurredAt,
  extractStatusFromRecord,
} from '../integrations/tms/tmsResponseAdapter.js';
import { classifyAxiosError } from '../integrations/tms/tmsErrors.js';
import { logger } from '../config/logger.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from './timelineService.js';
import { parseExplicitLanguage } from '../agents/policyGuardrails.js';

function formatProgress(state) {
  if (!state) {
    return {
      status: 'idle',
      running: false,
      currentPage: 1,
      lastSuccessfulPage: 0,
      totalRemote: null,
      totalPages: null,
      percentComplete: 0,
      fetched: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      remaining: null,
      lastError: null,
      lastStartedAt: null,
      lastCompletedAt: null,
    };
  }
  const s = state.lastRunStats || {};
  const totalRemote = typeof state.totalRemote === 'number' ? state.totalRemote : null;
  const fetched = s.fetched ?? s.recordsSeen ?? 0;
  const remaining =
    state.status === 'completed'
      ? 0
      : typeof s.remaining === 'number'
        ? s.remaining
        : totalRemote !== null
          ? Math.max(0, totalRemote - fetched)
          : null;
  const percentComplete =
    state.status === 'completed'
      ? 100
      : totalRemote && totalRemote > 0
        ? Math.min(99, Math.round((fetched / totalRemote) * 100))
        : 0;

  const totalPages = typeof state.totalPages === 'number' ? state.totalPages : null;
  const displayPage =
    state.status === 'completed' && totalPages !== null
      ? totalPages
      : state.currentPage || 1;

  return {
    key: state.key,
    status: state.status,
    running: state.status === 'running',
    currentPage: displayPage,
    lastSuccessfulPage:
      state.status === 'completed' && totalPages !== null
        ? totalPages
        : state.lastSuccessfulPage || 0,
    totalRemote,
    totalPages,
    percentComplete,
    pagesFetched: s.pagesFetched ?? 0,
    fetched,
    inserted: s.inserted ?? s.recordsUpserted ?? 0,
    updated: s.updated ?? 0,
    skipped: s.skipped ?? s.duplicatesSkipped ?? 0,
    failed: s.failed ?? 0,
    remaining,
    lastError: state.lastError?.message ? state.lastError : null,
    lastStartedAt: state.lastStartedAt || null,
    lastCompletedAt: state.lastCompletedAt || null,
  };
}

export class NdrPollingService {
  constructor({
    tmsClient = defaultTmsClient,
    shipmentModel = Shipment,
    eventModel = ShipmentEvent,
    pollStateModel = PollState,
    log = logger,
    perPage = DEFAULT_TMS_PER_PAGE,
    maxPagesPerRun = 100,
  } = {}) {
    this.tmsClient = tmsClient;
    this.shipmentModel = shipmentModel;
    this.eventModel = eventModel;
    this.pollStateModel = pollStateModel;
    this.log = log;
    this.perPage = Math.min(Math.max(1, perPage), 50);
    this.maxPagesPerRun = maxPagesPerRun;
    this.activeJobs = new Map();
  }

  /**
   * Polls GET /v1/ndr across pages (per_page=50).
   * Persists each page incrementally and checkpoints PollState after every page
   * so temporary failures or restarts never lose previously synced records.
   */
  async syncNdrEvents({
    status = 'open',
    startPage = null,
    resume = true,
    maxPages = null,
  } = {}) {
    const stateKey = `ndr:${status}`;
    const existingState = await this.pollStateModel.findOne({ key: stateKey });
    const pageCap = maxPages !== null ? Math.max(1, Number(maxPages)) : this.maxPagesPerRun;

    let page = 1;
    let isResuming = false;
    if (startPage !== null && startPage >= 1) {
      page = startPage;
    } else if (
      resume &&
      existingState &&
      (existingState.status === 'failed' || existingState.status === 'running') &&
      existingState.lastSuccessfulPage >= 1
    ) {
      page = existingState.lastSuccessfulPage + 1;
      isResuming = true;
    }

    const prevStats = isResuming ? existingState.lastRunStats || {} : {};
    const stats = {
      statusFilter: status,
      startingPage: page,
      pagesFetched: isResuming ? prevStats.pagesFetched || 0 : 0,
      recordsSeen: isResuming ? prevStats.recordsSeen || 0 : 0,
      recordsUpserted: isResuming ? prevStats.recordsUpserted || 0 : 0,
      duplicatesSkipped: isResuming ? prevStats.duplicatesSkipped || 0 : 0,
      fetched: isResuming ? prevStats.fetched || prevStats.recordsSeen || 0 : 0,
      inserted: isResuming ? prevStats.inserted || 0 : 0,
      updated: isResuming ? prevStats.updated || 0 : 0,
      skipped: isResuming ? prevStats.skipped || prevStats.duplicatesSkipped || 0 : 0,
      failed: isResuming ? prevStats.failed || 0 : 0,
      remaining: isResuming ? prevStats.remaining ?? null : null,
      recordsWithoutAwb: 0,
    };

    let totalRemote = isResuming ? existingState.totalRemote ?? null : null;
    let totalPages = isResuming ? existingState.totalPages ?? null : null;

    await this.pollStateModel.findOneAndUpdate(
      { key: stateKey },
      {
        $set: {
          status: 'running',
          currentPage: page,
          totalRemote,
          totalPages,
          lastStartedAt: new Date(),
          lastError: { code: null, message: null, at: null },
          lastRunStats: {
            pagesFetched: stats.pagesFetched,
            recordsSeen: stats.recordsSeen,
            recordsUpserted: stats.recordsUpserted,
            duplicatesSkipped: stats.duplicatesSkipped,
            fetched: stats.fetched,
            inserted: stats.inserted,
            updated: stats.updated,
            skipped: stats.skipped,
            failed: stats.failed,
            remaining: stats.remaining,
          },
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    let pagesThisRun = 0;
    let reachedEnd = false;

    try {
      while (pagesThisRun < pageCap) {
        const response = await this.tmsClient.listNdr({
          status,
          page,
          perPage: this.perPage,
        });

        const { items, hasMore } = extractNdrListPage(response.data, {
          page,
          perPage: this.perPage,
        });

        if (typeof response.data?.total === 'number') {
          totalRemote = response.data.total;
          totalPages = Math.ceil(totalRemote / this.perPage);
        }

        pagesThisRun += 1;
        stats.pagesFetched += 1;
        stats.recordsSeen += items.length;
        stats.fetched += items.length;

        const now = new Date();
        for (const item of items) {
          const awb = extractAwbFromRecord(item);
          if (!awb) {
            stats.recordsWithoutAwb += 1;
            stats.failed += 1;
            this.log.warn(
              { page, status, itemKeys: item && typeof item === 'object' ? Object.keys(item) : [] },
              'Skipping NDR record without identifiable awb field'
            );
            continue;
          }

          try {
            const dedupeKey = extractNdrEventId(item, awb);
            const occurredAt = extractOccurredAt(item);
            const itemStatus = extractStatusFromRecord(item);

            const eventRes = await recordTimelineEvent(
              {
                dedupeKey,
                awb,
                source: 'tms_ndr_poll',
                actor: 'tms',
                eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED,
                status: itemStatus || status,
                occurredAt: occurredAt || now,
                details: {
                  ndrId: dedupeKey,
                  reasonCode: item?.reason_code || null,
                  attemptNo: item?.attempt_no ?? null,
                  paymentMode: item?.payment_mode || null,
                  codAmount: item?.cod_amount ?? null,
                  city: item?.address?.city || null,
                  pincode: item?.address?.pincode || null,
                  pollPage: page,
                },
                rawPayload: item,
                preserveRaw: true,
              },
              { eventModel: this.eventModel, log: this.log }
            );

            const explicitLang = parseExplicitLanguage(item?.customer?.preferred_language);
            const shipSetFields = {
              ndrStatus: status,
              latestNdrId: dedupeKey,
              lastSyncedAt: now,
              rawSnapshot: item,
              'syncMetadata.source': 'tms_ndr_poll',
              'syncMetadata.lastPollPage': page,
              'syncMetadata.lastHttpStatus': response.status,
            };
            if (explicitLang) {
              shipSetFields.preferredLanguage = explicitLang;
            }

            // Check prior shipment fields so unchanged re-polls count as SKIPPED, not UPDATED
            const priorShip = await this.shipmentModel
              .findOne({ awb })
              .select('latestNdrId preferredLanguage ndrStatus syncMetadata.lastPollPage')
              .lean();

            const shipRes = await this.shipmentModel.updateOne(
              { awb },
              {
                $set: shipSetFields,
                $setOnInsert: {
                  awb,
                  status: itemStatus,
                },
              },
              { upsert: true }
            );

            if (eventRes?.inserted) {
              stats.recordsUpserted += 1;
            } else {
              stats.duplicatesSkipped += 1;
            }

            // Mutually exclusive buckets so: inserted + updated + skipped + failed === fetched
            if (shipRes.upsertedCount > 0 || !priorShip) {
              stats.inserted += 1;
            } else {
              const dataChanged =
                Boolean(eventRes?.inserted) ||
                priorShip.latestNdrId !== dedupeKey ||
                priorShip.ndrStatus !== status ||
                (explicitLang && priorShip.preferredLanguage !== explicitLang);

              if (dataChanged) {
                stats.updated += 1;
              } else {
                stats.skipped += 1;
              }
            }
          } catch (recordErr) {
            stats.failed += 1;
            this.log.error(
              { awb, page, err: recordErr.message },
              'Failed to persist individual NDR record during sync'
            );
          }
        }

        if (!hasMore || items.length === 0) {
          reachedEnd = true;
          stats.remaining = 0;
        } else if (totalRemote !== null) {
          stats.remaining = Math.max(0, totalRemote - page * this.perPage);
        }

        // Checkpoint progress immediately after persisting each page
        await this.pollStateModel.findOneAndUpdate(
          { key: stateKey },
          {
            $set: {
              currentPage: page,
              lastSuccessfulPage: page,
              totalRemote,
              totalPages,
              lastRunStats: {
                pagesFetched: stats.pagesFetched,
                recordsSeen: stats.recordsSeen,
                recordsUpserted: stats.recordsUpserted,
                duplicatesSkipped: stats.duplicatesSkipped,
                fetched: stats.fetched,
                inserted: stats.inserted,
                updated: stats.updated,
                skipped: stats.skipped,
                failed: stats.failed,
                remaining: stats.remaining,
              },
            },
          }
        );

        if (reachedEnd) {
          break;
        }

        page += 1;
      }

      const finalStatus = reachedEnd ? 'completed' : 'failed';
      const finalState = await this.pollStateModel.findOneAndUpdate(
        { key: stateKey },
        {
          $set: {
            status: finalStatus,
            // Preserve actual last processed page (e.g. 41/41) instead of resetting to 1;
            // next completed-state sync still begins at page 1 because resume only applies to failed/running.
            currentPage: page,
            lastSuccessfulPage: reachedEnd ? page : page - 1,
            totalRemote,
            totalPages,
            ...(reachedEnd ? { lastCompletedAt: new Date() } : {}),
            ...(reachedEnd
              ? {}
              : {
                  lastError: {
                    code: 'BATCH_LIMIT_REACHED',
                    message: `Paused after batch limit (${pageCap} pages). Resume to continue.`,
                    at: new Date(),
                  },
                }),
            lastRunStats: {
              pagesFetched: stats.pagesFetched,
              recordsSeen: stats.recordsSeen,
              recordsUpserted: stats.recordsUpserted,
              duplicatesSkipped: stats.duplicatesSkipped,
              fetched: stats.fetched,
              inserted: stats.inserted,
              updated: stats.updated,
              skipped: stats.skipped,
              failed: stats.failed,
              remaining: stats.remaining,
            },
          },
        },
        { returnDocument: 'after' }
      );

      return { stats, pollState: finalState, progress: formatProgress(finalState) };
    } catch (rawError) {
      const err = classifyAxiosError(rawError);
      await this.pollStateModel.findOneAndUpdate(
        { key: stateKey },
        {
          $set: {
            status: 'failed',
            currentPage: page,
            totalRemote,
            totalPages,
            lastError: {
              code: err.code || 'POLL_ERROR',
              message: err.message,
              at: new Date(),
            },
            lastRunStats: {
              pagesFetched: stats.pagesFetched,
              recordsSeen: stats.recordsSeen,
              recordsUpserted: stats.recordsUpserted,
              duplicatesSkipped: stats.duplicatesSkipped,
              fetched: stats.fetched,
              inserted: stats.inserted,
              updated: stats.updated,
              skipped: stats.skipped,
              failed: stats.failed,
              remaining: stats.remaining,
            },
          },
        }
      );
      throw err;
    }
  }

  /**
   * Starts a non-blocking, single-flight background sync job so browser requests
   * return immediately (202 Accepted) and poll GET /api/tms/sync/status.
   */
  async startBackgroundSync({ status = 'open', resume = true, startPage = null, maxPages = null } = {}) {
    const stateKey = `ndr:${status}`;

    if (this.activeJobs.has(stateKey)) {
      const current = await this.pollStateModel.findOne({ key: stateKey }).lean();
      return {
        accepted: true,
        alreadyRunning: true,
        stateKey,
        progress: formatProgress(current),
      };
    }

    const jobPromise = this.syncNdrEvents({ status, resume, startPage, maxPages })
      .catch((err) => {
        this.log.error(
          { stateKey, code: err.code, message: err.message },
          'Background TMS sync job failed'
        );
      })
      .finally(() => {
        this.activeJobs.delete(stateKey);
      });

    this.activeJobs.set(stateKey, jobPromise);

    // Give MongoDB a moment to record status: 'running' for the immediate 202 payload
    await new Promise((resolve) => setTimeout(resolve, 20));
    const state = await this.pollStateModel.findOne({ key: stateKey }).lean();

    return {
      accepted: true,
      alreadyRunning: false,
      stateKey,
      progress: formatProgress(state),
    };
  }

  async getSyncStatus(status = 'open') {
    const stateKey = `ndr:${status}`;
    const state = await this.pollStateModel.findOne({ key: stateKey }).lean();
    const progress = formatProgress(state);
    progress.running = this.activeJobs.has(stateKey);
    return progress;
  }

  async getPollStates() {
    return this.pollStateModel.find({}).sort({ key: 1 }).lean();
  }
}

export const defaultNdrPollingService = new NdrPollingService();
