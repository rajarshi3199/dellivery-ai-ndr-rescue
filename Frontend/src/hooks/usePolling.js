import { useEffect, useRef } from 'react';

/**
 * Controlled polling hook that avoids overlapping calls and pauses when the tab is hidden.
 */
export default function usePolling(callback, intervalMs = 15000, enabled = true) {
  const savedCb = useRef(callback);
  const inFlight = useRef(false);

  useEffect(() => {
    savedCb.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled || !intervalMs) return undefined;

    const timer = setInterval(async () => {
      if (document.hidden || inFlight.current) return;
      inFlight.current = true;
      try {
        await savedCb.current();
      } finally {
        inFlight.current = false;
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs, enabled]);
}
