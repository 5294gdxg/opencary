#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import { loadConfig, paths, createStore } from './core.js';
import { ModelGateway, LEVELS } from './models.js';
import { TaskEngine } from './tasks.js';
import { CronScheduler } from './cron.js';
import { startServer } from './server.js';
import { createPlannerTool } from './planner.js';
import { createBackup, restoreBackup } from './maintenance.js';
import { RetentionManager } from './retention.js';
import { collectDiagnostics } from './diagnostics.js';

const packageVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function parseArgs(argv) {
  const [command, maybeSub, ...tail] = argv;
  let sub = maybeSub;
  let rest = tail;
  if (typeof maybeSub === 'string' && maybeSub.startsWith('--')) {
    sub = null;
    rest = [maybeSub, ...tail];
  }
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { command, sub, positional, flags };
}

function print(value) {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const p = paths();

  if (!args.command || ['help', '--help', '-h'].includes(args.command)) {
    print(`OpenCary ${packageVersion}

命令:
  init
  doctor
  start
  task create|list|show|approve|reject|resume
  cron add|list|remove|enable|disable|run
  backup [--no-artifacts]
  restore <backupDir> --yes
  cleanup [--dry-run]
  token
  dingtalk verify
`);
    return;
  }

  if (args.command === 'init') {
    print({ ok: true, dataDir: p.root, config: p.config, artifacts: p.artifacts });
    return;
  }

  if (args.command === 'doctor') {
    print(collectDiagnostics(config, p));
    return;
  }

  if (args.command === 'start') {
    await startServer();
    return;
  }

  if (args.command === 'backup') {
    print(createBackup({ includeArtifacts: !args.flags['no-artifacts'] }));
    return;
  }

  if (args.command === 'restore') {
    print(restoreBackup(args.positional[0], {
      yes: Boolean(args.flags.yes),
      includeArtifacts: !args.flags['no-artifacts'],
    }));
    return;
  }

  if (args.command === 'token') {
    print({ token: crypto.randomBytes(32).toString('hex'), usage: '设置 OPENCARY_ADMIN_TOKEN 并将 auth.enabled 设为 true' });
    return;
  }

  if (args.command === 'dingtalk' && args.sub === 'verify') {
    const dt = config.channels?.dingtalk || {};
    const clientId = args.flags['client-id'] || dt.clientId;
    const clientSecret = args.flags['client-secret'] || dt.clientSecret;
    if (!clientId || !clientSecret) throw new Error('缺少 Client ID 或 Client Secret');
    const url = new URL('https://oapi.dingtalk.com/gettoken');
    url.searchParams.set('appkey', clientId);
    url.searchParams.set('appsecret', clientSecret);
    const res = await fetch(url);
    const data = await res.json();
    if (data.errcode !== 0) throw new Error(`钉钉凭证校验失败: ${data.errcode} ${data.errmsg}`);
    print({ ok: true, expiresIn: data.expires_in, message: 'Client ID/Secret 有效；仍需确认机器人已启用 Stream 模式并发布。' });
    return;
  }

  const store = createStore();
  const gateway = new ModelGateway(config.models);
  const engine = new TaskEngine(store, {
    artifactsDir: p.artifacts,
    gateway,
    config,
    extraTools: createPlannerTool(),
  });
  const cron = new CronScheduler(store, engine, config);

  if (args.command === 'task') {
    if (args.sub === 'create') {
      const task = engine.create({
        title: args.flags.title || args.flags.template || 'CLI task',
        template: args.flags.template || 'system_inspection',
        level: args.flags.level || 'L3',
        input: args.flags.input ? JSON.parse(args.flags.input) : {},
        source: 'cli',
      });
      await engine.runTask(task.id);
      print(store.get('tasks', task.id));
      return;
    }
    if (args.sub === 'list') return print(store.list('tasks').slice(-20).reverse());
    if (args.sub === 'show') return print(store.get('tasks', args.positional[0]));
    if (args.sub === 'approve') {
      const task = await engine.approve(args.positional[0], args.positional[1], 'cli');
      return print(task);
    }
    if (args.sub === 'reject') {
      return print(engine.reject(args.positional[0], args.positional[1], 'cli', args.flags.reason || ''));
    }
    if (args.sub === 'resume') {
      const task = engine.resume(args.positional[0]);
      await engine.runTask(task.id);
      return print(store.get('tasks', task.id));
    }
  }

  if (args.command === 'cleanup') {
    const retention = new RetentionManager(store, { pathsInfo: p, config });
    print(await retention.runOnce({ dryRun: Boolean(args.flags['dry-run']) }));
    return;
  }

  if (args.command === 'cron') {
    if (args.sub === 'add') {
      return print(cron.add({
        name: args.flags.name,
        expr: args.flags.expr,
        template: args.flags.template || 'system_inspection',
        input: args.flags.input ? JSON.parse(args.flags.input) : {},
      }));
    }
    if (args.sub === 'list') return print(cron.list());
    if (args.sub === 'remove') return print({ ok: cron.remove(args.positional[0]) });
    if (args.sub === 'enable') return print(cron.update(args.positional[0], { enabled: true }));
    if (args.sub === 'disable') return print(cron.update(args.positional[0], { enabled: false }));
    if (args.sub === 'run') return print(await cron.runJob(args.positional[0], 'cli'));
  }

  print({ error: '未知命令', args, levels: LEVELS });
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
