import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSpace } from './init.js';
import { migrateSpace } from './migrate.js';

interface ParsedCliArgs {
  command: string | undefined;
  spaceDir: string;
  dryRun: boolean;
  force: boolean;
}

export function parseMigratorCliArgs(argv: string[]): ParsedCliArgs {
  let command: string | undefined;
  let explicitSpaceDir: string | undefined;
  let dryRun = false;
  let force = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      explicitSpaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      explicitSpaceDir = arg.slice('--space-dir='.length);
    } else if (!arg.startsWith('-') && !command) {
      command = arg;
    }
  }

  const spaceDir = explicitSpaceDir
    ? path.resolve(explicitSpaceDir)
    : process.env.CZERO_SPACE_DIR
      ? path.resolve(process.env.CZERO_SPACE_DIR)
      : path.resolve(process.cwd(), 'my-space');

  return { command, spaceDir, dryRun, force };
}

export async function runMigratorCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  try {
    const args = parseMigratorCliArgs(argv);

    if (args.command === 'migrate') {
      const result = await migrateSpace(args.spaceDir, { dryRun: args.dryRun });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }

    if (args.command === 'init') {
      const result = await initSpace(args.spaceDir, { force: args.force });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }

    console.error(
      'Usage: tsx core/migrator/cli.ts <migrate|init> [--space-dir <path>] [--dry-run] [--force]'
    );
    return 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('cli.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMigratorCli().then((code) => {
    process.exit(code);
  });
}
