import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CAT_CURSOR_PREFERENCES,
  catCursorPreferencesSchema,
  type CatCursorPreferences,
  type CatCursorPreferencesPatch
} from '../../../schema/weather.js';

const LOCAL_STORAGE_KEY = 'czero:cat-cursor-prefs:v1';

function parsePreferences(raw: unknown): CatCursorPreferences {
  const parsed = catCursorPreferencesSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...DEFAULT_CAT_CURSOR_PREFERENCES };
}

function readCachedPreferences(): CatCursorPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_CAT_CURSOR_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CAT_CURSOR_PREFERENCES };
    return parsePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CAT_CURSOR_PREFERENCES };
  }
}

function writeCachedPreferences(prefs: CatCursorPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota or privacy storage restrictions
  }
}

export interface UseCatCursorPreferencesResult {
  preferences: CatCursorPreferences;
  saving: boolean;
  updatePreferences: (patch: CatCursorPreferencesPatch) => Promise<void>;
}

export function useCatCursorPreferences(
  deskPreferencesTick = 0
): UseCatCursorPreferencesResult {
  const [preferences, setPreferences] = useState<CatCursorPreferences>(() =>
    readCachedPreferences()
  );
  const [saving, setSaving] = useState(false);
  const latestRef = useRef<CatCursorPreferences>(preferences);

  useEffect(() => {
    latestRef.current = preferences;
  }, [preferences]);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/desk-preferences', {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { catCursor?: unknown };
      })
      .then((data) => {
        if (cancelled || !data || data.catCursor === undefined) return;
        const next = parsePreferences(data.catCursor);
        latestRef.current = next;
        setPreferences(next);
        writeCachedPreferences(next);
      })
      .catch(() => {
        // Keep local/default preferences gracefully in demo/offline environments
      });

    return () => {
      cancelled = true;
    };
  }, [deskPreferencesTick]);

  const updatePreferences = useCallback(async (patch: CatCursorPreferencesPatch) => {
    const optimistic = parsePreferences({
      ...latestRef.current,
      ...patch
    });
    latestRef.current = optimistic;
    setPreferences(optimistic);
    writeCachedPreferences(optimistic);
    setSaving(true);

    try {
      const res = await fetch('/api/desk-preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ catCursor: patch })
      });
      if (res.ok) {
        const data = (await res.json()) as { catCursor?: unknown };
        if (data?.catCursor !== undefined) {
          const confirmed = parsePreferences(data.catCursor);
          latestRef.current = confirmed;
          setPreferences(confirmed);
          writeCachedPreferences(confirmed);
        }
      }
    } catch {
      // Retain optimistic local preference even if backend is temporarily unreachable
    } finally {
      setSaving(false);
    }
  }, []);

  return { preferences, saving, updatePreferences };
}
