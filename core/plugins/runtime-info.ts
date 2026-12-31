import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resolveSafeChild } from '../schema/paths.js';
import { PLUGIN_HTTP_CONTRACT_VERSION } from './contract.js';

export const SERVER_RUNTIME_INFO_REL_PATH = '.runtime/server.json' as const;

/**
 * Local-only runtime discovery descriptor written to `my-space/.runtime/server.json`
 * while the workbench HTTP server is listening.
 *
 * External plugins / background scripts (e.g. Douyin collector, video analyzer) SHOULD
 * read this file first to discover the live local port/baseUrl instead of hardcoding 4310,
 * falling back to `http://127.0.0.1:4310` if absent.
 */
export const ServerRuntimeInfoSchema = z
  .object({
    schemaVersion: z.number().int().min(1).default(1),
    port: z.number().int().min(1).max(65535),
    host: z.string().min(1),
    baseUrl: z.string().url(),
    pid: z.number().int().positive(),
    workbenchVersion: z.string().min(1),
    pluginApiVersion: z.string().default(PLUGIN_HTTP_CONTRACT_VERSION),
    startedAt: z.string().min(1)
  })
  .passthrough();

export type ServerRuntimeInfo = z.infer<typeof ServerRuntimeInfoSchema>;

export function resolveServerRuntimeInfoPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, '.runtime', 'server.json');
}

export async function writeServerRuntimeInfo(
  spaceDir: string,
  input: Omit<ServerRuntimeInfo, 'schemaVersion' | 'pluginApiVersion'> & {
    schemaVersion?: number;
    pluginApiVersion?: string;
  }
): Promise<ServerRuntimeInfo> {
  const info = ServerRuntimeInfoSchema.parse({
    schemaVersion: input.schemaVersion ?? 1,
    pluginApiVersion: input.pluginApiVersion ?? PLUGIN_HTTP_CONTRACT_VERSION,
    ...input
  });
  const filePath = resolveServerRuntimeInfoPath(spaceDir);
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-server-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(info, null, 2)}\n`, 'utf-8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
  return info;
}

export async function readServerRuntimeInfo(
  spaceDir: string
): Promise<ServerRuntimeInfo | null> {
  const filePath = resolveServerRuntimeInfoPath(spaceDir);
  if (!fsSync.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = ServerRuntimeInfoSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Removes `my-space/.runtime/server.json` on shutdown ONLY if it is still owned
 * by this process (`pid`) and port (`port`), preventing concurrent instances from
 * clobbering each other's discovery record.
 */
export async function removeServerRuntimeInfoIfOwned(
  spaceDir: string,
  pid: number,
  port: number
): Promise<boolean> {
  const current = await readServerRuntimeInfo(spaceDir);
  if (!current) return false;
  if (current.pid !== pid || current.port !== port) {
    return false;
  }
  const filePath = resolveServerRuntimeInfoPath(spaceDir);
  await fs.rm(filePath, { force: true }).catch(() => undefined);
  return true;
}
