export const DEFAULT_BARK_SERVER_URL = 'https://api.day.app' as const;

export interface ParsedBarkCredentials {
  serverUrl: string;
  deviceKey: string;
  hasExplicitServerUrl: boolean;
}

const MATCHING_WRAPPERS: ReadonlyArray<readonly [string, string]> = [
  ["'", "'"],
  ['"', '"'],
  ['`', '`'],
  ['<', '>'],
  ['‘', '’'],
  ['“', '”']
];

function unwrapMatchingDelimiters(input: string): string {
  let value = input.trim();
  let changed = true;
  while (changed && value.length >= 2) {
    changed = false;
    for (const [open, close] of MATCHING_WRAPPERS) {
      if (value.startsWith(open) && value.endsWith(close)) {
        value = value.slice(open.length, value.length - close.length).trim();
        changed = true;
        break;
      }
    }
  }
  return value;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isValidDeviceKeyToken(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (/\s/.test(trimmed)) return false;
  if (/['"`<>\\?&=‘’“”]/.test(trimmed)) return false;
  if (trimmed.includes('://')) return false;
  return true;
}

function extractExplicitDeviceKey(text: string): string {
  // 1. JSON body: "device_key": "xxx" (also handles \"device_key\":\"xxx\" and single quotes)
  const jsonKeyMatch = /(?:\\?["'])device_key(?:\\?["'])\s*:\s*(?:\\?["'])([^"'\\\s]+)(?:\\?["'])/i.exec(
    text
  );
  if (jsonKeyMatch?.[1] && isValidDeviceKeyToken(jsonKeyMatch[1])) {
    return jsonKeyMatch[1].trim();
  }

  // 2. JSON array: "device_keys": ["xxx", ...]
  const jsonKeysMatch =
    /(?:\\?["'])device_keys(?:\\?["'])\s*:\s*\[\s*(?:\\?["'])([^"'\\\s]+)(?:\\?["'])/i.exec(text);
  if (jsonKeysMatch?.[1] && isValidDeviceKeyToken(jsonKeysMatch[1])) {
    return jsonKeysMatch[1].trim();
  }

  // 3. Query string or form-urlencoded payload: device_key=xxx
  const formMatch = /(?:^|[?&'"\s])device_key=([^&'"\s\\‘’“”]+)/i.exec(text);
  if (formMatch?.[1]) {
    const decoded = safeDecode(formMatch[1].trim());
    if (isValidDeviceKeyToken(decoded)) {
      return decoded;
    }
  }

  return '';
}

function tryParseHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
  } catch {
    // Not a valid HTTP(S) URL
  }
  return null;
}

function extractBarkEndpointUrl(text: string): URL | null {
  const unwrapped = unwrapMatchingDelimiters(text);
  // Direct single-line URL (may include spaces in Bark sample title/body path)
  if (/^https?:\/\//i.test(unwrapped) && !/[\r\n]/.test(unwrapped)) {
    const hasTrailingShellArgs = /['"`]\s+-/.test(unwrapped);
    if (!hasTrailingShellArgs) {
      const direct = tryParseHttpUrl(unwrapped);
      if (direct) return direct;
    }
  }

  // Extract URLs from curl commands, quoted snippets, or pasted text.
  const urlPattern =
    /(?:'(https?:\/\/[^'\r\n]+)'|"(https?:\/\/[^"\r\n]+)"|‘(https?:\/\/[^’\r\n]+)’|“(https?:\/\/[^”\r\n]+)”|(https?:\/\/[^\s'"`<>\\‘’“”]+))/gi;

  let firstValid: URL | null = null;
  let match: RegExpExecArray | null;
  while ((match = urlPattern.exec(text)) !== null) {
    const candidate = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? '').trim();
    const parsed = tryParseHttpUrl(candidate);
    if (!parsed) continue;
    if (!firstValid) firstValid = parsed;

    // Prefer the curl target endpoint over URLs inside JSON fields like "icon":"https://..."
    const before = text.slice(Math.max(0, match.index - 24), match.index);
    const looksLikeJsonProperty = /(?:\\?["'][a-zA-Z0-9_-]+\\?["']\s*:\s*)$/.test(before);
    if (!looksLikeJsonProperty) {
      return parsed;
    }
  }

  return firstValid;
}

/**
 * Parses Bark credentials from any format a user may copy from Bark App or self-hosted setups:
 * - Bare Device Key ("PR36arToEbaUumPTCAGVxV")
 * - Full Bark sample URL ("https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example")
 * - Bark GET/POST/JSON curl snippet ("curl -X GET 'https://api.day.app/PR36arToEbaUumPTCAGVxV/...'")
 * - Raw JSON payload containing device_key / device_keys
 */
export function parseBarkCredentials(
  rawInput: string,
  fallbackServerUrl: string = DEFAULT_BARK_SERVER_URL
): ParsedBarkCredentials {
  const normalizedFallback = (fallbackServerUrl.trim() || DEFAULT_BARK_SERVER_URL).replace(
    /\/+$/,
    ''
  );
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      serverUrl: normalizedFallback,
      deviceKey: '',
      hasExplicitServerUrl: false
    };
  }

  const explicitBodyKey = extractExplicitDeviceKey(trimmed);
  const parsedUrl = extractBarkEndpointUrl(trimmed);

  if (parsedUrl) {
    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1]?.toLowerCase() ?? '';
    const queryKeyRaw = parsedUrl.searchParams.get('device_key')?.trim() ?? '';
    const queryKey = isValidDeviceKeyToken(queryKeyRaw) ? queryKeyRaw : '';
    const explicitKey = explicitBodyKey || queryKey;

    if (explicitKey) {
      if (lastSegment === 'push') {
        const basePath = segments.slice(0, -1).join('/');
        return {
          serverUrl: basePath ? `${parsedUrl.origin}/${basePath}` : parsedUrl.origin,
          deviceKey: explicitKey,
          hasExplicitServerUrl: true
        };
      }
      return {
        serverUrl: parsedUrl.origin,
        deviceKey: explicitKey,
        hasExplicitServerUrl: true
      };
    }

    if (segments.length === 0 || (segments.length === 1 && lastSegment === 'push')) {
      return {
        serverUrl: parsedUrl.origin,
        deviceKey: '',
        hasExplicitServerUrl: true
      };
    }

    const firstSegment = safeDecode(segments[0] ?? '').trim();
    return {
      serverUrl: parsedUrl.origin,
      deviceKey: isValidDeviceKeyToken(firstSegment) ? firstSegment : '',
      hasExplicitServerUrl: true
    };
  }

  if (explicitBodyKey) {
    return {
      serverUrl: normalizedFallback,
      deviceKey: explicitBodyKey,
      hasExplicitServerUrl: false
    };
  }

  // Bare Device Key (strip optional surrounding quotes and leading/trailing slashes)
  const bare = unwrapMatchingDelimiters(trimmed).replace(/^\/+|\/+$/g, '');
  if (!isValidDeviceKeyToken(bare)) {
    return {
      serverUrl: normalizedFallback,
      deviceKey: '',
      hasExplicitServerUrl: false
    };
  }

  return {
    serverUrl: normalizedFallback,
    deviceKey: bare,
    hasExplicitServerUrl: false
  };
}

/**
 * Users often paste a bare Bark Device Key ("aBcDeF12345"), a full sample URL
 * ("https://api.day.app/aBcDeF12345/这里改成你自己的推送内容"), or a curl snippet copied
 * directly from Bark App ("curl -X GET 'https://api.day.app/aBcDeF12345/title/body?group=example&ttl=600'").
 * Normalize all of them cleanly so setup never fails due to paste format.
 */
export function normalizeBarkCredentials(
  rawInput: string,
  fallbackServerUrl: string = DEFAULT_BARK_SERVER_URL
): { serverUrl: string; deviceKey: string } {
  const { serverUrl, deviceKey } = parseBarkCredentials(rawInput, fallbackServerUrl);
  return { serverUrl, deviceKey };
}

export function maskBarkDeviceKey(deviceKey: string): string {
  const trimmed = deviceKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  if (trimmed.length <= 8) return `••••${trimmed.slice(-2)}`;
  if (trimmed.length <= 12) return `••••${trimmed.slice(-4)}`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
