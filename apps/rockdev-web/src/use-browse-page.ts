import { useCallback, useEffect, useRef, useState } from "react";

/** A failed page is retryable; a superseded request cannot append to a new query. */
export function useBrowsePage<T>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null }>,
  enabled = true,
) {
  const [items, setItems] = useState<T[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const failedCursor = useRef<string | undefined>(undefined);
  const request = useCallback((cursor?: string) => {
    if (!enabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError(undefined);
    void load(cursor, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      if (page.nextCursor !== null && page.nextCursor === cursor) throw new Error("Browse pagination did not advance");
      setItems(current => cursor ? [...(current ?? []), ...page.items] : page.items);
      setNext(page.nextCursor); failedCursor.current = undefined;
    }).catch(caught => {
      if (controller.signal.aborted) return;
      failedCursor.current = cursor;
      setError(caught instanceof Error ? caught.message : "Browse unavailable");
    }).finally(() => {
      if (active.current !== controller) return;
      active.current = undefined; setLoading(false);
    });
  }, [enabled, load]);
  useEffect(() => {
    setItems(undefined); setNext(null); setError(undefined); setLoading(false);
    failedCursor.current = undefined;
    request();
    return () => { active.current?.abort(); active.current = undefined; };
  }, [request]);
  return { items, next, error, loading,
    retry: () => request(failedCursor.current),
    loadMore: () => { if (next) request(next); },
  };
}
