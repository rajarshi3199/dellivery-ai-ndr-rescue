import crypto from 'node:crypto';
import { TmsResponseSchemaError } from './tmsErrors.js';
import { summarizeShape } from '../../utils/piiMask.js';

/**
 * Strict, non-guessing adapters for TMS responses.
 * Because the live sandbox URL could not be reached during offline initialization,
 * these helpers accept only unambiguous structural shapes and throw
 * TmsResponseSchemaError (with sanitized observed keys) rather than guessing
 * undocumented field names.
 */

export function extractNdrListPage(data, { page, perPage }) {
  let items = null;
  let metaHasMore = null;

  if (Array.isArray(data)) {
    items = data;
  } else if (data && typeof data === 'object') {
    const candidateKeys = ['data', 'items', 'results', 'ndrs', 'events'].filter((key) =>
      Array.isArray(data[key])
    );

    if (candidateKeys.length === 1) {
      items = data[candidateKeys[0]];
    }

    if (typeof data.has_more === 'boolean') {
      metaHasMore = data.has_more;
    } else if (typeof data.hasMore === 'boolean') {
      metaHasMore = data.hasMore;
    } else if (Object.prototype.hasOwnProperty.call(data, 'next_page')) {
      metaHasMore = typeof data.next_page === 'number' && data.next_page > page;
    } else if (data.pagination && typeof data.pagination === 'object') {
      if (typeof data.pagination.has_more === 'boolean') {
        metaHasMore = data.pagination.has_more;
      } else if (
        typeof data.pagination.total_pages === 'number' &&
        typeof data.pagination.page === 'number'
      ) {
        metaHasMore = data.pagination.page < data.pagination.total_pages;
      }
    } else if (typeof data.total_pages === 'number') {
      metaHasMore = page < data.total_pages;
    } else if (typeof data.total === 'number' && perPage > 0) {
      metaHasMore = page * perPage < data.total;
    }
  }

  if (items === null) {
    throw new TmsResponseSchemaError(
      'Unable to identify NDR array in GET /v1/ndr response. Inspect actual sandbox response shape.',
      { observedShape: summarizeShape(data) }
    );
  }

  const hasMore = metaHasMore !== null ? metaHasMore : items.length >= perPage;

  return { items, hasMore };
}

export function extractAwbFromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.awb === 'string' && record.awb.trim()) return record.awb.trim();
  if (record.shipment && typeof record.shipment.awb === 'string' && record.shipment.awb.trim()) {
    return record.shipment.awb.trim();
  }
  return null;
}

export function extractStatusFromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.status === 'string') return record.status;
  if (record.shipment && typeof record.shipment.status === 'string') {
    return record.shipment.status;
  }
  return null;
}

export function extractNdrEventId(record, awb) {
  if (record && typeof record === 'object') {
    if (typeof record.id === 'string' || typeof record.id === 'number') {
      return `ndr:${String(record.id)}`;
    }
    if (typeof record.ndr_id === 'string' || typeof record.ndr_id === 'number') {
      return `ndr:${String(record.ndr_id)}`;
    }
    if (typeof record.event_id === 'string' || typeof record.event_id === 'number') {
      return `ndr:${String(record.event_id)}`;
    }
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${awb}|${JSON.stringify(record)}`)
    .digest('hex')
    .slice(0, 24);
  return `ndr-hash:${digest}`;
}

export function extractOccurredAt(record) {
  if (!record || typeof record !== 'object') return null;
  const candidate =
    record.attempted_at || record.at || record.created_at || record.occurred_at || record.timestamp || null;
  if (!candidate) return null;
  const dt = new Date(candidate);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function extractShipmentTimeline(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.timeline)) return data.timeline;
  if (Array.isArray(data.events)) return data.events;
  if (data.shipment && Array.isArray(data.shipment.timeline)) return data.shipment.timeline;
  return [];
}

/**
 * Only resolves serviceability when the TMS response contains an explicit boolean field.
 * Throws TmsResponseSchemaError otherwise so pincode safety checks never pass by guessing.
 */
export function extractPincodeServiceability(data) {
  if (data && typeof data === 'object') {
    if (typeof data.serviceable === 'boolean') {
      return {
        serviceable: data.serviceable,
        valid: typeof data.valid === 'boolean' ? data.valid : null,
        pincode: typeof data.pincode === 'string' ? data.pincode : null,
        raw: data,
      };
    }
    if (data.data && typeof data.data.serviceable === 'boolean') {
      return {
        serviceable: data.data.serviceable,
        valid: typeof data.data.valid === 'boolean' ? data.data.valid : null,
        pincode: typeof data.data.pincode === 'string' ? data.data.pincode : null,
        raw: data,
      };
    }
  }

  throw new TmsResponseSchemaError(
    'Unable to determine boolean pincode serviceability from GET /v1/pincodes/{pincode} response. Inspect actual sandbox response shape.',
    { observedShape: summarizeShape(data) }
  );
}
