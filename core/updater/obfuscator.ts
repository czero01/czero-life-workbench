import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface ObfuscatePluginWebResult {
  stagedPluginDir: string;
  obfuscatedJsFiles: string[];
  minifiedCssFiles: string[];
  strippedFiles: string[];
}

interface EsbuildLike {
  transform: (
    input: string,
    options: Record<string, unknown>
  ) => Promise<{ code: string }>;
  build: (options: Record<string, unknown>) => Promise<{
    outputFiles?: Array<{ text: string; contents: Uint8Array }>;
  }>;
}

async function loadEsbuild(): Promise<EsbuildLike> {
  const mod = (await import('esbuild')) as unknown as EsbuildLike;
  return mod;
}

function xorEncodeBase64(text: string, keyByte: number): string {
  const raw = Buffer.from(text, 'utf-8');
  const out = Buffer.allocUnsafe(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i]! ^ keyByte;
  }
  return out.toString('base64');
}

/**
 * Replaces safe standalone JS string literals with runtime XOR+Base64 table lookups,
 * protecting Chinese UI strings, API paths, and domain logic from trivial `grep`/reading
 * while preserving exact JS semantics and UTF-8 fidelity.
 */
export function obfuscateStringLiteralsInJs(
  source: string,
  options?: { seed?: string }
): { code: string; encodedCount: number } {
  const seedHash = crypto
    .createHash('sha256')
    .update(options?.seed ?? `${Date.now()}-${Math.random()}`)
    .digest();
  const keyByte = (seedHash[0]! % 223) + 17; // 17..239
  const suffix = seedHash.subarray(1, 5).toString('hex');
  const tableVar = `_0x${suffix}t`;
  const decodeVar = `_0x${suffix}d`;
  const cacheVar = `_0x${suffix}c`;

  const table: string[] = [];
  const indexByLiteral = new Map<string, number>();

  const registerString = (value: string): string => {
    let idx = indexByLiteral.get(value);
    if (idx === undefined) {
      idx = table.length;
      table.push(xorEncodeBase64(value, keyByte));
      indexByLiteral.set(value, idx);
    }
    return `${decodeVar}(${idx})`;
  };

  let out = '';
  let i = 0;
  const len = source.length;
  let prevSignificantChar = '';

  const peekNextNonWs = (from: number): string => {
    let j = from;
    while (j < len && /\s/.test(source[j]!)) j += 1;
    return j < len ? source[j]! : '';
  };

  const peekPrevWord = (beforeIdx: number): string => {
    let j = beforeIdx - 1;
    while (j >= 0 && /\s/.test(source[j]!)) j -= 1;
    const end = j + 1;
    while (j >= 0 && /[A-Za-z0-9_$]/.test(source[j]!)) j -= 1;
    return source.slice(j + 1, end);
  };

  while (i < len) {
    const ch = source[i]!;

    // Single-line comment
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2);
      const stop = end === -1 ? len : end + 1;
      out += source.slice(i, stop);
      i = stop;
      continue;
    }

    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      out += source.slice(i, stop);
      i = stop;
      continue;
    }

    // Template literal (preserve as-is so ${...} expressions are never corrupted)
    if (ch === '`') {
      let j = i + 1;
      let braceDepth = 0;
      while (j < len) {
        const cur = source[j]!;
        if (cur === '\\') {
          j += 2;
          continue;
        }
        if (cur === '$' && source[j + 1] === '{') {
          braceDepth += 1;
          j += 2;
          continue;
        }
        if (cur === '}' && braceDepth > 0) {
          braceDepth -= 1;
          j += 1;
          continue;
        }
        if (cur === '`' && braceDepth === 0) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += source.slice(i, j);
      prevSignificantChar = '`';
      i = j;
      continue;
    }

    // Regex literal heuristic
    if (
      ch === '/' &&
      (prevSignificantChar === '' ||
        '(=,[!?:;&|{}\n;+-*%^~<>'.includes(prevSignificantChar))
    ) {
      let j = i + 1;
      let inClass = false;
      while (j < len) {
        const cur = source[j]!;
        if (cur === '\\') {
          j += 2;
          continue;
        }
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        else if (cur === '/' && !inClass) {
          j += 1;
          while (j < len && /[a-z]/i.test(source[j]!)) j += 1;
          break;
        } else if (cur === '\n') {
          break;
        }
        j += 1;
      }
      out += source.slice(i, j);
      prevSignificantChar = '/';
      i = j;
      continue;
    }

    // String literal ('...' or "...")
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let closed = false;
      while (j < len) {
        const cur = source[j]!;
        if (cur === '\\') {
          j += 2;
          continue;
        }
        if (cur === quote) {
          j += 1;
          closed = true;
          break;
        }
        if (cur === '\n') break;
        j += 1;
      }
      const rawLiteral = source.slice(i, j);
      const nextChar = peekNextNonWs(j);
      const prevWord = peekPrevWord(i);

      const isDirective =
        rawLiteral === '"use strict"' || rawLiteral === "'use strict'";
      const isObjectKey =
        nextChar === ':' &&
        (prevSignificantChar === '{' || prevSignificantChar === ',');
      const isImportExportSpecifier =
        prevWord === 'from' || prevWord === 'import' || prevWord === 'export';

      let decoded: string | null = null;
      if (closed && !isDirective && !isObjectKey && !isImportExportSpecifier) {
        try {
          if (quote === '"') {
            decoded = JSON.parse(rawLiteral) as string;
          } else {
            // Convert single-quoted JS string safely via Function-free manual unescape for common escapes
            const inner = rawLiteral.slice(1, -1);
            if (!/\\x|\\u\{|\\[0-7]/.test(inner)) {
              const asDouble = `"${inner
                .replace(/\\'/g, "'")
                .replace(/(?<!\\)"/g, '\\"')}"`;
              decoded = JSON.parse(asDouble) as string;
            }
          }
        } catch {
          decoded = null;
        }
      }

      if (decoded !== null && decoded.length >= 3) {
        out += registerString(decoded);
        prevSignificantChar = ')';
      } else {
        out += rawLiteral;
        prevSignificantChar = quote;
      }
      i = j;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) {
      prevSignificantChar = ch;
    }
    i += 1;
  }

  if (table.length === 0) {
    return { code: source, encodedCount: 0 };
  }

  const runtimePrelude = [
    `const ${tableVar}=${JSON.stringify(table)};`,
    `const ${cacheVar}=Object.create(null);`,
    `function ${decodeVar}(i){`,
    `if(${cacheVar}[i]!==undefined)return ${cacheVar}[i];`,
    `const b=atob(${tableVar}[i]),a=new Uint8Array(b.length);`,
    `for(let k=0;k<b.length;k++)a[k]=b.charCodeAt(k)^${keyByte};`,
    `return ${cacheVar}[i]=new TextDecoder().decode(a);`,
    `}`
  ].join('');

  return {
    code: `${runtimePrelude}\n${out}`,
    encodedCount: table.length
  };
}

export async function obfuscateJsSource(
  source: string,
  options?: { isModule?: boolean; preserveFormat?: boolean; seed?: string }
): Promise<string> {
  const esbuild = await loadEsbuild();
  const isModule = options?.isModule === true;
  const preserveFormat = options?.preserveFormat === true;

  let shebang = '';
  let body = source;
  if (body.startsWith('#!')) {
    const nl = body.indexOf('\n');
    if (nl !== -1) {
      shebang = body.slice(0, nl + 1);
      body = body.slice(nl + 1);
    } else {
      shebang = `${body}\n`;
      body = '';
    }
  }

  const formatOpt = preserveFormat ? {} : { format: isModule ? 'esm' : 'iife' };

  // Step 1: Compile & minify TS/JS first so identifiers are mangled and comments removed
  const firstPass = await esbuild.transform(body, {
    loader: 'ts',
    target: preserveFormat ? 'es2022' : 'es2020',
    minify: true,
    legalComments: 'none',
    ...formatOpt
  });

  // Step 2: Encode string literals into XOR+Base64 lookup table
  const { code: encodedCode } = obfuscateStringLiteralsInJs(firstPass.code, {
    seed: options?.seed
  });

  // Step 3: Final minify + syntax verification pass via esbuild
  const finalPass = await esbuild.transform(encodedCode, {
    loader: 'js',
    target: preserveFormat ? 'es2022' : 'es2020',
    minify: true,
    legalComments: 'none',
    ...formatOpt
  });

  return `${shebang}${finalPass.code}`;
}

async function copyDirFiltered(srcDir: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (
      entry.name === '.git' ||
      entry.name === 'node_modules' ||
      entry.name === '.DS_Store' ||
      entry.name.startsWith('.tmp-')
    ) {
      continue;
    }
    const srcAbs = path.join(srcDir, entry.name);
    const destAbs = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiltered(srcAbs, destAbs);
    } else if (entry.isFile()) {
      await fs.copyFile(srcAbs, destAbs);
    }
  }
}

async function walkFilesRecursive(dir: string, out: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFilesRecursive(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * Copies a member plugin directory into an isolated staging directory,
 * compiles/bundles any `web/*.ts` or `web/*.js` assets with esbuild minification +
 * XOR/Base64 string-table obfuscation, minifies CSS, strips `.map` and source-only dirs,
 * and validates the final bundle syntax before packing.
 */
export async function prepareObfuscatedMemberPluginStage(options: {
  sourcePluginDir: string;
  stagingDir: string;
  pluginId: string;
  version: string;
}): Promise<ObfuscatePluginWebResult> {
  const { sourcePluginDir, stagingDir, pluginId, version } = options;
  await copyDirFiltered(sourcePluginDir, stagingDir);

  const esbuild = await loadEsbuild();
  const obfuscatedJsFiles: string[] = [];
  const minifiedCssFiles: string[] = [];
  const strippedFiles: string[] = [];

  // Remove any source-only `src/` directory or `.map` files from staged bundle
  const srcSubdir = path.join(stagingDir, 'src');
  await fs.rm(srcSubdir, { recursive: true, force: true }).catch(() => undefined);

  const webDir = path.join(stagingDir, 'web');
  const webFiles = await walkFilesRecursive(webDir);

  for (const filePath of webFiles) {
    const rel = path.relative(stagingDir, filePath).replace(/\\/g, '/');
    const lower = filePath.toLowerCase();

    if (lower.endsWith('.map')) {
      await fs.rm(filePath, { force: true });
      strippedFiles.push(rel);
      continue;
    }

    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.ts')) {
      const isModule = lower.endsWith('.mjs');
      const bundled = await esbuild.build({
        entryPoints: [filePath],
        bundle: true,
        write: false,
        minify: true,
        legalComments: 'none',
        sourcemap: false,
        target: 'es2020',
        format: isModule ? 'esm' : 'iife'
      });
      const rawBundled = bundled.outputFiles?.[0]?.text ?? '';
      const obfuscated = await obfuscateJsSource(rawBundled, {
        isModule,
        seed: `${pluginId}@${version}:${rel}`
      });

      const targetPath = lower.endsWith('.ts')
        ? `${filePath.slice(0, -3)}.js`
        : filePath;
      await fs.writeFile(targetPath, obfuscated, 'utf-8');
      if (targetPath !== filePath) {
        await fs.rm(filePath, { force: true });
      }
      obfuscatedJsFiles.push(path.relative(stagingDir, targetPath).replace(/\\/g, '/'));
      continue;
    }

    if (lower.endsWith('.css')) {
      const css = await fs.readFile(filePath, 'utf-8');
      const minified = await esbuild.transform(css, {
        loader: 'css',
        minify: true,
        legalComments: 'none'
      });
      await fs.writeFile(filePath, minified.code, 'utf-8');
      minifiedCssFiles.push(rel);
      continue;
    }

    if (lower.endsWith('.html')) {
      const html = await fs.readFile(filePath, 'utf-8');
      // Strip HTML comments and obfuscate inline <script> blocks without src attribute
      const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
      const scriptRe = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
      let rebuilt = '';
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      let blockIdx = 0;
      while ((match = scriptRe.exec(withoutComments)) !== null) {
        rebuilt += withoutComments.slice(lastIndex, match.index);
        const attrs = match[1] ?? '';
        const body = match[2] ?? '';
        const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
        if (body.trim().length > 0) {
          const obf = await obfuscateJsSource(body, {
            isModule,
            seed: `${pluginId}@${version}:${rel}#script${blockIdx}`
          });
          rebuilt += `<script${attrs}>${obf}</script>`;
          obfuscatedJsFiles.push(`${rel}#inline-script-${blockIdx}`);
          blockIdx += 1;
        } else {
          rebuilt += match[0];
        }
        lastIndex = scriptRe.lastIndex;
      }
      rebuilt += withoutComments.slice(lastIndex);
      await fs.writeFile(filePath, rebuilt, 'utf-8');
    }
  }

  // Obfuscate Node.js local service & launcher scripts under `scripts/`, `server/`, or root `restart.{mjs,js}`
  // while preserving ESM/CJS semantics, `node:*` imports, `import.meta.url`, and optional shebangs.
  const nodeCandidateFiles: string[] = [
    ...(await walkFilesRecursive(path.join(stagingDir, 'scripts'))),
    ...(await walkFilesRecursive(path.join(stagingDir, 'server')))
  ];
  for (const rootScriptName of ['restart.mjs', 'restart.js']) {
    const abs = path.join(stagingDir, rootScriptName);
    try {
      const stat = await fs.stat(abs);
      if (stat.isFile()) nodeCandidateFiles.push(abs);
    } catch {
      // ignore missing optional root launcher
    }
  }

  for (const filePath of nodeCandidateFiles) {
    const rel = path.relative(stagingDir, filePath).replace(/\\/g, '/');
    const lower = filePath.toLowerCase();

    if (lower.endsWith('.map')) {
      await fs.rm(filePath, { force: true });
      strippedFiles.push(rel);
      continue;
    }

    if (lower.endsWith('.mjs') || lower.endsWith('.js') || lower.endsWith('.ts')) {
      const rawSource = await fs.readFile(filePath, 'utf-8');
      const obfuscated = await obfuscateJsSource(rawSource, {
        isModule: lower.endsWith('.mjs'),
        preserveFormat: true,
        seed: `${pluginId}@${version}:${rel}`
      });
      const targetPath = lower.endsWith('.ts')
        ? `${filePath.slice(0, -3)}.js`
        : filePath;
      await fs.writeFile(targetPath, obfuscated, 'utf-8');
      if (targetPath !== filePath) {
        await fs.rm(filePath, { force: true });
      }
      obfuscatedJsFiles.push(path.relative(stagingDir, targetPath).replace(/\\/g, '/'));
    }
  }

  return {
    stagedPluginDir: stagingDir,
    obfuscatedJsFiles,
    minifiedCssFiles,
    strippedFiles
  };
}
