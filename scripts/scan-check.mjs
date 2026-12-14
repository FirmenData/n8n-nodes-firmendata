#!/usr/bin/env node
/**
 * Run the submission scanner's CLI against the working tree.
 *
 *   npm test
 *
 * `npm run lint` uses the rules bundled with @n8n/node-cli. The pinned
 * scanner moved from 0.32.0 to 1.5.0 (then 1.6.0, which added the
 * non-required-fields-in-collection check, then 1.6.1) because the old gate
 * passed while the 1.5.0 submission scanner failed. The scanner sets ESLint's
 * `allowInlineConfig: false`, so inline eslint disable comments are ignored.
 * Fix violations in the source or generator.
 *
 * The scanner itself passes a package with ESLint warnings ("warnings never
 * fail a scan"), but n8n's reviewers ask for every warning to be fixed, so
 * this gate fails on any warning in the report as well as on errors.
 *
 * The CLI checks the working tree and any built JavaScript included in
 * the npm package. Provenance and attested source checks require a published
 * artifact and run after publishing.
 *
 * The temporary installation keeps the scanner's ESLint dependencies separate
 * from the node's toolchain.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Pin the scanner so the gate is reproducible; bump deliberately.
const SCANNER = '@n8n/scan-community-package@1.6.1';

const work = mkdtempSync(join(tmpdir(), 'n8n-scan-'));
try {
  writeFileSync(join(work, 'package.json'), JSON.stringify({ private: true }));

  process.stdout.write('scan-check: installing the submission scanner…\n');
  // --ignore-scripts: only the top-level scanner version is pinned, so its
  // transitive dependencies must not get arbitrary code execution at install
  // time — this runs inside the publish job, which can mint npm's OIDC
  // publishing token. The scan only needs ESLint to load, and the ESLint
  // ecosystem needs no lifecycle scripts.
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', SCANNER], {
    cwd: work,
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  const reportPath = join(work, 'scan-report.json');
  execFileSync('npx', ['--no-install', 'scan-community-package', ROOT, '--output', reportPath], {
    cwd: work,
    stdio: 'inherit',
  });
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  if (report.status !== 'passed') {
    throw new Error('The scanner exited successfully without confirming a local scan pass');
  }
  const warnings = report.warnings ?? [];
  if (warnings.length > 0) {
    for (const { file, line, column, message, rule } of warnings) {
      console.error(`scan-check: ${file}:${line}:${column}  ${message}  (${rule})`);
    }
    throw new Error(`${SCANNER} reported ${warnings.length} warning(s); n8n's review asks for 0`);
  }
  process.stdout.write(`scan-check: ${SCANNER} reported 0 errors, 0 warnings\n`);
} catch (err) {
  console.error(`scan-check: ${err.message}`);
  process.exitCode = typeof err?.status === 'number' ? err.status : 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
