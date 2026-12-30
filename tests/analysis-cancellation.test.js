import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

test('Leaving an analysis releases the device for the next request', async t => {
  const dom = new JSDOM('<div id="app"></div><div id="announcement"></div><dialog id="settings-dialog"></dialog><dialog id="bundle-dialog"></dialog>', { url: 'https://casetwin.test/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CASETWIN_CONFIG = Object.fromEntries(['apiKey', 'authDomain', 'projectId', 'appId', 'appCheckSiteKey', 'cloudModel'].map(key => [key, 'test']));
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const reply = (text, inferenceSource) => ({ response: { text: () => text, inferenceSource } });
  const success = reply('{"candidates":[{"condition":"duplicate","confidence":"likely"}]}', 'on_device');
  const device = new EventEmitter();
  globalThis.testGenerate = async options => {
    calls.push(options.mode);
    if (options.mode === 'draft') return reply('complete draft', 'in_cloud');
    if (options.mode === 'rewrite') return reply('short draft', 'on_device');
    const { createOptions, promptOptions } = options.onDeviceParams;
    if (device.emit('started', createOptions.signal, promptOptions.signal)) await once(device, 'release');
    return success;
  };
  const modules = {
    './firebase.js': 'export const firebaseApp = async () => null;',
    'firebase/ai': `
      export const InferenceMode = { ONLY_ON_DEVICE: 'local', ONLY_IN_CLOUD: 'draft', PREFER_ON_DEVICE: 'rewrite' };
      export class GoogleAIBackend {}
      export const getAI = () => null;
      export const getGenerativeModel = (_, options) => ({
        chromeAdapter: { mode: options.mode }, initializeDeviceModel: async () => {},
        generateContent: () => globalThis.testGenerate(options)
      });
    `
  };
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/src/ai.js') && Object.hasOwn(modules, specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => {
    hooks.deregister(); dom.window.close();
    delete globalThis.window; delete globalThis.document;
    delete globalThis.CASETWIN_CONFIG; delete globalThis.testGenerate;
  });
  Object.assign(window, { LanguageModel: { availability: async () => 'available' } });
  const { action, state } = await import('../src/app.js');
  const change = (id, value) => {
    const input = document.getElementById(id);
    Object.assign(input, value);
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };

  await t.test('Cancelling from the condition picker keeps keyboard focus there', async () => {
    await action('sample');
    const started = once(device, 'started');
    const analyze = /** @type {HTMLButtonElement} */ (document.querySelector('[data-action="analyze"]'));
    analyze.click();
    await started;
    try {
      change('condition', { value: 'duplicate' });
      await turn();
      assert.equal(document.activeElement.id, 'condition');
    } finally {
      device.emit('release');
      await turn();
    }
    assert.equal(document.activeElement.id, 'condition');
  });

  for (const stop of ['timeout', 'manual', 'rewrite']) {
    await t.test(stop, async () => {
      await action('sample');
      const started = once(device, 'started');
      let rewrite;
      const analysis = action('analyze');
      const signals = await started;
      try {
        if (stop === 'timeout') t.mock.timers.tick(60_000);
        else if (stop === 'manual') await action('manual');
        else {
          change('condition', { value: 'duplicate' });
          await action('generate'); await action('review');
          change('cloud-approval', { checked: true }); await action('draft');
          change('approval', { checked: true });
          // The stuck device ignores cancellation. Never overlap or dispatch an expired rewrite.
          rewrite = action('rewrite');
          await turn(); t.mock.timers.tick(60_000); await turn();
          assert.equal(state.work, '');
          assert.equal(state.notice, 'rewriteTimeout');
          assert.equal(state.approved, false);
          assert.equal(state.report.text, 'complete draft');
          device.emit('release');
          await rewrite; await turn();
          assert.ok(!calls.includes('rewrite'));
          await action('rewrite');
          assert.equal(state.report.text, 'short draft');
          return;
        }
        await turn();
        assert.equal(state.aiStatus, 'manual');
        assert.equal(state.aiReason, stop === 'timeout' ? 'timeout' : null);
        assert.deepEqual(signals.map(signal => signal?.aborted), [true, true]);
      } finally {
        device.emit('release');
        await analysis;
        await rewrite;
      }
      await action('analyze');
      assert.equal(state.aiStatus, 'ready');
    });
  }
});
