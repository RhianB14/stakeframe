import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';

const storageKey = (name: string) => `stakeframe.filters.v1.${name}`;

export function readSavedFilter<T>(name: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(storageKey(name));
    if (raw === null) return fallback;
    const saved: unknown = JSON.parse(raw);
    if (saved !== null && typeof saved === typeof fallback && !Array.isArray(saved)) {
      return (
        fallback !== null && typeof fallback === 'object' ? { ...fallback, ...saved } : saved
      ) as T;
    }
    if (fallback === null && saved === null) return fallback;
  } catch {
    // Storage may be unavailable in a private browser context.
  }
  return fallback;
}

export function useSavedFilter<T>(name: string, fallback: T) {
  const [value, setValue] = useState(() => readSavedFilter(name, fallback));
  const changed = useRef(false);
  const update = useCallback((action: SetStateAction<T>) => {
    changed.current = true;
    setValue(action);
  }, []);

  useEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    try {
      window.localStorage.setItem(storageKey(name), JSON.stringify(value));
    } catch {
      // Keep the filter usable for this visit when storage is unavailable.
    }
  }, [name, value]);

  return [value, update] as const;
}
