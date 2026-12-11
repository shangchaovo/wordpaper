#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

// Ordered heavier suites earlier so concurrent execution finishes with minimal tail latency.
const CORE_SUITES = [
  { cmd: process.execPath, args: ['scripts/test_companion_learning.js'] },
  { cmd: process.execPath, args: ['scripts/test_patrick.js'] },
  { cmd: process.execPath, args: ['scripts/test_server.js'] },
  { cmd: PYTHON, args: ['scripts/test_update_api.py'] },
  { cmd: PYTHON, args: ['scripts/test_update_refresh.py'] },
  { cmd: PYTHON, args: ['scripts/test_assets_static.py'] },
  { cmd: process.execPath, args: ['scripts/test_updater_positive.js'] },
  { cmd: process.execPath, args: ['scripts/test_updater_negative.js'] },
  { cmd: process.execPath, args: ['scripts/test_updater_network.js'] },
  { cmd: process.execPath, args: ['scripts/test_update_lifecycle.js'] },
  { cmd: process.execPath, args: ['scripts/test_update_ui.js'] },
  { cmd: process.execPath, args: ['scripts/test_release_discovery.js'] },
  { cmd: process.execPath, args: ['scripts/test_oauth.js'] },
  { cmd: process.execPath, args: ['scripts/test_local_google_auth.js'] },
  { cmd: process.execPath, args: ['scripts/test_account_links.js'] },
  { cmd: process.execPath, args: ['scripts/test_desktop_sync.js'] },
  { cmd: process.execPath, args: ['scripts/test_public_origins.js'] },
  { cmd: process.execPath, args: ['scripts/test_admin.js'] },
  { cmd: process.execPath, args: ['scripts/test_export_progress.js'] },
  { cmd: process.execPath, args: ['scripts/test_pairing.js'] },
  { cmd: process.execPath, args: ['scripts/test_model_accounts.js'] },
  { cmd: process.execPath, args: ['scripts/test_wallpaper_files.js'] },
  { cmd: process.execPath, args: ['scripts/test_background_objects.js'] },
  { cmd: process.execPath, args: ['scripts/test_word_examples.js'] },
  { cmd: process.execPath, args: ['scripts/test_review.js'] },
  { cmd: process.execPath, args: ['scripts/test_learning_activity.js'] },
  { cmd: process.execPath, args: ['scripts/test_review_policy.js'] },
  { cmd: process.execPath, args: ['scripts/test_patrick_idle.js'] },
  { cmd: process.execPath, args: ['scripts/test_patrick_shortcuts.js'] },
  { cmd: process.execPath, args: ['scripts/test_patrick_speech.js'] },
  { cmd: process.execPath, args: ['scripts/test_speech_service.js'] },
  { cmd: process.execPath, args: ['scripts/test_speech_accounts.js'] },
  { cmd: process.execPath, args: ['scripts/test_voice_settings.js'] },
  { cmd: process.execPath, args: ['scripts/test_quiz.js'] },
  { cmd: process.execPath, args: ['scripts/test_perf_and_merge.js'] },
  { cmd: process.execPath, args: ['scripts/test_menubar.js'] },
  { cmd: process.execPath, args: ['scripts/test_workspace_navigation.js'] },
];

// Auto-discovered Wave 3 truth-source suites (included automatically when present).
const OPTIONAL_SUITES = [
  { cmd: process.execPath, args: ['scripts/test_shared_presets.js'] },
  { cmd: process.execPath, args: ['scripts/test_payload_manifest.js'] },
  { cmd: process.execPath, args: ['scripts/test_modal_manager.js'] },
  { cmd: process.execPath, args: ['scripts/test_companion_jxa.js'] },
];

function parseArgs(argv) {
  let serial = false;
  let filter = '';
  let concurrency = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--serial') {
      serial = true;
    } else if (arg.startsWith('--filter=')) {
      filter = arg.slice('--filter='.length).trim();
    } else if (arg === '--filter' && i + 1 < argv.length) {
      filter = String(argv[++i] || '').trim();
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length));
    } else if ((arg === '-j' || arg === '--concurrency') && i + 1 < argv.length) {
      concurrency = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/run_tests.js [--serial] [--filter=<substr>] [--concurrency=<N>]');
      process.exit(0);
    } else {
      console.error('Unknown argument:', arg);
      process.exit(2);
    }
  }
  const cpuCount = (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 4;
  const defaultConc = Math.max(1, Math.min(6, cpuCount));
  const resolvedConc = serial
    ? 1
    : (Number.isInteger(concurrency) && concurrency >= 1 ? concurrency : defaultConc);
  return { serial, filter, concurrency: resolvedConc };
}

function runSuite(suite) {
  return new Promise((resolve) => {
    const started = Date.now();
    const label = suite.args[0];
    const child = spawn(suite.cmd, suite.args, {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      resolve({
        label,
        ok: false,
        code: -1,
        durationMs: Date.now() - started,
        stdout,
        stderr: stderr + String(err.stack || err.message || err),
      });
    });
    child.on('close', (code, signal) => {
      resolve({
        label,
        ok: code === 0 && !signal,
        code: signal ? `signal:${signal}` : code,
        durationMs: Date.now() - started,
        stdout,
        stderr,
      });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const suites = [...CORE_SUITES];
  for (const optSuite of OPTIONAL_SUITES) {
    if (fs.existsSync(path.join(ROOT, optSuite.args[0]))) {
      suites.push(optSuite);
    }
  }
  const selected = opts.filter
    ? suites.filter((s) => s.args[0].toLowerCase().includes(opts.filter.toLowerCase()))
    : suites;

  if (selected.length === 0) {
    console.error(`No test suites matched filter: "${opts.filter}"`);
    process.exit(1);
  }

  const totalStarted = Date.now();
  const workerCount = Math.min(opts.concurrency, selected.length);
  let nextIdx = 0;
  const results = new Array(selected.length);

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= selected.length) return;
      const res = await runSuite(selected[idx]);
      results[idx] = res;
      if (res.ok) {
        console.log(`PASS ${res.label} (${res.durationMs}ms)`);
      } else {
        console.error(`FAIL ${res.label} (${res.durationMs}ms, code=${res.code})`);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const totalSec = ((Date.now() - totalStarted) / 1000).toFixed(2);
  const failed = results.filter((r) => !r.ok);

  if (failed.length > 0) {
    console.error(`\n========== ${failed.length}/${results.length} FAILED (${totalSec}s, concurrency=${workerCount}) ==========`);
    for (const f of failed) {
      console.error(`\n--- FAIL: ${f.label} (code=${f.code}, ${f.durationMs}ms) ---`);
      if (f.stdout.trim()) console.error('[stdout]\n' + f.stdout.trimEnd());
      if (f.stderr.trim()) console.error('[stderr]\n' + f.stderr.trimEnd());
    }
    process.exit(1);
  }

  console.log(`\nPASS ${results.length}/${results.length} suites in ${totalSec}s (concurrency=${workerCount})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
