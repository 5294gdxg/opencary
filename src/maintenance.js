import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths, nowIso } from './core.js';

const packageVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const BACKUP_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/;

function backupTime(name, fallbackMtime) {
  const match = name.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?Z?$/);
  if (match) {
    const [, date, hour, minute, second, ms = '0'] = match;
    const parsed = Date.parse(`${date}T${hour}:${minute}:${second}.${ms.padEnd(3, '0')}Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMtime;
}

export function pruneBackups(backupRoot, { retention = 7, maxAgeDays = 30, now = new Date(), dryRun = false } = {}) {
  const removed = [];
  const errors = [];
  if (!fs.existsSync(backupRoot)) return { removed, errors };

  const cutoff = now.getTime() - Number(maxAgeDays) * 24 * 60 * 60 * 1000;
  const backups = fs.readdirSync(backupRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && BACKUP_STAMP_PATTERN.test(entry.name))
    .map((entry) => {
      const fullPath = path.join(backupRoot, entry.name);
      const stat = fs.statSync(fullPath);
      return { name: entry.name, fullPath, mtime: backupTime(entry.name, stat.mtimeMs) };
    })
    .sort((a, b) => b.mtime - a.mtime);

  const expired = Number(maxAgeDays) > 0
    ? backups.filter((item) => item.mtime < cutoff)
    : [];
  const excess = Number.isInteger(retention) && retention > 0
    ? backups.slice(retention)
    : [];
  const removable = new Map();
  for (const item of [...expired, ...excess]) removable.set(item.fullPath, item);

  for (const item of removable.values()) {
    removed.push(item.fullPath);
    if (!dryRun) {
      try {
        fs.rmSync(item.fullPath, { recursive: true, force: true });
      } catch (error) {
        errors.push({ backup: item.name, error: error.message });
      }
    }
  }
  return { removed, errors };
}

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
    version: packageVersion,
    includeArtifacts,
    files,
    restoreHint: '停止 OpenCary 后，将 config.json 和 db.json 复制回数据目录；artifacts/ 复制到对应目录。',
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  const backupRoot = path.join(p.root, 'backups');
  const before = fs.existsSync(backupRoot)
    ? fs.readdirSync(backupRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).length
    : 1;
  pruneBackups(backupRoot, { retention, maxAgeDays: 30 });
  const retained = fs.existsSync(backupRoot)
    ? fs.readdirSync(backupRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).length
    : 0;

  return { dir, files, retained, previousCount: before };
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
