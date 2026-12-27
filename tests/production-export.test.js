import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import { callTool } from '../mcp/tools.js';

test('A bundle downloaded from the production build works on the receiving device', async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'casetwin-build-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await build({ logLevel: 'silent', build: { outDir, manifest: true, copyPublicDir: false } });
  const manifest = JSON.parse(await readFile(join(outDir, '.vite', 'manifest.json'), 'utf8'));
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'https://casetwin.test/' });
  t.after(() => { dom.window.close(); delete globalThis.window; delete globalThis.document; });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const downloaded = [];
  t.mock.method(URL, 'createObjectURL', blob => { downloaded.push(blob); return 'blob:casetwin-test'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(dom.window.HTMLAnchorElement.prototype, 'click', function () {
    assert.equal(this.download, 'casetwin-share-bundle.json');
  });
  const appEntry = Object.values(manifest).find(chunk => chunk.isDynamicEntry && chunk.name === 'app');
  await import(pathToFileURL(join(outDir, appEntry.file)));
  const change = (id, property, value) => {
    const input = document.getElementById(id);
    input[property] = value;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  const click = action => document.querySelector(`[data-action="${action}"]`).click();
  change('condition', 'value', 'duplicate');
  click('generate');
  click('review');
  change('approval', 'checked', true);
  click('export');
  assert.equal(downloaded.length, 1);

  const json = await downloaded[0].text();
  const bundle = JSON.parse(json);
  await t.test('The exported importer reproduces the advertised fingerprint', () => {
    const context = vm.createContext({ module: { exports: {} }, TextDecoder });
    vm.runInContext(bundle.importerCode, context);
    const { readBytes, validate } = context.module.exports;
    const result = validate(readBytes(new TextEncoder().encode(bundle.synthetic.content)));
    assert.deepEqual({ ...result.fingerprint, version: result.version }, bundle.fingerprint);
  });
  await t.test('The Node MCP adapter accepts the downloaded JSON unchanged', async () => {
    const bundlePath = join(outDir, 'casetwin-share-bundle.json');
    await writeFile(bundlePath, json);
    const options = { demo: false, bundlePath };
    const { content, encoding } = await callTool('get_repro', options);
    assert.deepEqual({ content, encoding }, bundle.synthetic);
    assert.deepEqual(await callTool('get_validation_report', options), {
      fingerprint: bundle.fingerprint, validation: bundle.validation
    });
  });
  assert.equal(fetch.mock.callCount(), 0);
});
