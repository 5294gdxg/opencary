import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths, nowIso } from './core.js';

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

export function createBackup({ includeArtifacts = true, retention = 7 } = {}) {
  const p = paths();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(p.root, 'backups', stamp);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const files = [];
  for (const source of [p.config, p.db]) {
    if (fs.existsSync(source)) {
      const target = path.join(dir, path.basename(source));
      fs.copyFileSync(source, target);
      fs.chmodSync(target, 0o600);
      files.push({ file: path.basename(source), bytes: fs.statSync(target).size, sha256: sha256(target) });
    }
  }

  if (includeArtifacts && fs.existsSync(p.artifacts)) {
    const target = path.join(dir, 'artifacts');
    fs.cpSync(p.artifacts, target, { recursive: true });
  }

  const manifest = {
    createdAt: nowIso(),
    version: '0.5.1',
    includeArtifacts,
    files,
    restoreHint: '停止 OpenCary 后，将 config.json 和 db.json 复制回数据目录；artifacts/ 复制到对应目录。',
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  const backupRoot = path.join(p.root, 'backups');
  const backups = fs.readdirSync(backupRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, mtime: fs.statSync(path.join(backupRoot, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of backups.slice(retention)) {
    fs.rmSync(path.join(backupRoot, old.name), { recursive: true, force: true });
  }

  return { dir, files, retained: Math.min(backups.length, retention) };
}

export function restoreBackup(backupDir, { yes = false, includeArtifacts = true } = {}) {
  if (!yes) throw new Error('恢复会覆盖当前配置和数据库；请先停止 OpenCary，并显式传入 --yes。');
  const p = paths();
  const source = path.resolve(backupDir);
  const manifestFile = path.join(source, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error('备份目录缺少 manifest.json');

  const safety = createBackup({ includeArtifacts: false, retention: 5 });
  const restored = [];

  for (const name of ['config.json', 'db.json']) {
    const from = path.join(source, name);
    if (fs.existsSync(from)) {
      const target = path.join(p.root, name);
      fs.copyFileSync(from, target);
      fs.chmodSync(target, 0o600);
      restored.push(name);
    }
  }

  if (includeArtifacts) {
    const artifacts = path.join(source, 'artifacts');
    if (fs.existsSync(artifacts)) {
      fs.mkdirSync(p.artifacts, { recursive: true });
      fs.cpSync(artifacts, p.artifacts, { recursive: true });
      restored.push('artifacts/');
    }
  }

  return { restored, safetyBackup: safety.dir, restoredAt: nowIso() };
}
