import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-pdf-'));
process.env.OPENCARY_DATA_DIR = dir;

const { loadConfig, paths } = await import('../src/core.js');
const { collectDiagnostics } = await import('../src/diagnostics.js');
const { createDocumentTools } = await import('../src/capabilities/documents.js');

const diagnostics = collectDiagnostics(loadConfig(), paths());
const browserCheck = diagnostics.checks.find((check) => check.id === 'browser');

test('chromium renders Chinese markdown to PDF when browser exists', { skip: !browserCheck?.ok }, async () => {
  const outputDir = fs.mkdtempSync(path.join(dir, 'artifacts-'));
  const tools = createDocumentTools();
  const result = await tools['document.pdf'].run({
    path: '中文报告.pdf',
    title: 'OpenCary PDF 测试',
    markdown: '# 中文标题\n\n- 第一项\n- 第二项\n\n**重点内容**',
  }, {
    taskArtifactsDir: outputDir,
    task: { id: 'pdf-test' },
  });

  const buffer = fs.readFileSync(result.file);
  assert.match(result.file, /中文报告\.pdf$/);
  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  assert.ok(result.bytes > 1000);
});
