#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { generateExpression } from '../core/engine.mjs';
import { ingestStyleText } from '../core/ingest.mjs';
import { initMemoryStore, loadAllMemory } from '../core/memory.mjs';
import { checkEgoBrowser } from './ego-client.mjs';
import {
  CONTRACTS_PATH,
  LEADS_PATH,
  PERSONAS_PATH,
  SCENARIOS_PATH,
  loadLeadsStore,
  loadPersonas,
  loadScenarios,
  saveLeadsStore
} from './store.mjs';
import { runLeadFinder } from './xhs-lead-finder.mjs';
import { runOutreach } from './xhs-outreach.mjs';

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === 'doctor') {
    const ego = await checkEgoBrowser({ bin: flags.bin });
    const scenarios = loadScenarios();
    const personas = loadPersonas();
    const store = loadLeadsStore();
    const memory = loadAllMemory();
    printJson({
      ok: ego.ok,
      node: process.version,
      egoBrowser: ego,
      config: {
        scenariosPath: SCENARIOS_PATH,
        personasPath: PERSONAS_PATH,
        contractsPath: CONTRACTS_PATH,
        leadsPath: LEADS_PATH,
        activeTargetProfileId: scenarios.activeTargetProfileId,
        profiles: (scenarios.targetProfiles || []).map((p) => p.id),
        personas: personas.filter((p) => p.enabled !== false).map((p) => p.name)
      },
      memoryStore: {
        dataDir: memory.paths.dataDir,
        styleSamples: memory.styleCorpus.samples.length,
        lorebookEntries: memory.lorebook.entries.length,
        contacts: memory.contacts.contacts.length
      },
      leadsStore: {
        visitedCount: store.visitedUrls.length,
        totalLeads: store.leads.length,
        pendingReview: store.leads.filter((l) => l.status === 'pending_review').length,
        approved: store.leads.filter((l) => l.status === 'approved').length,
        contacted: store.leads.filter((l) => l.status === 'contacted').length
      }
    });
    process.exit(ego.ok ? 0 : 1);
  }

  if (command === 'init-memory') {
    const result = initMemoryStore({ overwrite: Boolean(flags.overwrite) });
    printJson({ ok: true, ...result });
    return;
  }

  if (command === 'ingest-style') {
    const rawText = flags.file
      ? readFileSync(flags.file, 'utf8')
      : (typeof flags.text === 'string' ? flags.text : '');
    if (!rawText.trim()) throw new Error('请通过 --file <路径> 或 --text <文本> 提供待清洗语料。');
    const tags = typeof flags.tags === 'string'
      ? flags.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
    const result = ingestStyleText({
      rawText,
      channel: flags.channel || 'im',
      source: flags.source || (flags.file ? 'file-import' : 'cli-input'),
      tags
    });
    printJson({ ok: true, ...result });
    return;
  }

  if (command === 'reply') {
    const text = flags.file
      ? readFileSync(flags.file, 'utf8')
      : (typeof flags.text === 'string' ? flags.text : '');
    if (!text.trim()) throw new Error('请通过 --text <内容> 或 --file <路径> 提供输入正文。');
    const result = await generateExpression({
      channel: flags.channel || 'comment',
      text,
      title: flags.title || '',
      author: flags.author || '',
      history: flags.history || '',
      goal: flags.goal || '',
      contactQuery: flags.contact || '',
      personaId: flags.persona || 'me',
      personas: loadPersonas(),
      dryRun: Boolean(flags['dry-run']),
      splitBubbles: flags['no-split'] ? false : true,
      connection: {
        endpoint: flags.endpoint,
        key: flags.key,
        model: flags.model
      }
    });
    printJson(result);
    return;
  }

  if (command === 'find') {
    const result = await runLeadFinder({
      keyword: flags.keyword,
      profileId: flags.profile,
      maxItems: flags.limit ? Number(flags.limit) : undefined,
      minScore: flags['min-score'] ? Number(flags['min-score']) : undefined,
      collectOnly: Boolean(flags['collect-only']),
      keepSpace: Boolean(flags['keep-space']),
      bin: flags.bin
    });
    printJson(result);
    return;
  }

  if (command === 'outreach') {
    const result = await runOutreach({
      confirm: Boolean(flags.confirm),
      allowHighScore: Boolean(flags['allow-high-score']),
      channel: flags.channel || 'comment',
      maxActions: flags.limit ? Number(flags.limit) : undefined,
      bin: flags.bin
    });
    printJson(result);
    return;
  }

  if (command === 'list') {
    const store = loadLeadsStore();
    const leads = flags.status
      ? store.leads.filter((l) => l.status === flags.status)
      : store.leads;
    printJson({ total: leads.length, leads });
    return;
  }

  if (command === 'approve') {
    const id = flags.id;
    if (!id) throw new Error('请指定 --id <leadId>');
    const store = loadLeadsStore();
    const target = store.leads.find((l) => l.id === id);
    if (!target) throw new Error(`未找到线索 ${id}`);
    target.status = 'approved';
    saveLeadsStore(store);
    printJson({ ok: true, id, status: target.status });
    return;
  }

  process.stdout.write([
    'Sidecar × ego(lite) CLI',
    '  node runner/cli.mjs doctor',
    '  node runner/cli.mjs init-memory [--overwrite]',
    '  node runner/cli.mjs ingest-style --file <path> [--channel comment|im|email|article] [--tags a,b]',
    '  node runner/cli.mjs reply --channel comment|im|email|article --text "<内容>" [--contact "<对象>"] [--dry-run]',
    '  node runner/cli.mjs find --keyword "一人公司 AI" [--profile xhs-partner] [--limit 10] [--collect-only] [--keep-space]',
    '  node runner/cli.mjs list [--status pending_review]',
    '  node runner/cli.mjs approve --id xhs-YYYYMMDD-001',
    '  node runner/cli.mjs outreach [--channel comment|like] [--allow-high-score] [--confirm]'
  ].join('\n') + '\n');
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
});
