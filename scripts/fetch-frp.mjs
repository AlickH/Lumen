#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'vendor', 'frp');
const VERSION = '0.72.0';
const TARGETS = {
  'linux_amd64': 'x86',
  'linux_arm64': 'arm',
  'darwin_arm64': 'dev',
  'darwin_amd64': 'dev',
};

function sha256(file) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

async function checksums() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`https://github.com/fatedier/frp/releases/download/v${VERSION}/frp_sha256_checksums.txt`, {
      signal: controller.signal,
    });
    if (!response.ok) return {};
    const text = await response.text();
    const map = {};
    for (const line of text.split('\n')) {
      const match = line.trim().match(/^([a-f0-9]{64})\s+(\S+)$/i);
      if (match) map[match[2]] = match[1].toLowerCase();
    }
    return map;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTarget(target, needed) {
  const dir = path.join(VENDOR, target);
  const binary = path.join(dir, 'frpc');
  if (fs.existsSync(binary) && fs.existsSync(path.join(dir, 'VERSION'))) {
    console.log(`✓ ${target} 已存在（${sha256(binary).slice(0, 12)}）`);
    return;
  }
  const fileName = `frp_${VERSION}_${target}.tar.gz`;
  const expected = (await checksums())[fileName];
  const url = `https://github.com/fatedier/frp/releases/download/v${VERSION}/${fileName}`;
  console.log(`↓ ${url}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  const tmp = path.join(os.tmpdir(), fileName);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
    fs.writeFileSync(tmp, Buffer.from(await response.arrayBuffer()));
  } finally {
    clearTimeout(timer);
  }

  if (expected) {
    const actual = sha256(tmp);
    if (actual !== expected) throw new Error(`${fileName} 校验失败：期望 ${expected} 实际 ${actual}`);
    console.log(`  校验通过 ${actual.slice(0, 12)}`);
  } else {
    console.warn(`  ! 未能获取官方校验值，跳过校验（${sha256(tmp).slice(0, 12)}）`);
  }

  fs.mkdirSync(dir, { recursive: true });
  const members = [`frp_${VERSION}_${target}/frpc`];
  if (target.startsWith('darwin_')) members.push(`frp_${VERSION}_${target}/frps`);
  execFileSync('tar', ['-xzf', tmp, '-C', dir, '--strip-components=1', ...members], { stdio: 'inherit' });
  fs.chmodSync(binary, 0o755);
  if (target.startsWith('darwin_')) fs.chmodSync(path.join(dir, 'frps'), 0o755);
  fs.writeFileSync(path.join(dir, 'VERSION'), `${VERSION}\n`);
  fs.rmSync(tmp, { force: true });
  void needed;
  console.log(`✓ ${target} → ${path.relative(ROOT, binary)}`);
}

async function main() {
  const wanted = process.argv.slice(2).filter((item) => TARGETS[item]);
  const targets = wanted.length ? wanted : ['linux_amd64', 'linux_arm64'];
  fs.mkdirSync(VENDOR, { recursive: true });
  for (const target of targets) {
    await fetchTarget(target, TARGETS[target]);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
