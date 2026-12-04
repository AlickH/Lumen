#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = path.join(ROOT, 'build');
const DIST_DIR = path.join(ROOT, 'dist');
const VENDOR_DIR = path.join(ROOT, 'vendor', 'frp');
const FRP_VERSION = '0.72.0';

function sha256(file) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function parseArgs(argv) {
  const options = { archs: ['x86', 'arm'], frontend: true, sign: false, fnpack: process.env.FNPACK_BIN || '' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--skip-frontend') options.frontend = false;
    else if (arg === '--sign') options.sign = true;
    else if (arg.startsWith('--arch=')) options.archs = arg.slice(7).split(',').map((value) => value.trim()).filter(Boolean);
    else if (arg === '--arch') options.archs = String(argv[++index] || '').split(',').map((value) => value.trim()).filter(Boolean);
    else if (arg.startsWith('--fnpack=')) options.fnpack = arg.slice(9);
    else if (arg === '--help') {
      console.log('Usage: node scripts/build.mjs [--arch=x86,arm] [--skip-frontend] [--sign] [--fnpack=/path/to/fnpack]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  for (const arch of options.archs) {
    if (!['x86', 'arm'].includes(arch)) throw new Error(`Unknown architecture: ${arch}`);
  }
  return options;
}

function findFnpack(explicit) {
  const candidates = [explicit, process.env.FNPACK_BIN, 'fnpack', path.join(ROOT, 'tools', 'fnpack')].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes(path.sep)) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      try {
        const resolved = execFileSync('which', [candidate], { encoding: 'utf8' }).trim();
        if (resolved) return resolved;
      } catch {
        // Keep looking.
      }
    }
  }
  throw new Error('找不到 fnpack，请先安装并加入 PATH，或传 --fnpack=/path/to/fnpack');
}

function run(command, args, options = {}) {
  console.log(`\n$ ${[command, ...args].join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit', cwd: ROOT, ...options });
}

function copyDir(source, target) {
  fs.cpSync(source, target, {
    recursive: true,
    dereference: false,
    filter(sourcePath) {
      const name = path.basename(sourcePath);
      return name !== '.DS_Store' && name !== '.git' && name !== 'node_modules';
    },
  });
}

function ensureBackendDeps() {
  if (!fs.existsSync(path.join(ROOT, 'backend', 'node_modules', 'express'))) {
    run('npm', ['--prefix', 'backend', 'install', '--omit=dev', '--no-audit', '--no-fund']);
  }
}

function stage(arch) {
  const stageDir = path.join(BUILD_DIR, `lumen-${arch}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  copyDir(path.join(ROOT, 'packaging'), stageDir);

  const manifestPath = path.join(stageDir, 'manifest');
  const manifest = fs.readFileSync(manifestPath, 'utf8').replaceAll('@PLATFORM@', arch);
  fs.writeFileSync(manifestPath, manifest);

  const serverDir = path.join(stageDir, 'app', 'server');
  fs.mkdirSync(serverDir, { recursive: true });
  fs.cpSync(path.join(ROOT, 'backend', 'src'), path.join(serverDir, 'src'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'backend', 'package.json'), path.join(serverDir, 'package.json'));
  fs.cpSync(path.join(ROOT, 'backend', 'node_modules'), path.join(serverDir, 'node_modules'), {
    recursive: true,
    dereference: false,
  });
  fs.rmSync(path.join(serverDir, 'node_modules', '.bin'), { recursive: true, force: true });

  const webSource = path.join(ROOT, 'frontend', 'dist');
  if (!fs.existsSync(path.join(webSource, 'index.html'))) {
    throw new Error('前端尚未构建，请先运行 npm run build:frontend 或去掉 --skip-frontend');
  }
  fs.cpSync(webSource, path.join(stageDir, 'app', 'web'), { recursive: true });

  const frpDir = path.join(stageDir, 'app', 'frp');
  fs.mkdirSync(frpDir, { recursive: true });
  const source = path.join(VENDOR_DIR, arch === 'x86' ? 'linux_amd64' : 'linux_arm64', 'frpc');
  if (!fs.existsSync(source)) {
    throw new Error(`缺少 frpc 二进制：${source}\n请先运行 npm run fetch:frp`);
  }
  fs.copyFileSync(source, path.join(frpDir, 'frpc'));
  fs.chmodSync(path.join(frpDir, 'frpc'), 0o755);
  fs.writeFileSync(path.join(frpDir, 'VERSION'), `${FRP_VERSION}\n`);

  for (const entry of fs.readdirSync(path.join(stageDir, 'cmd'))) {
    fs.chmodSync(path.join(stageDir, 'cmd', entry), 0o755);
  }
  return stageDir;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  ensureBackendDeps();
  if (options.frontend) run('npm', ['--prefix', 'frontend', 'run', 'build']);
  const fnpack = findFnpack(options.fnpack);
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const outputs = [];

  for (const arch of options.archs) {
    const stageDir = stage(arch);
    run(fnpack, ['build', ...(options.sign ? [] : ['--nosign'])], { cwd: stageDir });
    const generated = fs.readdirSync(stageDir).filter((name) => name.endsWith('.fpk'));
    if (generated.length !== 1) throw new Error(`${stageDir} 中没有生成唯一的 .fpk 文件`);
    const source = path.join(stageDir, generated[0]);
    const version = fs.readFileSync(path.join(stageDir, 'manifest'), 'utf8').match(/^version=(.+)$/m)?.[1] || '0.0.0';
    const target = path.join(DIST_DIR, `lumen_${version}_${arch}.fpk`);
    fs.rmSync(target, { force: true });
    fs.renameSync(source, target);
    const size = fs.statSync(target).size;
    outputs.push({ arch, file: path.relative(ROOT, target), size });
    console.log(`\n✓ ${path.relative(ROOT, target)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  }

  const sums = outputs.map((output) => `${sha256(path.join(ROOT, output.file))}  ${path.basename(output.file)}`).join('\n');
  fs.writeFileSync(path.join(DIST_DIR, 'SHA256SUMS'), `${sums}\n`);
  console.log(`\n${sums}\n`);
}

main();
