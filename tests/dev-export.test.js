import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { demoBundle } from '../src/sharing.js';
import { callTool } from '../mcp/tools.js';

/** @satisfies {import('vite').InlineConfig} */
const devOptions = {
  logLevel: 'silent',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }
};

/**
 * @param {import('vite').ViteDevServer} server
 * @param {string} path
 */
async function importServedModule(server, path) {
  const transformed = await server.transformRequest(path);
  assert.ok(transformed, path);
  const context = encodeURIComponent(server.config.root + path);
  return import(`data:text/javascript,${encodeURIComponent(transformed.code)}#${context}`);
}

test('An export from the Vite dev server with the runner config loader works in MCP', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'casetwin-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const server = await createServer({ ...devOptions, configLoader: 'runner' });
  t.after(() => server.close());
  t.after(() => { Reflect.deleteProperty(globalThis, '__CASETWIN_IMPORTER_CODE__'); });

  await importServedModule(server, '/@vite/env');
  const { default: browserCore } = await importServedModule(server, '/src/core.js');
  const bundle = { ...demoBundle(), importerCode: browserCore.importerCode() };
  // MCP also accepts legacy exports. New downloads must use the current importer.
  assert.equal(bundle.importerCode, demoBundle().importerCode);
  const bundlePath = join(directory, 'casetwin-share-bundle.json');
  await writeFile(bundlePath, JSON.stringify(bundle));

  assert.deepEqual(await callTool('get_validation_report', { demo: false, bundlePath }), {
    fingerprint: bundle.fingerprint, validation: bundle.validation
  });
});

test('The dev server exports the current importer after an edit', async t => {
  // macOS exposes its temporary directory through a symlink, which Vite resolves.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'casetwin-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = await readFile(new URL('../src/core.js', import.meta.url), 'utf8');
  const corePath = join(root, 'src', 'core.js');
  await mkdir(join(root, 'src'));
  await writeFile(corePath, source);
  const configFile = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const server = await createServer({ ...devOptions, configFile, root });
  t.after(() => server.close());
  t.after(() => { Reflect.deleteProperty(globalThis, '__CASETWIN_IMPORTER_CODE__'); });

  await importServedModule(server, '/@vite/env');
  const { default: initialCore } = await importServedModule(server, '/src/core.js');
  const marker = '// Local importer edit.';
  assert.ok(!initialCore.importerCode().includes(marker));
  await writeFile(corePath, source.replace('function parseCSV(text) {', `function parseCSV(text) {\n    ${marker}`));
  server.environments.client.moduleGraph.invalidateAll();

  const { default: editedCore } = await importServedModule(server, '/src/core.js');
  assert.ok(editedCore.importerCode().includes(marker));
});
