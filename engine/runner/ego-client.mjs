import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const JSON_MARKER = '__SIDECAR_JSON__';

const HARD_STOP_PATTERNS = [
  /user is controlling/i,
  /not assigned to an agent/i,
  /task space.*inactive/i,
  /滑块|安全验证|安全校验|行为验证|请先登录|登录失效|操作频繁|访问受限|验证码/i,
  /captcha|verify.*human|rate.?limit/i
];

export function resolveEgoBin(override) {
  if (override) return override;
  if (process.env.EGO_BROWSER_BIN) return process.env.EGO_BROWSER_BIN;

  const candidates = [
    join(homedir(), '.local', 'bin', 'ego-browser'),
    '/opt/homebrew/bin/ego-browser',
    '/usr/local/bin/ego-browser',
    '/Applications/ego lite.app/Contents/Resources/bin/ego-browser',
    '/Applications/ego-lite.app/Contents/Resources/bin/ego-browser'
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'ego-browser';
}

export function detectHardStop(text) {
  if (!text) return null;
  for (const pattern of HARD_STOP_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

export function runEgoCommand(args, { bin, stdin = '', timeoutMs = 120000 } = {}) {
  const command = resolveEgoBin(bin);
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        code: null,
        stdout,
        stderr: err.message,
        notFound: err.code === 'ENOENT',
        timedOut
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut,
        code,
        stdout,
        stderr,
        notFound: false,
        timedOut
      });
    });

    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}

export async function checkEgoBrowser({ bin } = {}) {
  const command = resolveEgoBin(bin);
  const res = await runEgoCommand(['version'], { bin: command, timeoutMs: 10000 });
  if (res.notFound) {
    return {
      ok: false,
      bin: command,
      version: null,
      error: '未找到 ego-browser 命令。请先安装 ego lite（https://github.com/citrolabs/ego-lite）或通过 EGO_BROWSER_BIN 指定路径。'
    };
  }
  if (!res.ok) {
    const fallback = await runEgoCommand(['--version'], { bin: command, timeoutMs: 10000 });
    if (fallback.ok) {
      return { ok: true, bin: command, version: fallback.stdout.trim() || 'installed', error: null };
    }
    return {
      ok: false,
      bin: command,
      version: null,
      error: (res.stderr || res.stdout || 'ego-browser 无法启动，请先打开 ego lite 应用。').trim()
    };
  }
  return { ok: true, bin: command, version: res.stdout.trim() || 'installed', error: null };
}

export async function runEgoNodejs(scriptBody, { bin, timeoutMs = 180000 } = {}) {
  const res = await runEgoCommand(['nodejs'], { bin, stdin: scriptBody, timeoutMs });
  const combined = `${res.stdout}\n${res.stderr}`;
  const hardStop = detectHardStop(combined);

  let payload = null;
  const lines = res.stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const idx = lines[i].indexOf(JSON_MARKER);
    if (idx !== -1) {
      const raw = lines[i].slice(idx + JSON_MARKER.length).trim();
      try {
        payload = JSON.parse(raw);
        break;
      } catch {
        // continue scanning earlier lines
      }
    }
  }

  return {
    ok: res.ok && !hardStop && !(payload && payload.halted),
    halted: Boolean(hardStop || (payload && payload.halted)),
    haltReason: (payload && payload.haltReason) || hardStop || (res.timedOut ? 'ego-browser 脚本执行超时' : null),
    notFound: res.notFound,
    code: res.code,
    payload,
    stdout: res.stdout,
    stderr: res.stderr
  };
}
