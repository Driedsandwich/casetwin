import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><div id="app"></div><div id="announcement"></div><dialog id="settings-dialog"></dialog><dialog id="bundle-dialog"></dialog>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { action, matched, state } = await import('../src/app.js');

test('An analysis that finishes during review does not discard the review', async t => {
  let answer;
  let begin;
  const started = new Promise(resolve => { begin = resolve; });
  globalThis.testInfer = () => { begin(); return new Promise(resolve => { answer = resolve; }); };
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === './ai.js' && context.parentURL?.endsWith('/src/app.js')) {
      return { url: `data:text/javascript,${encodeURIComponent('export const inferCandidates = (...args) => globalThis.testInfer(...args);')}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  t.after(() => { hooks.deregister(); delete globalThis.testInfer; });

  await action('manual');
  const condition = document.getElementById('condition');
  condition.value = 'duplicate';
  condition.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await action('generate');
  assert.equal(matched(), true);
  const analysis = action('analyze');
  await started;
  await action('review');
  const { report, synthetic } = state;
  answer({ inferenceSource: 'on_device', text: '{"candidates":[{"condition":"missing","confidence":"likely"}]}' });
  await analysis;
  assert.equal(state.view, 'review');
  assert.equal(state.synthetic, synthetic);
  assert.equal(state.report, report);
  assert.equal(state.condition, 'duplicate');
  await action('back');
  assert.equal(document.querySelector('[data-action="analyze"]').disabled, false, 'analysis can be started again');
});
