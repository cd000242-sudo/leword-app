#!/usr/bin/env node
/**
 * Gives a topic to the rows that the word list left as '주제 선택 안 함', so the publisher does not drop them.
 * Rules live in src/utils/board-topic-assign.ts. A failed batch leaves its rows as they were.
 *
 * Usage: node scripts/assign-board-topics.js --in=board.json --out=board.json [--batch=40]
 */
'use strict';

require('ts-node/register/transpile-only');

const fs = require('fs');
const { rowsNeedingTopic, buildTopicPrompt, readTopicReply, applyTopics } = require('../src/utils/board-topic-assign');
const { createDefaultAgentChain } = require('../src/utils/agent-cli/defaultChain');
const { runWithAnyAgent } = require('../src/utils/agent-cli/runAny');
const { tryExtractJson } = require('../src/utils/agent-cli/parse');
const { requireJsonObject } = require('../src/utils/agent-cli/replyValidators');

const AGENT_CHAIN = createDefaultAgentChain({ claudeModel: 'opus' });
const AI_TIMEOUT_MS = 180000;
const DEFAULT_BATCH = 40;

function arg(name, fallback = '') {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : fallback;
}

async function main() {
  const inPath = arg('in');
  const outPath = arg('out');
  const batchSize = Number(arg('batch')) || DEFAULT_BATCH;
  if (!inPath || !outPath) throw new Error('--in=<board.json> --out=<board.json> 이 필요합니다.');

  const board = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const rows = Array.isArray(board.rows) ? board.rows : [];
  const targets = rowsNeedingTopic(rows);
  console.log(`주제 정하기 — 대상 ${targets.length}개 / 전체 ${rows.length}행`);

  const picked = new Map();
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    try {
      const run = await runWithAnyAgent(buildTopicPrompt(batch), AGENT_CHAIN, {
        timeoutMs: AI_TIMEOUT_MS, validate: requireJsonObject('topics'),
      });
      const found = readTopicReply(batch, tryExtractJson(run.reply));
      found.forEach((topic, keyword) => picked.set(keyword, topic));
      console.log(`  ${batch.length}개 → ${found.size}개 정함 (${run.provider})`);
    } catch (error) {
      console.log(`  !! 묶음 실패(그대로 둠): ${String((error && error.message) || error).slice(0, 160)}`);
    }
  }

  fs.writeFileSync(outPath, JSON.stringify({ ...board, rows: applyTopics(rows, picked) }, null, 2), 'utf8');
  picked.forEach((topic, keyword) => console.log(`    · ${keyword} → ${topic}`));
  console.log(`저장: ${outPath} (정함 ${picked.size} · 못 정함 ${targets.length - picked.size})`);
}

// Exit explicitly: an open agent handle can keep the event loop alive (same reason as enrich-board.js).
main()
  .then(() => process.exit(0))
  .catch((error) => { console.error('주제 정하기 실패:', error); process.exit(1); });
