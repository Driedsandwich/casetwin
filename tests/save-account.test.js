import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('Saving after an account switch requires signing in again from CaseTwin', async t => {
  const dom = new JSDOM('<div id="app"></div><div id="announcement"></div><dialog id="settings-dialog"></dialog><dialog id="bundle-dialog"></dialog>', { url: 'https://casetwin.test/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CASETWIN_CONFIG = Object.fromEntries(['apiKey', 'authDomain', 'projectId', 'appId', 'appCheckSiteKey', 'cloudModel'].map(key => [key, 'test']));
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const writes = [];
  globalThis.testCurrentUser = { uid: 'first-account' };
  globalThis.testSetDoc = (path, bundle) => { writes.push({ path, ownerId: bundle.ownerId }); };
  const appURL = new URL('../src/app.js', import.meta.url).href;
  const firebaseURL = new URL('../src/firebase.js', import.meta.url).href;
  const modules = {
    'firebase/app': 'export const initializeApp = () => "test-app";',
    'firebase/app-check': 'export class ReCaptchaEnterpriseProvider {} export const initializeAppCheck = () => {};',
    'firebase/auth': `
      export const getAuth = () => ({ currentUser: globalThis.testCurrentUser });
      export class GoogleAuthProvider {}
      export const signInWithPopup = auth => ({ user: auth.currentUser });
    `,
    'firebase/firestore/lite': `
      export const getFirestore = app => app;
      export const doc = (_, ...segments) => segments.join('/');
      export const setDoc = (...args) => globalThis.testSetDoc(...args);
      export const serverTimestamp = () => 'SERVER_TIMESTAMP';
    `
  };
  const asModule = source => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === firebaseURL && Object.hasOwn(modules, specifier)) return asModule(modules[specifier]);
      if (context.parentURL === appURL && specifier === './ai.js') return asModule(`
        export const draftReport = async () => ({ text: 'Fictional draft', language: 'en', inferenceSource: 'in_cloud', simulated: false });
      `);
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url === firebaseURL) return { ...loaded, source: `import.meta.env = { DEV: false };\n${loaded.source}` };
      return loaded;
    }
  });
  t.after(() => {
    hooks.deregister(); dom.window.close();
    delete globalThis.window; delete globalThis.document; delete globalThis.CASETWIN_CONFIG;
    delete globalThis.testCurrentUser; delete globalThis.testSetDoc;
  });

  const { action } = await import('../src/app.js');
  const change = (id, property, value) => {
    const input = document.getElementById(id);
    input[property] = value;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  change('condition', 'value', 'duplicate');
  await action('generate');
  await action('review');
  change('cloud-approval', 'checked', true);
  await action('draft');
  change('approval', 'checked', true);
  await action('sign-in');
  assert.equal(document.querySelector('[data-action="save"]').disabled, false);

  globalThis.testCurrentUser = { uid: 'second-account' };
  await action('save');
  assert.deepEqual(writes, []);
  assert.match(document.querySelector('.toast').textContent, /account changed/i);
  assert.equal(document.querySelector('[data-action="save"]').disabled, true);

  await action('sign-in');
  await action('save');
  assert.deepEqual(writes, [{ path: 'users/second-account/bundles/latest', ownerId: 'second-account' }]);
  const { signIn } = await import('../src/firebase.js');
  assert.equal((await signIn()).signedIn, true);

  await t.test('Returning to the same account in another tab lets the agent retry the save', async () => {
    globalThis.testCurrentUser = null;
    await action('save');
    assert.equal(writes.length, 1);
    const signedOutNotice = document.querySelector('.toast').textContent;

    globalThis.testCurrentUser = { uid: 'second-account' };
    await action('save');
    assert.equal(writes.length, 2);
    assert.deepEqual(writes.at(-1), {
      path: 'users/second-account/bundles/latest', ownerId: 'second-account'
    });
    assert.match(signedOutNotice, /Google sign-in is required/i);
  });
  assert.equal(fetch.mock.callCount(), 0);
});
