import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PluginManifestSchema,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot();
const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempDir(prefix = 'czero-obsidian-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('core-obsidian core plugin & Vault API end-to-end', () => {
  it('validates plugins/core-obsidian/plugin.json and blocks non-official builtin workspace registration', async () => {
    const pluginDir = path.join(REPO_ROOT, 'plugins', 'core-obsidian');
    const rawManifest = await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf-8');
    const parsed = PluginManifestSchema.safeParse(JSON.parse(rawManifest));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.id).toBe('core-obsidian');
    expect(parsed.data.category).toBe('core');
    expect(parsed.data.slots.nav).toBe('primary');
    expect(parsed.data.slots.workspace?.kind).toBe('builtin');
    expect(parsed.data.slots.workspace?.builtinKey).toBe('obsidian-notes');

    const defaultCardRaw = await fs.readFile(
      path.join(pluginDir, 'defaults', 'recent-notes.json'),
      'utf-8'
    );
    expect(validateMoldPayload('gallery-shelf', JSON.parse(defaultCardRaw)).success).toBe(true);

    // Non-official plugin cannot register workspace.kind = "builtin"
    const spaceDir = await makeTempDir('czero-obs-sec-space-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();

    const forbiddenRes = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'hobby-fake-builtin',
        name: '假内置插件',
        description: '不应允许注册 builtin 工作区',
        slots: {
          workspace: { kind: 'builtin', builtinKey: 'obsidian-notes' }
        }
      })
    });
    expect(forbiddenRes.status).toBe(400);
  });

  it('supports multi-vault connect, tree, read/write, optimistic conflict detection, rename with link updates, soft delete, search, graph, and assets', async () => {
    const spaceDir = await makeTempDir('czero-obs-space-');
    const vaultDir = await makeTempDir('czero-obs-vault-');

    // Seed sample Obsidian vault
    await fs.mkdir(path.join(vaultDir, '.obsidian'), { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, '.obsidian', 'app.json'),
      JSON.stringify({ attachmentFolderPath: 'attachments' }),
      'utf-8'
    );
    await fs.mkdir(path.join(vaultDir, '01-项目'), { recursive: true });
    await fs.mkdir(path.join(vaultDir, 'attachments'), { recursive: true });

    await fs.writeFile(
      path.join(vaultDir, '01-项目', '架构设计.md'),
      [
        '---',
        'tags: [架构, Obsidian]',
        'status: 进行中',
        '---',
        '# 架构设计',
        '',
        '关联笔记：[[工作流思考]] 与 [[待建概念]]',
        '',
        '- [ ] 编写测试用例',
        '',
        '![[demo.png]]',
        '',
        '#核心能力'
      ].join('\n'),
      'utf-8'
    );

    await fs.writeFile(
      path.join(vaultDir, '工作流思考.md'),
      '# 工作流思考\n\n参考 [[架构设计]] 的核心思路。\n\n#工作流\n',
      'utf-8'
    );

    // 1x1 PNG pixel
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';
    await fs.writeFile(
      path.join(vaultDir, 'attachments', 'demo.png'),
      Buffer.from(pngBase64, 'base64')
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;

    // 1. Connect local Obsidian vault
    const connectRes = await fetch(`${base}/api/obsidian/vaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: vaultDir })
    });
    expect(connectRes.status).toBe(201);
    const { vault } = (await connectRes.json()) as {
      vault: { id: string; name: string; isObsidian: boolean; noteCount: number };
    };
    expect(vault.isObsidian).toBe(true);
    expect(vault.noteCount).toBe(2);

    // 2. Fetch tree + tags + recent notes
    const treeRes = await fetch(`${base}/api/obsidian/tree?vaultId=${vault.id}`);
    expect(treeRes.status).toBe(200);
    const treeData = (await treeRes.json()) as {
      totalNotes: number;
      tags: Array<{ tag: string; count: number }>;
      tree: Array<{ type: string; name: string }>;
    };
    expect(treeData.totalNotes).toBe(2);
    expect(treeData.tags.map((t) => t.tag)).toEqual(
      expect.arrayContaining(['架构', 'Obsidian', '核心能力', '工作流'])
    );

    // 3. Read note with frontmatter, headings, outgoing links & backlinks
    const readRes = await fetch(
      `${base}/api/obsidian/note?vaultId=${vault.id}&path=${encodeURIComponent('01-项目/架构设计.md')}`
    );
    expect(readRes.status).toBe(200);
    const { note } = (await readRes.json()) as {
      note: {
        sha256: string;
        headings: Array<{ text: string }>;
        backlinks: Array<{ sourceTitle: string }>;
        outgoingLinks: Array<{ target: string; exists: boolean }>;
      };
    };
    expect(note.headings[0]?.text).toBe('架构设计');
    expect(note.backlinks.map((b) => b.sourceTitle)).toContain('工作流思考');
    expect(note.outgoingLinks.find((l) => l.target === '工作流思考')?.exists).toBe(true);
    expect(note.outgoingLinks.find((l) => l.target === '待建概念')?.exists).toBe(false);

    // 4. Optimistic conflict detection when external process modifies disk file
    await fs.writeFile(
      path.join(vaultDir, '01-项目', '架构设计.md'),
      '# 架构设计\n\n外部 Obsidian 客户端刚修改了这里。\n',
      'utf-8'
    );
    const conflictRes = await fetch(`${base}/api/obsidian/note`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vaultId: vault.id,
        path: '01-项目/架构设计.md',
        content: '# 架构设计\n\n工作台旧草稿。\n',
        expectedSha256: note.sha256
      })
    });
    expect(conflictRes.status).toBe(409);
    const conflictJson = (await conflictRes.json()) as { code: string; diskContent: string };
    expect(conflictJson.code).toBe('CONFLICT');
    expect(conflictJson.diskContent).toContain('外部 Obsidian 客户端');

    // Force overwrite succeeds and refreshes KB index
    const forceRes = await fetch(`${base}/api/obsidian/note`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vaultId: vault.id,
        path: '01-项目/架构设计.md',
        content: '# 架构设计\n\n工作台确认保存并联动 [[工作流思考]]。\n',
        force: true
      })
    });
    expect(forceRes.status).toBe(200);

    // 5. Rename note & verify automatic WikiLink update across other notes
    const renameRes = await fetch(`${base}/api/obsidian/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vaultId: vault.id,
        oldPath: '工作流思考.md',
        newPath: '个人工作流.md',
        updateLinks: true
      })
    });
    expect(renameRes.status).toBe(200);
    const renameData = (await renameRes.json()) as { updatedLinksCount: number };
    expect(renameData.updatedLinksCount).toBe(1);
    const updatedArch = await fs.readFile(
      path.join(vaultDir, '01-项目', '架构设计.md'),
      'utf-8'
    );
    expect(updatedArch).toContain('[[个人工作流]]');

    // 6. Local asset streaming & image upload
    const assetRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&target=demo.png&fromPath=${encodeURIComponent('01-项目/架构设计.md')}`
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toBe('image/png');

    const uploadRes = await fetch(`${base}/api/obsidian/asset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vaultId: vault.id,
        fileName: 'clip.png',
        base64Data: `data:image/png;base64,${pngBase64}`,
        fromPath: '01-项目/架构设计.md'
      })
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { path: string; wikiEmbed: string };
    expect(uploaded.path).toMatch(/^attachments\/clip-.*\.png$/);
    expect(uploaded.wikiEmbed).toMatch(/^!\[\[clip-.*\.png\]\]$/);

    // 7. Full-text search & Graph view
    const searchRes = await fetch(
      `${base}/api/obsidian/search?vaultId=${vault.id}&q=${encodeURIComponent('工作台确认保存')}`
    );
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as { hits: Array<{ title: string }> };
    expect(searchData.hits.map((h) => h.title)).toContain('架构设计');

    const graphRes = await fetch(`${base}/api/obsidian/graph?vaultId=${vault.id}`);
    expect(graphRes.status).toBe(200);
    const graphData = (await graphRes.json()) as {
      nodes: Array<{ id: string }>;
      edges: Array<{ source: string; target: string }>;
    };
    expect(graphData.nodes.length).toBeGreaterThanOrEqual(2);
    expect(graphData.edges.length).toBeGreaterThanOrEqual(1);

    // 8. Security: block path traversal & .obsidian access
    const traversalRes = await fetch(
      `${base}/api/obsidian/note?vaultId=${vault.id}&path=${encodeURIComponent('../etc/passwd')}`
    );
    expect(traversalRes.status).toBe(403);

    const hiddenRes = await fetch(
      `${base}/api/obsidian/note?vaultId=${vault.id}&path=${encodeURIComponent('.obsidian/app.json')}`
    );
    expect(hiddenRes.status).toBe(403);

    // 9. Soft delete moves file into .trash/
    const delRes = await fetch(
      `${base}/api/obsidian/entry?vaultId=${vault.id}&path=${encodeURIComponent('个人工作流.md')}`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { trashedTo?: string };
    expect(delJson.trashedTo).toBe('.trash/个人工作流.md');
    await expect(fs.access(path.join(vaultDir, '.trash', '个人工作流.md'))).resolves.toBeUndefined();
  });

  it('lists and previews non-markdown files (images, videos, audio, pdf, csv, canvas, code, binary) with HTTP Range streaming & security guards', async () => {
    const spaceDir = await makeTempDir('czero-obs-media-space-');
    const vaultDir = await makeTempDir('czero-obs-media-vault-');

    await fs.mkdir(path.join(vaultDir, '.obsidian'), { recursive: true });
    await fs.mkdir(path.join(vaultDir, '附件'), { recursive: true });

    await fs.writeFile(
      path.join(vaultDir, '索引.md'),
      '# 附件索引\n\n![[photo.jpg]]\n![[demo.mp4]]\n[[spec.pdf]]\n',
      'utf-8'
    );

    const sampleVideoBytes = Buffer.from('0123456789ABCDEF0123456789abcdef');
    await fs.writeFile(path.join(vaultDir, '附件', 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await fs.writeFile(path.join(vaultDir, '附件', 'shot.heic'), Buffer.from('heic-stub'));
    await fs.writeFile(path.join(vaultDir, '附件', 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf-8');
    await fs.writeFile(path.join(vaultDir, '附件', 'demo.mp4'), sampleVideoBytes);
    await fs.writeFile(path.join(vaultDir, '附件', 'screen.mov'), sampleVideoBytes);
    await fs.writeFile(path.join(vaultDir, '附件', 'clip.mkv'), sampleVideoBytes);
    await fs.writeFile(path.join(vaultDir, '附件', 'voice.flac'), Buffer.from('fLaC-stub'));
    await fs.writeFile(path.join(vaultDir, '附件', 'spec.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n'));
    await fs.writeFile(path.join(vaultDir, '附件', 'data.csv'), '名称,金额\n项目A,4900\n项目B,2100\n', 'utf-8');
    await fs.writeFile(
      path.join(vaultDir, '附件', 'board.canvas'),
      JSON.stringify({
        nodes: [
          { id: 'n1', type: 'text', text: '白板节点内容' },
          { id: 'n2', type: 'file', file: '索引.md' }
        ],
        edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2' }]
      }),
      'utf-8'
    );
    await fs.writeFile(path.join(vaultDir, '附件', 'page.html'), '<h1>Hello</h1><script>alert(1)</script>', 'utf-8');
    await fs.writeFile(path.join(vaultDir, '附件', 'helper.ts'), 'export const answer: number = 42;\n', 'utf-8');
    await fs.writeFile(path.join(vaultDir, '附件', 'archive.zip'), Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]));
    await fs.writeFile(path.join(vaultDir, '附件', 'run.sh'), '#!/bin/sh\necho hi\n', 'utf-8');

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;

    const connectRes = await fetch(`${base}/api/obsidian/vaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: vaultDir })
    });
    expect(connectRes.status).toBe(201);
    const { vault } = (await connectRes.json()) as { vault: { id: string } };

    // 1. Tree includes all non-markdown files inside 附件/ while totalNotes remains markdown-only
    const treeRes = await fetch(`${base}/api/obsidian/tree?vaultId=${vault.id}`);
    expect(treeRes.status).toBe(200);
    const treeData = (await treeRes.json()) as {
      totalNotes: number;
      totalFiles: number;
      tree: Array<{
        type: string;
        name: string;
        children?: Array<{ name: string; fileKind?: string; extension?: string }>;
      }>;
    };
    expect(treeData.totalNotes).toBe(1);
    expect(treeData.totalFiles).toBe(15);

    const attachFolder = treeData.tree.find((n) => n.type === 'folder' && n.name === '附件');
    expect(attachFolder).toBeDefined();
    const byName = new Map((attachFolder?.children ?? []).map((c) => [c.name, c]));
    expect(byName.get('photo.jpg')?.fileKind).toBe('image');
    expect(byName.get('shot.heic')?.fileKind).toBe('image');
    expect(byName.get('demo.mp4')?.fileKind).toBe('video');
    expect(byName.get('screen.mov')?.fileKind).toBe('video');
    expect(byName.get('clip.mkv')?.fileKind).toBe('video');
    expect(byName.get('voice.flac')?.fileKind).toBe('audio');
    expect(byName.get('spec.pdf')?.fileKind).toBe('pdf');
    expect(byName.get('data.csv')?.fileKind).toBe('document');
    expect(byName.get('board.canvas')?.fileKind).toBe('document');
    expect(byName.get('helper.ts')?.fileKind).toBe('text');
    expect(byName.get('archive.zip')?.fileKind).toBe('binary');

    // 2. GET /api/obsidian/file metadata, backlinks & rich previews
    const imgFileRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/photo.jpg')}`
    );
    expect(imgFileRes.status).toBe(200);
    const { file: imgFile } = (await imgFileRes.json()) as {
      file: { fileKind: string; mimeType: string; backlinks: Array<{ sourceTitle: string }> };
    };
    expect(imgFile.fileKind).toBe('image');
    expect(imgFile.mimeType).toBe('image/jpeg');
    expect(imgFile.backlinks.map((b) => b.sourceTitle)).toContain('索引');

    const videoFileRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/screen.mov')}`
    );
    expect(videoFileRes.status).toBe(200);
    const { file: videoFile } = (await videoFileRes.json()) as {
      file: { fileKind: string; mimeType: string; canOpenExternally: boolean };
    };
    expect(videoFile.fileKind).toBe('video');
    expect(videoFile.mimeType).toBe('video/quicktime');
    expect(videoFile.canOpenExternally).toBe(true);

    const csvFileRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/data.csv')}`
    );
    expect(csvFileRes.status).toBe(200);
    const { file: csvFile } = (await csvFileRes.json()) as {
      file: { sheets?: Array<{ rows: string[][] }>; textContent?: string };
    };
    expect(csvFile.sheets?.[0]?.rows).toEqual([
      ['名称', '金额'],
      ['项目A', '4900'],
      ['项目B', '2100']
    ]);

    const canvasRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/board.canvas')}`
    );
    expect(canvasRes.status).toBe(200);
    const { file: canvasFile } = (await canvasRes.json()) as {
      file: { canvasNodes?: Array<{ label: string }>; canvasEdgeCount?: number };
    };
    expect(canvasFile.canvasNodes?.map((n) => n.label)).toEqual(['白板节点内容', '索引.md']);
    expect(canvasFile.canvasEdgeCount).toBe(1);

    const tsRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/helper.ts')}`
    );
    expect(tsRes.status).toBe(200);
    const { file: tsFile } = (await tsRes.json()) as {
      file: { fileKind: string; highlightLang?: string; textContent?: string };
    };
    expect(tsFile.fileKind).toBe('text');
    expect(tsFile.highlightLang).toBe('typescript');
    expect(tsFile.textContent).toContain('answer: number = 42');

    const shRes = await fetch(
      `${base}/api/obsidian/file?vaultId=${vault.id}&path=${encodeURIComponent('附件/run.sh')}`
    );
    expect(shRes.status).toBe(200);
    const { file: shFile } = (await shRes.json()) as { file: { canOpenExternally: boolean } };
    expect(shFile.canOpenExternally).toBe(false);

    // 3. HTTP Byte-Range (206 Partial Content) for video streaming & safari 0-1 probe
    const probeRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/demo.mp4')}`,
      { headers: { Range: 'bytes=0-1' } }
    );
    expect(probeRes.status).toBe(206);
    expect(probeRes.headers.get('accept-ranges')).toBe('bytes');
    expect(probeRes.headers.get('content-type')).toBe('video/mp4');
    expect(probeRes.headers.get('content-range')).toBe(`bytes 0-1/${sampleVideoBytes.length}`);
    expect(Buffer.from(await probeRes.arrayBuffer()).toString('utf-8')).toBe('01');

    const midRangeRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/demo.mp4')}`,
      { headers: { Range: 'bytes=10-15' } }
    );
    expect(midRangeRes.status).toBe(206);
    expect(Buffer.from(await midRangeRes.arrayBuffer()).toString('utf-8')).toBe('ABCDEF');

    const suffixRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/demo.mp4')}`,
      { headers: { Range: 'bytes=-4' } }
    );
    expect(suffixRes.status).toBe(206);
    expect(Buffer.from(await suffixRes.arrayBuffer()).toString('utf-8')).toBe('cdef');

    const badRangeRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/demo.mp4')}`,
      { headers: { Range: 'bytes=9999-10000' } }
    );
    expect(badRangeRes.status).toBe(416);

    // 4. Download disposition & Sandbox CSP for SVG / HTML
    const dlRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/spec.pdf')}&download=1`
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('attachment;');

    const htmlAssetRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/page.html')}`
    );
    expect(htmlAssetRes.status).toBe(200);
    expect(htmlAssetRes.headers.get('content-security-policy')).toBe('sandbox');

    const svgAssetRes = await fetch(
      `${base}/api/obsidian/asset?vaultId=${vault.id}&path=${encodeURIComponent('附件/vector.svg')}`
    );
    expect(svgAssetRes.status).toBe(200);
    expect(svgAssetRes.headers.get('content-security-policy')).toBe('sandbox');

    // 5. Security: block executing shell scripts via open-external
    const execBlockRes = await fetch(`${base}/api/obsidian/open-external`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId: vault.id, path: '附件/run.sh', mode: 'open' })
    });
    expect(execBlockRes.status).toBe(403);
  });
});
