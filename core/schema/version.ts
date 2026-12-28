export const CURRENT_SCHEMA_VERSION = '2.0.0' as const;
export const SUPPORTED_SCHEMA_VERSIONS = ['1.0.0', '1.1.0', '2.0.0'] as const;
export const SUPPORTED_MOLD_SCHEMA = '1.0.0' as const;
export const SUPPORTED_THEME_SCHEMA = '1.0.0' as const;

export type SchemaVersion = (typeof SUPPORTED_SCHEMA_VERSIONS)[number];
