import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverAgentModels, getRecommendedModelsForAgent } from '../core/agent-bridge/index.js';

describe.skipIf(process.platform === 'win32')('local model catalog', () => {
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-models-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const options = () => ({
    homeDir: root, env: { PATH: root, HOME: root }, includeSystemDirs: false
  });
  const mock = (name: string, code: string) =>
    fs.writeFile(path.join(root, name), `#!${process.execPath}\n${code}`, { mode: 0o755 });

  it('negotiates Codex model/list, paginates and only exposes distinct visible choices', async () => {
    await mock('codex', `
      if (process.argv[2] !== 'app-server') process.exit(1);
      const lines = require('node:readline').createInterface({input: process.stdin});
      lines.on('line', (line) => {
        const {id, method, params} = JSON.parse(line);
        if (method === 'initialize') return console.log(JSON.stringify({id, result:{}}));
        if (method === 'initialized') return;
        if (method !== 'model/list' || params.includeHidden !== false) process.exit(1);
        const result = params.cursor === 'next' ? {data:[{id:'new-b'}, {id:'hidden', hidden:true}]} : {
          data:[{id:'internal',model:'new-a',displayName:'New A',isDefault:true,other:'private'},
            {model:'new-a'}, {id:'--broken'}], nextCursor:'next'
        };
        console.log(JSON.stringify({id, result}));
      });
    `);
    const res = await discoverAgentModels('codex', options());
    expect(res).toEqual({ status: 'ready', models: [
      {id:'new-a', label:'New A', recommended:true}, {id:'new-b', label:'new-b'}
    ] });
    expect(getRecommendedModelsForAgent('codex', options())).toEqual(res.models);
    expect(getRecommendedModelsForAgent('opencode', options())).toEqual([]);
  });

  it('deduplicates concurrent probes, supports refresh and discards failed output', async () => {
    const count = path.join(root, 'count');
    await mock('opencode', `
      if (process.argv[2] !== 'models') process.exit(1);
      require('node:fs').appendFileSync(${JSON.stringify(count)}, 'x');
      console.log('Loading models...\\nprovider/name-v1\\nprovider/name-v1\\ninvalid');
    `);
    const query = () => discoverAgentModels('opencode', options());
    const [a,b] = await Promise.all([query(), query()]);
    expect(a.models).toEqual([{ id:'provider/name-v1', label:'provider/name-v1' }]);
    expect(b).toEqual(a);
    expect(await fs.readFile(count, 'utf8')).toBe('x');
    await mock('opencode', "console.log('provider/name-v2')");
    expect(await query()).toEqual(a);
    const refresh = () => discoverAgentModels('opencode', { ...options(), refresh: true });
    expect((await refresh()).models[0].id).toBe('provider/name-v2');
    await mock('opencode', "console.log('ignore/me'); console.error('login error'); process.exitCode=1");
    expect(await refresh()).toEqual({status:'unavailable', models:[]});
    expect(getRecommendedModelsForAgent('opencode', options())).toEqual([]);
  });

  it('accepts provider-specific CLI formats and never lists a guessed model for desktop-only tools', async () => {
    await mock('agy', "console.log('a-high\\tA (High)\\nWarnings ignored')");
    await mock('cursor-agent', "console.log('Available models:\\na-fast - Model A')");
    await mock('gemini', "console.log('gemini-custom  200000')");
    await mock('claude', `
      process.stdin.once('data', (data) => {
        const request = JSON.parse(data.toString());
        if (request.request.subtype !== 'initialize') process.exit(1);
        console.log(JSON.stringify({type:'control_response', response:{
          request_id: request.request_id, response:{models:[{value:'dynamic', displayName:'Dynamic'}]}
        }}));
      });
    `);
    expect((await discoverAgentModels('antigravity', options())).models).toEqual([{id:'a-high',label:'A (High)'}]);
    expect((await discoverAgentModels('cursor', options())).models[0].id).toBe('a-fast');
    expect((await discoverAgentModels('gemini', options())).models[0].id).toBe('gemini-custom');
    expect((await discoverAgentModels('claude', options())).models[0].id).toBe('dynamic');
    expect(await discoverAgentModels('workbuddy', options())).toEqual({status:'unsupported',models:[]});
    expect(await discoverAgentModels('codex', options())).toEqual({status:'unavailable',models:[]});
  });
});
