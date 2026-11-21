#!/usr/bin/env node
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
