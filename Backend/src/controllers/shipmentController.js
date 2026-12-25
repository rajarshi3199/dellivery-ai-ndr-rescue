import { z } from 'zod';
import { Shipment } from '../models/Shipment.js';
import { Conversation } from '../models/Conversation.js';
import { defaultShipmentService } from '../services/shipmentService.js';
import { getShipmentTimelineEvents } from '../services/timelineService.js';
import { maskPii, maskString } from '../utils/piiMask.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';

const listShipmentsQuerySchema = z.object({
  status: z.enum(['open', 'closed']).optional(),
  shipmentStatus: z.string().trim().optional(),
  failureReason: z.string().trim().optional(),
  language: z.enum(['en', 'hi', 'hinglish', 'ta']).optional(),
  paymentMode: z.string().trim().optional(),
  conversationStatus: z
    .enum([
      'active',
      'awaiting_confirmation',
      'human_takeover',
      'resolved',
      'opted_out',
      'closed_politely',
      'escalated_to_ops',
    ])
    .optional(),
  search: z.string().trim().optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(25),
});

function sanitizeShipmentRow(shipment, latestConv = null) {
  const raw = shipment.rawSnapshot || {};
  const rawName = raw?.customer?.name || null;
  return {
    _id: shipment._id,
    awb: shipment.awb,
    brand: raw?.brand || null,
    customerNameMasked: rawName ? maskString(rawName) : null,
    failureReason: raw?.reason_code || null,
    city: raw?.address?.city || null,
    pincode: raw?.address?.pincode || null,
    language: latestConv?.language || shipment.preferredLanguage || raw?.customer?.preferred_language || null,
    paymentMode: raw?.payment_mode || null,
    codAmount: typeof raw?.cod_amount === 'number' ? raw.cod_amount : null,
    status: shipment.status || raw?.status || null,
    ndrStatus: shipment.ndrStatus,
    optedOut: shipment.optedOut,
    lastSyncedAt: shipment.lastSyncedAt,
    updatedAt: shipment.updatedAt,
    latestConversation: latestConv
      ? {
          id: String(latestConv._id),
          status: latestConv.status,
          language: latestConv.language,
          lastIntent: latestConv.lastIntent,
          outcome: latestConv.outcome,
          updatedAt: latestConv.updatedAt,
          humanTakeoverActive: Boolean(latestConv.humanTakeover?.active),
        }
      : null,
  };
}

export async function listShipments(req, res, next) {
  try {
    const parsed = listShipmentsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new TmsValidationError('Invalid shipment query parameters.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    const {
      status,
      shipmentStatus,
      failureReason,
      language,
      paymentMode,
      conversationStatus,
      search,
      from,
      to,
      page,
      limit,
    } = parsed.data;

    const filter = {};
    if (status) filter.ndrStatus = status;
    if (shipmentStatus) {
      if (shipmentStatus.toLowerCase() === 'open') {
        filter.$and = [
          ...(filter.$and || []),
          {
            $or: [
              { status: { $regex: /^open$/i } },
              { 'rawSnapshot.status': { $regex: /^open$/i } },
              {
                $and: [
                  { status: { $in: [null, ''] } },
                  { 'rawSnapshot.status': { $in: [null, ''] } },
                  { ndrStatus: 'open' },
                  { optedOut: { $ne: true } },
                ],
              },
            ],
          },
        ];
      } else {
        filter.$and = [
          ...(filter.$and || []),
          { $or: [{ status: shipmentStatus }, { 'rawSnapshot.status': shipmentStatus }] },
        ];
      }
    }
    if (failureReason) filter['rawSnapshot.reason_code'] = failureReason;
    if (paymentMode) filter['rawSnapshot.payment_mode'] = new RegExp(`^${paymentMode}$`, 'i');
    if (search) filter.awb = { $regex: search, $options: 'i' };
    if (from || to) {
      filter.lastSyncedAt = {};
      if (from) {
        const d = new Date(from);
        if (!Number.isNaN(d.getTime())) filter.lastSyncedAt.$gte = d;
      }
      if (to) {
        const d = new Date(to);
        if (!Number.isNaN(d.getTime())) {
          d.setUTCHours(23, 59, 59, 999);
          filter.lastSyncedAt.$lte = d;
        }
      }
    }

    // Optional cross-collection filtering by effective language or latest conversation status.
    // Precedence MUST match sanitizeShipmentRow:
    //   latestConv.language -> shipment.preferredLanguage -> rawSnapshot.customer.preferred_language
    if (language || conversationStatus) {
      const latestConvs = await Conversation.aggregate([
        { $sort: { updatedAt: -1, _id: -1 } },
        {
          $group: {
            _id: '$awb',
            language: { $first: '$language' },
            status: { $first: '$status' },
          },
        },
      ]);

      const convAwbsWithLanguage = [];
      const matchedConvAwbs = [];
      const fallbackConvStatusAwbs = [];

      for (const c of latestConvs) {
        const hasConvLang = typeof c.language === 'string' && c.language.trim() !== '';
        if (hasConvLang) {
          convAwbsWithLanguage.push(c._id);
        }
        const statusMatch = !conversationStatus || c.status === conversationStatus;
        if (conversationStatus) {
          if (!statusMatch) continue;
          if (!language || (hasConvLang && c.language === language)) {
            matchedConvAwbs.push(c._id);
          } else if (!hasConvLang) {
            fallbackConvStatusAwbs.push(c._id);
          }
        } else if (hasConvLang && c.language === language) {
          matchedConvAwbs.push(c._id);
        }
      }

      const shipmentLangMatch = language
        ? {
            $or: [
              { preferredLanguage: language },
              {
                $and: [
                  { preferredLanguage: { $in: [null, ''] } },
                  { 'rawSnapshot.customer.preferred_language': language },
                ],
              },
            ],
          }
        : null;

      if (conversationStatus) {
        const statusOrClauses = [];
        if (matchedConvAwbs.length > 0) {
          statusOrClauses.push({ awb: { $in: matchedConvAwbs } });
        }
        if (language && fallbackConvStatusAwbs.length > 0) {
          statusOrClauses.push({
            $and: [{ awb: { $in: fallbackConvStatusAwbs } }, shipmentLangMatch],
          });
        }
        if (statusOrClauses.length === 0) {
          return res.status(200).json({
            status: 'ok',
            data: [],
            pagination: { page, limit, total: 0, totalPages: 0 },
          });
        }
        filter.$and = [...(filter.$and || []), { $or: statusOrClauses }];
      } else {
        const langOrClauses = [
          {
            $and: [
              ...(convAwbsWithLanguage.length > 0
                ? [{ awb: { $nin: convAwbsWithLanguage } }]
                : []),
              shipmentLangMatch,
            ],
          },
        ];
        if (matchedConvAwbs.length > 0) {
          langOrClauses.push({ awb: { $in: matchedConvAwbs } });
        }
        filter.$and = [...(filter.$and || []), { $or: langOrClauses }];
      }
    }

    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      Shipment.find(filter).sort({ lastSyncedAt: -1, updatedAt: -1 }).skip(skip).limit(limit).lean(),
      Shipment.countDocuments(filter),
    ]);

    const awbs = items.map((i) => i.awb);
    const convs = awbs.length
      ? await Conversation.find({ awb: { $in: awbs } })
          .sort({ updatedAt: -1, _id: -1 })
          .select('awb status language lastIntent outcome updatedAt humanTakeover')
          .lean()
      : [];
    const latestConvByAwb = new Map();
    for (const c of convs) {
      if (!latestConvByAwb.has(c.awb)) latestConvByAwb.set(c.awb, c);
    }

    res.status(200).json({
      status: 'ok',
      data: items.map((s) => sanitizeShipmentRow(s, latestConvByAwb.get(s.awb) || null)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 0,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getShipmentByAwb(req, res, next) {
  try {
    const awb = String(req.params.awb || '').trim();
    if (!awb) throw new TmsValidationError('AWB parameter is required.');

    const refresh = req.query.refresh === 'true';
    let shipment = await Shipment.findOne({ awb }).lean();

    if (!shipment || refresh) {
      const fetched = await defaultShipmentService.getShipment(awb);
      shipment = fetched.shipment;
    }

    const latestConv = await Conversation.findOne({ awb })
      .sort({ updatedAt: -1 })
      .select('awb status language lastIntent outcome updatedAt humanTakeover')
      .lean();

    res.status(200).json({
      status: 'ok',
      data: {
        ...shipment,
        rawSnapshot: maskPii(shipment.rawSnapshot),
        summary: sanitizeShipmentRow(shipment, latestConv),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getShipmentTimeline(req, res, next) {
  try {
    const awb = String(req.params.awb || '').trim();
    if (!awb) throw new TmsValidationError('AWB parameter is required.');

    const refresh = req.query.refresh === 'true';
    const order = req.query.order === 'desc' ? 'desc' : 'asc';
    if (refresh) {
      await defaultShipmentService.getShipment(awb);
    }

    const [shipment, events] = await Promise.all([
      Shipment.findOne({ awb }).select('awb rawTimeline lastTimelineSyncedAt').lean(),
      getShipmentTimelineEvents(awb, { order }),
    ]);

    if (!shipment && events.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: `Shipment ${awb} not found locally. Pass ?refresh=true to fetch from TMS.`,
      });
    }

    const safeEvents = events.map((ev) => ({
      ...ev,
      rawPayload: ev.rawPayload ? maskPii(ev.rawPayload) : null,
    }));
    const safeTmsTimeline = Array.isArray(shipment?.rawTimeline)
      ? shipment.rawTimeline.map((entry) => maskPii(entry))
      : [];

    res.status(200).json({
      status: 'ok',
      awb,
      order,
      lastTimelineSyncedAt: shipment?.lastTimelineSyncedAt || null,
      tmsTimeline: safeTmsTimeline,
      events: safeEvents,
    });
  } catch (err) {
    next(err);
  }
}
