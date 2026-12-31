/**
 * Centralized UI visibility switches for temporarily delisted connector features.
 *
 * Keeping backend adapters, parsers, schemas, and existing `my-space/` data intact
 * ensures 100% compatibility for existing users and allows instant re-enabling later.
 */
export const TEMPORARILY_DELISTED_CONNECTOR_IDS: ReadonlySet<string> = new Set([
  'industry-radar',
  'work-collab'
]);

/** Temporarily delist ICS & CalDAV calendar sub-features inside `calendar-bills`. */
export const CALENDAR_FEATURES_TEMPORARILY_DELISTED = true;

export const TEMPORARILY_DELISTED_CALENDAR_ENTRY_IDS: ReadonlySet<string> = new Set([
  'ics-calendar',
  'caldav'
]);

export const TEMPORARILY_DELISTED_CALENDAR_FIELD_KEYS: ReadonlySet<string> = new Set([
  'icsUrls',
  'caldavUrl',
  'caldavUsername',
  'caldavPassword'
]);

export function isConnectorTemporarilyDelisted(connectorId: string): boolean {
  return TEMPORARILY_DELISTED_CONNECTOR_IDS.has(connectorId);
}
