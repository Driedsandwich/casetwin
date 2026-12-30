import { demoBundle, validateShareBundle } from '../src/sharing.js';
import C from '../src/core.js';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

// 77a3353467 with Vite's runner inserted seven semicolons in r17. Pin both
// sources so a future importer change cannot silently accept that old export.
const r17 = '4b2814fd56e52af33dc93bb278256f6026f06497632eb309f46758721a9a6b95';
const runnerR17 = '9a98c9a060bd46fd3ec4b628699eaec5cd4f99fc943646262d1495af8ecbc582';
const sha256 = code => createHash('sha256').update(code).digest('hex');

export async function loadApprovedBundle({ demo = true, bundlePath } = {}) {
  if (demo) return demoBundle();
  if (!bundlePath || (await stat(bundlePath)).size > 100000) throw new Error('APPROVED_BUNDLE_REQUIRED');
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8'));
  const local = C.importerCode();
  if (typeof bundle?.importerCode === 'string' && bundle.importerCode !== local) {
    const received = bundle.importerCode.replaceAll('\r\n', '\n');
    const expected = local.replaceAll('\r\n', '\n');
    if (received === expected || (sha256(expected) === r17 && sha256(received) === runnerR17)) {
      bundle.importerCode = local;
    }
  }
  return validateShareBundle(bundle);
}
export async function callTool(name, options = {}) {
  // No user-supplied path or CSV is accepted in MCP tool arguments.
  const bundle = await loadApprovedBundle(options);
  if (name === 'prepare_repro') return { status: 'prepared', bundlePath: options.demo !== false ? 'demo://approved-repro' : resolve(options.bundlePath), approved: true };
  if (name === 'get_repro') return { filename: 'repro-synthetic.csv', ...bundle.synthetic, approved: true };
  if (name === 'get_validation_report') return { fingerprint: bundle.fingerprint, validation: bundle.validation };
  throw new Error('UNKNOWN_TOOL');
}
