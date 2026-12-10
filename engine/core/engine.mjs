import { endpointFor, tidy } from '../../extension/analysis.mjs';
import {
  findContactNode,
  loadAllMemory,
  matchLorebookEntries,
  selectStyleSamples
} from './memory.mjs';
import { readWritingFeedback } from './writing-feedback.mjs';
import { postprocessReply } from './postprocess.mjs';

export const CHANNEL_PROFILES = {
  comment: {
    id: 'comment',
    mode: 'public_short',
    label: '公域评论区短回复',
    allowSilence: true,
    rules: [
      '场景：公开评论区单轮短交互。',
      '要求：2-4 句围绕单一核心说完，最多带一个自然问题，赞美只落到具体细节，零客套，不使用 Markdown 或列表。',
      '克制：没有真实信息增量或共鸣点时，允许选择划走不回（willReply: false，reply 返回“我不回。”，forcedReply 给一句最低成本可用短评）。'
    ]
  },
  im: {
    id: 'im',
    mode: 'private_session',
    label: '私域 IM 即时会话',
    allowSilence: false,
    rules: [
      '场景：私域即时聊天（微信/私信）。',
      '要求：口语自然、短句为主，贴合联系人关系阶段与历史上下文，避免客服腔、总分总和说教，不使用 Markdown。',
      '节奏：直接接话或推进一个具体点，不要一次塞进过多待办或反问。'
    ]
  },
  email: {
    id: 'email',
    mode: 'private_session',
    label: '私域异步邮件',
    allowSilence: false,
    rules: [
      '场景：私域异步邮件回复（客户沟通、合作跟进或熟人长信）。',
      '要求：结合联系人背景与未完事项，直给核心结论、事实依据与明确下一步，语气平实笃定、有分寸，不堆砌虚伪寒暄。',
      '格式：简洁分段纯文本，不使用夸张叹号或模板化套话。'
    ]
  },
  article: {
    id: 'article',
    mode: 'longform_expression',
    label: '单向长文表达',
    allowSilence: false,
    rules: [
      '场景：自媒体或思考型长文创作。',
      '要求：以个人核心底色和命中话题的真实观点、一线经历为骨架，用连贯散文段落展开，严禁 AI 过渡套话与空洞排比，不模仿微信聊天碎句。',
      '输出：reply 直接输出完整纯文本正文（或指定段落），不附带客套开场与免责声明。'
    ]
  }
};

export function resolveChannel(channel = 'comment') {
  const norm = typeof channel === 'string' ? channel.trim().toLowerCase() : 'comment';
  const profile = CHANNEL_PROFILES[norm];
  if (!profile) {
    throw new Error(`不支持的渠道 "${channel}"，可选：${Object.keys(CHANNEL_PROFILES).join(', ')}`);
  }
  return profile;
}

export function buildExpressionPrompt({
  channel = 'comment',
  text = '',
  title = '',
  author = '',
  history = '',
  goal = '',
  background = '',
  contactQuery = '',
  personaId = 'me',
  personas = [],
  memory = null
} = {}) {
  const channelProfile = resolveChannel(channel);
  const privateSession = channelProfile.mode === 'private_session';
  const cleanText = privateSession ? String(text ?? '').trim() : tidy(text, 3500);
  const cleanBackground = typeof background === 'string' ? background.trim() : '';
  if (!cleanText) throw new Error('缺少待处理的输入正文（text）。');

  const persona =
    personas.find((p) => p.id === personaId) ||
    personas.find((p) => p.id === 'me') ||
    personas[0] || { id: 'me', name: '我', profile: '表达平实克制、有分寸、重事实与信息增量。' };

  const mem = memory || loadAllMemory();
  const queryText = [title, cleanText, history, goal, cleanBackground].filter(Boolean).join('\n');

  const matchedLorebook = matchLorebookEntries(mem.lorebook.entries, {
    text: queryText,
    channel: channelProfile.id,
    limit: 4
  });

  const selectedSamples = selectStyleSamples(mem.styleCorpus.samples, {
    text: queryText,
    channel: channelProfile.id,
    limit: channelProfile.id === 'article' ? 3 : 5
  });

  const contact =
    channelProfile.mode === 'private_session' && contactQuery
      ? findContactNode(mem.contacts.contacts, contactQuery)
      : null;

  const antiPatterns = Array.isArray(mem.styleCorpus.antiPatterns) ? mem.styleCorpus.antiPatterns : [];

  const systemLines = [
    '你是用户的纯文本表达内核（Sidecar Text Core），严格以第一人称“我”的真实视角和口吻输出，不冒充客服，不编造未提供的事实或承诺。',
    `基础人设（L1）：${persona.name} — ${persona.profile}`,
    ...channelProfile.rules,
    '若输入包含非空的 background（用户本轮补充背景），须将其作为补充事实、约束或目标纳入判断。',
    '多诉求处理与漏答检查：先逐条提取对方全部显性与隐性独立诉求（即使乱序或分散）；再按「前置依赖关系 → 决策与紧急优先级 → 自然阅读顺序」重排回复结构，不机械照抄乱序顺序；输出 reply 前逐项核对提取出的诉求，确保无漏答。',
    '参考 writingFeedback 中适用的表达意见，优先参考修订后已采用的措辞。',
    antiPatterns.length ? `禁用 AI 套话与油腻表达：${antiPatterns.join('、')}。` : '',
    '只输出严格 JSON 对象，不要包含 Markdown 代码块围栏。字段结构为：{"thought":"第一人称内心判断与权衡","action":"互动动作建议","willReply":true,"reply":"最终纯文本正文","forcedReply":"仅当 willReply 为 false 时提供的一句备选回复，否则留空"}。'
  ].filter(Boolean);

  const scene = privateSession ? 'private' : channelProfile.id === 'comment' ? 'public' : 'article';
  const userPayload = {
    writingFeedback: readWritingFeedback(scene, persona.id),
    channel: channelProfile.id,
    mode: channelProfile.mode,
    goal: tidy(goal, 300),
    ...(cleanBackground ? { background: cleanBackground } : {}),
    input: {
      title: tidy(title, 200),
      author: tidy(author, 100),
      text: cleanText,
      history: privateSession ? String(history ?? '').trim() : tidy(history, 1500)
    },
    contact: contact
      ? {
          name: contact.name,
          relationship: contact.relationship || '',
          background: contact.background || '',
          recentSummary: contact.recentSummary || '',
          preferences: contact.preferences || ''
        }
      : null,
    lorebook: matchedLorebook.map((entry) => ({
      title: entry.title,
      content: entry.content
    })),
    styleSamples: selectedSamples.map((sample) => ({
      channel: sample.channel,
      context: sample.context || '',
      reply: sample.reply
    }))
  };

  return {
    channel: channelProfile.id,
    mode: channelProfile.mode,
    persona: { id: persona.id, name: persona.name },
    metadata: {
      matchedLorebookIds: matchedLorebook.map((e) => e.id || e.title),
      selectedSampleIds: selectedSamples.map((s) => s.id),
      contactId: contact ? contact.id || contact.name : null,
      antiPatternsCount: antiPatterns.length
    },
    antiPatterns,
    messages: [
      { role: 'system', content: systemLines.join('\n') },
      { role: 'user', content: JSON.stringify(userPayload) }
    ]
  };
}

export async function generateExpression({
  channel = 'comment',
  text = '',
  title = '',
  author = '',
  history = '',
  goal = '',
  background = '',
  contactQuery = '',
  personaId = 'me',
  personas = [],
  memory = null,
  connection = {},
  dryRun = false,
  splitBubbles = true,
  signal = undefined
} = {}) {
  const promptBundle = buildExpressionPrompt({
    channel,
    text,
    title,
    author,
    history,
    goal,
    background,
    contactQuery,
    personaId,
    personas,
    memory
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      channel: promptBundle.channel,
      mode: promptBundle.mode,
      persona: promptBundle.persona,
      metadata: promptBundle.metadata,
      messages: promptBundle.messages
    };
  }

  const endpoint = connection.endpoint || process.env.SIDECAR_API_ENDPOINT || '';
  const apiKey = connection.key || process.env.SIDECAR_API_KEY || '';
  const model = connection.model || process.env.SIDECAR_MODEL || '';

  if (!endpoint || !model) {
    throw new Error('缺少模型配置：请设置 SIDECAR_API_ENDPOINT 与 SIDECAR_MODEL（或使用 --dry-run 预览拼装 Prompt）。');
  }

  const url = endpointFor(endpoint);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers,
    credentials: 'omit',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
    body: JSON.stringify({
      model,
      messages: promptBundle.messages
    })
  });

  if (!response.ok) {
    throw new Error(`模型接口返回 HTTP ${response.status}。`);
  }

  const payload = await response.json();
  const rawContent = payload?.choices?.[0]?.message?.content;
  if (typeof rawContent !== 'string') {
    throw new Error('模型没有返回文本内容。');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawContent.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    throw new Error('模型返回内容无法解析为合法 JSON。');
  }

  const processedReply = postprocessReply(parsed.reply || '', {
    channel: promptBundle.channel,
    antiPatterns: promptBundle.antiPatterns,
    splitBubbles
  });

  const processedForced = parsed.forcedReply
    ? postprocessReply(parsed.forcedReply, {
        channel: promptBundle.channel,
        antiPatterns: promptBundle.antiPatterns,
        splitBubbles: false
      })
    : null;

  return {
    ok: true,
    dryRun: false,
    channel: promptBundle.channel,
    mode: promptBundle.mode,
    persona: promptBundle.persona,
    metadata: promptBundle.metadata,
    thought: tidy(parsed.thought, 600),
    action: tidy(parsed.action, 200),
    willReply: typeof parsed.willReply === 'boolean' ? parsed.willReply : processedReply.text !== '我不回。',
    reply: processedReply.text,
    bubbles: processedReply.bubbles,
    forcedReply: processedForced ? processedForced.text : '',
    warnings: processedReply.warnings
  };
}
