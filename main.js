// SkyTide 对话分段 Pro（skytide_splitter）
// 在机器人回复发出前拦截，按设置拆成多条消息并逐条等待发送；/split 命令可手动分段。

'use strict';

const {readConfig, describeConfig} = require('./lib/config');
const {planSegments, MAX_TEXT, MAX_SEGMENTS} = require('./lib/plan');
const {sendPlan} = require('./lib/send');
const {applyReverseRules} = require('./lib/text');

const MAX_REPLY_TEXT = 60000;
const MAX_MESSAGE_TEXT = 16000;
const MAX_REPLY_TOTAL = 64000;
const LEGACY_PROMPT_BOTS_KEY = 'auto_prompt_bots';

function currentConfig() {
  return readConfig(tide.config);
}

// host 要求 requestId 1～128 字符，这里统一截断避免命令消息 ID 过长。
function requestId(prefix, suffix) {
  const tail = '-' + String(suffix === undefined || suffix === null || suffix === '' ? 'split' : suffix);
  return String(prefix + tail).slice(0, 128);
}

function usageText(config) {
  return [
    '用法：',
    '/split 一段文字 —— 按当前设置拆成多条发出',
    '/splitpreview 一段文字 —— 只预览会怎么拆，不发送',
    '机器人回复会在发送前自动拦截并分段，一般不需要手动操作。',
    '',
    '当前设置：' + describeConfig(config),
    '调整方式：侧边栏 → 插件 → 对话分段 Pro → 设置。'
  ].join('\n');
}

function previewText(plan, config) {
  const lines = [
    '分段预览：' + describeConfig(config),
    '共 ' + plan.segments.length + ' 段 / ' + plan.stats.chars + ' 字' +
      (plan.delayLimited ? '（延迟已按安全上限压缩）' : '')
  ];
  plan.segments.forEach((text, index) => {
    lines.push('');
    lines.push((index + 1) + '. ' + text.length + ' 字 · 等待 ' +
      (plan.delays[index] / 1000).toFixed(1) + ' 秒');
    lines.push(text);
  });
  if (plan.warnings.length) {
    lines.push('');
    for (const warning of plan.warnings) lines.push('⚠ ' + warning);
  }
  return lines.join('\n').slice(0, MAX_TEXT);
}

// 单条消息最多 16000 字；超长段落在标点处再切分。
function chunkMessage(text, limit) {
  const pieces = [];
  let rest = String(text);
  while (rest.length > limit) {
    let cut = limit;
    const floor = Math.max(1, limit - 400);
    const window = rest.slice(floor, limit);
    let best = -1;
    for (const mark of ['。', '！', '？', '!', '?', '…', '；', ';', '\n', '，', ',', '、', ' ']) {
      const position = window.lastIndexOf(mark);
      if (position >= 0) best = Math.max(best, position);
    }
    if (best >= 0) cut = floor + best + 1;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) pieces.push(rest);
  return pieces;
}

// ---------------------------------------------------------------- 自动拦截

function shortHash(value) {
  let hash = 5381;
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
  }
  return ('0000000' + hash.toString(16)).slice(-8);
}

async function replyTurnKey(context) {
  try {
    if (context && context.chat && typeof context.chat.getRecentMessages === 'function') {
      const recent = await context.chat.getRecentMessages({limit: 6});
      if (Array.isArray(recent)) {
        const userMessage = recent.find(item => item && item.role === 'user' && item.id);
        if (userMessage) return shortHash(String(userMessage.id));
      }
    }
  } catch (error) {
    // 读不到最近消息时使用时间兜底，保证本次回复不会与历史请求混淆。
  }
  return 'n' + Date.now().toString(36).slice(-6);
}

// 把「段 + 段前延迟」展开成宿主限制内的单条消息；超长段再在标点处切开。
function buildMessages(plan) {
  const items = [];
  for (let index = 0; index < plan.segments.length; index += 1) {
    const text = String(plan.segments[index]).trim();
    if (!text) continue;
    const pieces = text.length <= MAX_MESSAGE_TEXT
      ? [text]
      : chunkMessage(text, MAX_MESSAGE_TEXT).map(piece => piece.trim()).filter(Boolean);
    for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex += 1) {
      items.push({
        text: pieces[pieceIndex],
        delayMs: pieceIndex === 0 ? (plan.delays[index] || 0) : 0
      });
    }
  }
  return items;
}

function isCancelled(error) {
  if (!error) return false;
  if (error.code === 'CANCELLED') return true;
  return /取消|cancel|已停止|已失效/i.test(String(error.message || error));
}

tide.on('chat.reply.before', async (draft, context) => {
  try {
    if (tide.config.auto_intercept === false) return undefined;
    const config = currentConfig();
    const messages = draft && Array.isArray(draft.messages) ? draft.messages : [];
    if (!messages.length) return undefined;

    // 宿主可能已经按原生「分段回复」拆过一次；合并回完整正文后按本插件规则重拆。
    const joined = messages.slice().join('\n').trim();
    if (!joined || joined.length > MAX_REPLY_TEXT) return undefined;

    const plan = planSegments(joined, config, {maxText: MAX_REPLY_TEXT, longWait: true});
    // 关闭分段或长度门槛命中时保持「整条发出」，同时覆盖宿主的原生分段。
    if (plan.reason) {
      if (messages.length > 1 && joined.length <= MAX_MESSAGE_TEXT) {
        return {messages: [joined]};
      }
      return undefined;
    }
    if (plan.segments.length < 2) return undefined;

    const items = buildMessages(plan);
    if (items.length < 2) return undefined;
    let total = 0;
    for (const item of items) total += item.text.length;
    if (total > MAX_REPLY_TOTAL) return undefined;

    const canPace = context
      && typeof context.sleep === 'function'
      && context.chat
      && typeof context.chat.sendText === 'function';
    // 有内心独白时交给宿主按原顺序展示，避免独白被排到分段之后。
    if (!canPace || draft.hasInnerThought) {
      return {messages: items.map(item => item.text)};
    }

    const base = ('split-' + shortHash(joined) + '-' + await replyTurnKey(context)).slice(0, 100);
    let sent = 0;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const id = (base + '-' + (index + 1)).slice(0, 128);

      // 重试时跳过已经发出的消息，也避免重新等待。
      let alreadySent = false;
      try {
        if (typeof context.chat.getStatus === 'function') {
          const status = await context.chat.getStatus(id);
          alreadySent = !!(status && status.status === 'sent');
        }
      } catch (error) {
        alreadySent = false;
      }
      if (alreadySent) {
        sent += 1;
        continue;
      }

      if (index > 0 && item.delayMs > 0) {
        try {
          await context.sleep(item.delayMs);
        } catch (error) {
          return sent > 0 ? {messages: []} : undefined;
        }
      }

      try {
        await context.chat.sendText({text: item.text, requestId: id});
        sent += 1;
      } catch (error) {
        if (isCancelled(error)) {
          return sent > 0 ? {messages: []} : undefined;
        }
        if (sent === 0) return undefined;
        const remaining = items.slice(index).map(entry => entry.text);
        return remaining.length ? {messages: remaining} : {messages: []};
      }
    }
    return {messages: []};
  } catch (error) {
    // 拦截失败时放行原始回复，不影响正常聊天。
    return undefined;
  }
});

// ---------------------------------------------------------------- 工具

tide.registerTool('preview_split', async (args, context) => {
  const config = currentConfig();
  const plan = planSegments(String((args && args.text) || ''), config, {longWait: true});
  return {
    sent: false,
    mode: config.mode,
    summary: describeConfig(config),
    total: plan.segments.length,
    chars: plan.stats.chars,
    delaysMs: plan.delays,
    delayLimited: plan.delayLimited,
    warnings: plan.warnings,
    segments: plan.segments.map((text, index) => ({index: index + 1, chars: text.length, text})),
    hint: '仅预览，没有发送；普通回复由插件自动分段，不需要调用发送工具。'
  };
});

// ---------------------------------------------------------------- 命令

tide.registerCommand('split', async (args, context) => {
  const config = currentConfig();
  const messageId = String((args && args.messageId) || 'split');
  const text = String((args && args.text) || '').trim();
  if (!text) {
    await context.chat.sendText({
      text: usageText(config),
      requestId: requestId('split-usage', messageId)
    });
    return;
  }
  try {
    const plan = planSegments(text, config);
    await sendPlan(context, plan, {
      baseRequestId: 'split-' + messageId,
      stopOnInterrupt: config.stopOnInterrupt
    });
  } catch (error) {
    await context.chat.sendText({
      text: '分段失败：' + (error && error.message ? error.message : error),
      requestId: requestId('split-error', messageId)
    });
  }
});

tide.registerCommand('splitpreview', async (args, context) => {
  const config = currentConfig();
  const messageId = String((args && args.messageId) || 'split');
  const text = String((args && args.text) || '').trim();
  let reply;
  try {
    reply = text ? previewText(planSegments(text, config), config) : usageText(config);
  } catch (error) {
    reply = '预览失败：' + (error && error.message ? error.message : error);
  }
  await context.chat.sendText({text: reply.slice(0, MAX_TEXT), requestId: requestId('splitpreview', messageId)});
});

// ---------------------------------------------------------------- UI

tide.on('ui.action', async ({action, values}) => {
  const config = currentConfig();
  if (action === 'state') {
    return {
      ok: true,
      mode: config.mode,
      summary: describeConfig(config),
      autoIntercept: tide.config.auto_intercept !== false,
      maxSegments: config.maxSegments,
      limits: {text: MAX_TEXT, messages: MAX_SEGMENTS}
    };
  }
  if (action === 'preview') {
    const text = String((values && values.text) || '');
    if (!text.trim()) throw new Error('请输入要预览的文本');
    const plan = planSegments(text, config, {longWait: true});
    return {
      ok: true,
      mode: config.mode,
      summary: describeConfig(config),
      total: plan.segments.length,
      chars: plan.stats.chars,
      delayLimited: plan.delayLimited,
      totalDelayMs: plan.totalDelayMs,
      warnings: plan.warnings,
      segments: plan.segments.map((segment, index) => ({
        index: index + 1,
        chars: segment.length,
        delayMs: plan.delays[index],
        text: segment
      }))
    };
  }
  throw new Error('未知操作：' + action);
});

// ---------------------------------------------------------------- 反向替换
// 原插件会改写发给模型的 prompt；SkyTide 不允许改写用户输入，
// 因此把还原后的文本作为参考记忆注入，让模型看到用户真正的原意。

tide.on('context.build', async payload => {
  const config = currentConfig();
  if (!config.reverseReplace || !config.replaceRules.length) return undefined;
  const text = String((payload && payload.text) || '');
  if (!text) return undefined;
  const restored = applyReverseRules(text, config.replaceRules);
  if (restored === text) return undefined;
  return {context: '用户消息按替换表还原后的原文：' + restored};
});

// ---------------------------------------------------------------- 生命周期

// 旧版本曾用持久提示词引导模型调用工具；升级后清除，避免继续触发工具路径。
async function clearLegacyPrompts() {
  try {
    const bots = await tide.storage.get(LEGACY_PROMPT_BOTS_KEY);
    if (Array.isArray(bots)) {
      for (const botId of bots) {
        if (typeof botId !== 'string' || !botId) continue;
        try {
          await tide.context.clearPrompt({botId, mode: 'persistent'});
        } catch (error) {
          // 机器人删除或授权失效时忽略。
        }
      }
    }
    await tide.storage.delete(LEGACY_PROMPT_BOTS_KEY);
  } catch (error) {
    // 没有 storage 权限或清理失败时不影响使用。
  }
}

tide.on('activate', async () => {
  await clearLegacyPrompts();
  try {
    await tide.log('对话分段 Pro 已启动：' + describeConfig(currentConfig()));
  } catch (error) {
    // 日志失败不影响插件使用。
  }
});

tide.on('deactivate', async () => {
  try {
    await tide.log('对话分段 Pro 已停止');
  } catch (error) {
    // 忽略日志失败。
  }
});




