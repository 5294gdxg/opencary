# OpenCary v0.5.1 真实模型联调修复

> 测试预览版。本版本基于智谱 GLM 真实接口联调结果修复，不改变 OpenCary 与凯瑞系统隔离边界。

## 修复问题

使用 `glm-4-flash-250414` 执行“写入笔记”任务时，模型生成的 `notes.write` 参数为空，旧版本仍写入 0 字节文件并把任务标记为完成，形成“假成功”。

本版本修复：

1. `notes.write` 增加 `content` 参数 Schema、`requiredInput` 声明和运行时非空校验。
2. 规划器在执行前校验必填参数；缺少正文、URL、收件人等必填字段时直接判定计划无效。
3. 首次计划参数无效时，把校验错误反馈给模型并自动修正重试一次。
4. 笔记改写入当前任务独立产物目录 `artifacts/<taskId>/`，不再写到产物根目录，任务产物 API 可直接列出和下载。
5. 文件名和目录边界使用 `path.resolve` 与任务目录前缀校验，避免路径穿越。
6. 修复“巡检后写笔记”等复合请求被简单意图路由直接建成单步巡检的问题；包含保存、报告、邮件、搜索、浏览器或先后动作的请求进入 Agent 规划器。
7. 规划器增加请求动作覆盖校验；用户明确要求保存笔记/报告但计划漏步时，将错误反馈给模型并重试。
8. 任务引擎支持前置步骤结果引用，例如 `$(system.inspect.hostname)`、`{{previous.result.nodeVersion}}`、`{{steps.s1.result.status}}`；引用只做本地结果路径解析，不执行 Shell。
9. `system.inspect` 增加 `hostname`、`nodeVersion`、`status` 字段；笔记可附加前一步真实工具结果，避免模型编造运行数据。

## 真实联调结果

在当前云工作机使用临时环境变量注入智谱 Key，未把 Key 写入 OpenCary 配置文件或源码包：

- `GET /api/health`：v0.5.1 正常。
- 模型池识别 `glm-4-flash-250414`，能力等级 L3。
- `POST /api/model/check`：模型返回正常内容。
- 真实任务“记录智谱联调成功笔记”完成：
  - `agent.plan` 生成包含 `content` 的 `notes.write` 参数；
  - `notes.write` 写入 89 字节 Markdown；
  - `/api/tasks/:id/artifacts` 可列出文件；
  - 下载内容与用户要求记录的文本一致。
- 真实复合任务“执行系统巡检，并把主机名、Node 版本和运行状态摘要写入笔记”完成：
  - 路由进入 Agent 规划而不是单步巡检模板；
  - 计划按 `system.inspect -> notes.write` 顺序执行；
  - `$(system.inspect.hostname)`、`$(system.inspect.nodeVersion)`、`$(system.inspect.status)` 被真实结果替换；
  - 笔记同时附加巡检 JSON 原始结果，任务产物 API 可下载。

## 自动化验证

- `npm test`：33 项全部通过。
- 新增覆盖：
  - 缺少笔记正文时计划校验失败；
  - 规划器首次参数错误后自动修正；
  - 空笔记运行时拒绝写入；
  - 笔记写入任务目录并可读取；
  - 复合巡检/保存请求进入 Agent 规划；
  - 漏生成保存步骤时规划器自动修正；
  - 前置工具结果引用解析和缺失字段报错。

## 部署说明

systemd 或 Docker 部署仍参考 v0.5.0 文档。模型 Key 建议通过环境变量、systemd `EnvironmentFile` 或容器密钥注入，不要写入前端、源码包或聊天记录。
