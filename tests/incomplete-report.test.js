import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('A cloud response cut off at the token limit cannot replace an exportable draft', async t => {
  const dom = new JSDOM('<div id="app"></div><div id="announcement"></div><dialog id="settings-dialog"></dialog><dialog id="bundle-dialog"></dialog>', { url: 'https://casetwin.test/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CASETWIN_CONFIG = Object.fromEntries(['apiKey', 'authDomain', 'projectId', 'appId', 'appCheckSiteKey', 'cloudModel'].map(key => [key, 'test']));
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const reply = (text, finishReason) => ({ response: {
    inferenceSource: 'in_cloud', candidates: [{ finishReason }], text: () => text
  } });
  const answers = [reply('Evidence: the importer stopped because', 'MAX_TOKENS'),
    reply('A complete report with a regression check.', 'STOP'),
    reply('The shortened report starts with', 'MAX_TOKENS')];
  globalThis.testReportResponse = () => answers.shift();
  const modules = {
    './firebase.js': 'export const firebaseApp = async () => null;',
    'firebase/ai': `
      export const InferenceMode = { ONLY_IN_CLOUD: 'only_in_cloud', PREFER_ON_DEVICE: 'prefer_on_device' };
      export class GoogleAIBackend {}
      export const getAI = () => null;
      export const getGenerativeModel = () => ({ generateContent: () => globalThis.testReportResponse() });
    `
  };
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/ai.js') && Object.hasOwn(modules, specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  t.after(() => {
    hooks.deregister(); dom.window.close();
    delete globalThis.window; delete globalThis.document;
    delete globalThis.CASETWIN_CONFIG; delete globalThis.testReportResponse;
  });

  const { action, state } = await import('../src/app.js');
  const change = (id, property, value) => {
    const input = document.getElementById(id);
    input[property] = value;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  change('condition', 'value', 'duplicate');
  await action('generate');
  await action('review');

  await t.test('A truncated first draft leaves export disabled', async () => {
    change('cloud-approval', 'checked', true);
    await action('draft');
    assert.equal(document.getElementById('approval').disabled, true);
    assert.equal(state.report, null);
    assert.match(document.querySelector('.toast').textContent, /output limit/i);
  });

  change('cloud-approval', 'checked', true);
  await action('draft');
  assert.equal(state.report.text, 'A complete report with a regression check.');
  change('approval', 'checked', true);
  assert.equal(document.querySelector('[data-action="export"]').disabled, false);

  await t.test('A truncated rewrite leaves the previous complete draft intact', async () => {
    await action('rewrite');
    assert.equal(state.report.text, 'A complete report with a regression check.');
    assert.match(document.querySelector('.toast').textContent, /output limit/i);
  });
  assert.equal(fetch.mock.callCount(), 0);
});
