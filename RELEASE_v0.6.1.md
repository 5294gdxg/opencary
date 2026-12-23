# OpenCary v0.6.1 发布说明

## 数据保留与自动清理

- 服务启动后执行一次保留清理，之后每 24 小时执行一次；可通过 `retention.enabled=false` 关闭。
- 默认清理渠道消息、Cron 运行记录、审计日志、邮件发件箱、已结束审批、终态任务及任务事件。
- 终态任务产物随任务记录删除；无任务关联且超过保留期的 `task_*` 孤儿产物目录会单独清理。
- 本地日志、残留 Chromium Profile 和旧备份按保留期清理；备份同时保留最新份数。
- `queued`、`running`、`waiting_approval`、`waiting_model`、`paused` 状态任务不会自动删除。
- 渠道消息去重和任务通知去重由无界 `Set` 改为带 TTL 和最大容量的 `Map`，避免长期运行后内存持续增长。

## 运维入口

```bash
opencary cleanup --dry-run
opencary cleanup
```

新增接口：

- `GET /api/maintenance/retention`
- `POST /api/maintenance/cleanup`，支持 `{"dryRun":true}`

## 修复

- `/api/health` 版本号改为读取 `package.json`，不再固定显示旧版本。
- 备份保留时间优先按备份目录名中的时间戳计算，避免复制目录后 mtime 改变影响清理。
- CLI 支持 `cleanup --dry-run` 这类无子命令、选项在前的参数形式。

## 验证

- `npm test`：46 项测试全部通过。
- `npm audit --omit=dev`：0 个漏洞。
- 已验证 CLI dry-run 和保留清理 HTTP API。
- 微信、钉钉、企业微信真实凭证与公网回调仍需外部环境联调。
