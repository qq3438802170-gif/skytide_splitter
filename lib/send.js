// 按计划发送分段：逐条 sendText、可取消等待、requestId 幂等与打断保护。

'use strict';

const MAX_REQUEST_ID = 128;

function segmentId(base, suffix) {
  const tail = '-' + String(suffix);
  const room = Math.max(1, MAX_REQUEST_ID - tail.length);
  return String(base).slice(0, room) + tail;
}

async function latestUserMessageId(context) {
  const messages = await context.chat.getRecentMessages({limit: 5});
  if (!Array.isArray(messages)) return '';
  for (const message of messages) {
    if (message && message.role === 'user' && message.id) return String(message.id);
  }
  return '';
}

async function sendPlan(context, plan, options) {
  const settings = options || {};
  const base = String(settings.baseRequestId || 'split');
  const warnings = plan.warnings || [];
  const receipts = [];
  let sent = 0;
  let duplicates = 0;
  let interrupted = false;
  let baseline = null;

  if (settings.stopOnInterrupt) {
    try {
      baseline = await latestUserMessageId(context);
    } catch (error) {
      baseline = null;
      warnings.push('无法读取最近消息，本次已跳过打断保护：' +
        (error && error.message ? error.message : error));
    }
  }

  for (let index = 0; index < plan.segments.length; index += 1) {
    if (index > 0 && plan.delays[index] > 0) {
      await tide.sleep(plan.delays[index]);
    }

    // 用户插入新消息时，把剩余内容合并成一条发出，避免继续刷屏又不丢内容。
    if (index > 0 && baseline !== null) {
      let current = null;
      try {
        current = await latestUserMessageId(context);
      } catch (error) {
        current = null;
        baseline = null;
      }
      if (current !== null && current !== baseline) {
        interrupted = true;
        const rest = plan.segments.slice(index).join('');
        const requestId = segmentId(base, 'merged-' + (index + 1));
        const receipt = await context.chat.sendText({text: rest, requestId});
        receipts.push(receipt);
        sent += 1;
        break;
      }
    }

    const requestId = segmentId(base, index + 1);
    let previous = null;
    try {
      previous = await context.chat.getStatus(requestId);
    } catch (error) {
      previous = null;
    }
    if (previous && previous.status === 'sent') {
      duplicates += 1;
      receipts.push(previous);
      continue;
    }

    try {
      const receipt = await context.chat.sendText({text: plan.segments[index], requestId});
      receipts.push(receipt);
      sent += 1;
    } catch (error) {
      if (index === 0) throw error;
      return {
        status: 'partial',
        sent,
        total: plan.segments.length,
        duplicates,
        interrupted,
        receipts,
        warnings,
        failedIndex: index + 1,
        error: String(error && error.message ? error.message : error)
      };
    }
  }

  return {
    status: 'sent',
    sent,
    total: plan.segments.length,
    duplicates,
    interrupted,
    receipts,
    warnings
  };
}

module.exports = {sendPlan, segmentId, latestUserMessageId, MAX_REQUEST_ID};
