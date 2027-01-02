import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSpaceDir } from '../schema/paths.js';
import { createKnowledgeBase } from './index.js';

export interface ParsedReindexCliArgs {
  spaceDir: string;
  json: boolean;
  semantic: boolean;
  help: boolean;
}

export function parseReindexCliArgs(argv: string[]): ParsedReindexCliArgs {
  let explicitSpaceDir: string | undefined;
  let json = false;
  let semantic = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--semantic') {
      semantic = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      explicitSpaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      explicitSpaceDir = arg.slice('--space-dir='.length);
    }
  }

  const spaceDir = resolveSpaceDir(explicitSpaceDir);
  return { spaceDir, json, semantic, help };
}

export async function runReindexCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  try {
    const args = parseReindexCliArgs(argv);

    if (args.help) {
      console.log(
        'Usage: tsx core/kb/reindex-cli.ts [--space-dir <path>] [--semantic] [--json]\n' +
          'Rebuilds <spaceDir>/kb/index.sqlite from transparent canonical files in <spaceDir>/kb/sources/.\n' +
          'Pass --semantic to also wait for local semantic vector indexing when L1 semantic search is enabled.'
      );
      return 0;
    }

    const kb = createKnowledgeBase(args.spaceDir);
    try {
      const result = await kb.reindexFromSources();
      let semanticResult = undefined;
      if (args.semantic) {
        const semStatus = await kb.getSemanticStatus();
        if (semStatus.enabled) {
          semanticResult = await kb.indexSemanticPending({ forceRebuild: true });
        }
      }
      const stats = await kb.getStats();

      if (args.json) {
        console.log(
          JSON.stringify(
            {
              spaceDir: args.spaceDir,
              result,
              ...(semanticResult ? { semanticResult } : {}),
              stats
            },
            null,
            2
          )
        );
      } else {
        console.log(
          `[kb:reindex] Rebuilt ${kb.dbPath}\n` +
            `  scanned: ${result.scannedFiles} files\n` +
            `  indexed: ${result.indexedDocuments} documents, ${result.indexedChunks} chunks\n` +
            `  skipped: ${result.skippedFiles} files, errors: ${result.errors.length}\n` +
            `  indexSize: ${stats.indexSizeBytes} bytes (${result.tookMs} ms)`
        );
        if (semanticResult) {
          console.log(
            `  semantic: ${semanticResult.embedded} chunks embedded with ${semanticResult.modelId} (${semanticResult.tookMs} ms)`
          );
        }
        if (result.errors.length > 0) {
          for (const err of result.errors) {
            console.error(`  error [${err.path}]: ${err.error}`);
          }
        }
      }

      return result.errors.length > 0 ? 1 : 0;
    } finally {
      kb.close();
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('reindex-cli.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runReindexCli().then((code) => {
    process.exit(code);
  });
}
