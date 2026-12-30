import { z } from 'zod';

export const CURRENT_SCHEMA_VERSION = '2.0.0' as const;
export const SUPPORTED_SCHEMA_VERSIONS = ['1.0.0', '1.1.0', '2.0.0'] as const;
export const SUPPORTED_MOLD_SCHEMA = '1.0.0' as const;
export const SUPPORTED_THEME_SCHEMA = '1.0.0' as const;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ?? null
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.localeCompare(b);
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

export function isSupportedSchemaVersion(raw: string): boolean {
  if ((SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(raw)) {
    return true;
  }
  const parsed = parseSemver(raw);
  return Boolean(parsed && parsed.major === 2 && parsed.prerelease === null);
}

/**
 * Forward-compatible 2.x schema version validator:
 * accepts legacy 1.0.0 / 1.1.0 as well as any 2.x.y minor/patch version so an
 * un-updated 2.0 client syncing with a newer 2.x client never fails to load.
 */
export const SchemaVersionSchema = z
  .string()
  .refine(
    (val) => isSupportedSchemaVersion(val),
    'Unsupported schemaVersion (expected 1.0.0, 1.1.0, or 2.x.y)'
  );

export function resolvePreservedSchemaVersion(existingVersion?: string): string {
  if (
    existingVersion &&
    isSupportedSchemaVersion(existingVersion) &&
    compareSemver(existingVersion, CURRENT_SCHEMA_VERSION) > 0
  ) {
    return existingVersion;
  }
  return CURRENT_SCHEMA_VERSION;
}

export type SchemaVersion = string;
