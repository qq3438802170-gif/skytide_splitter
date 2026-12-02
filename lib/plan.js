// 分段计划：把原始文本按归一化配置变成「要发的几段文本 + 每段之前的等待时间」。
// 发送动作在 lib/send.js 中执行，预览、命令和 UI 复用同一份计划。

'use strict';

const {describeConfig} = require('./config');
const {splitText, calculateDelay, countNonSpace} = require('./splitter');
const {
  normalizeInput,
  applyReplaceRules,
  removeItems,
  cleanRegex,
  trimBlankLines,
  protectZeroWidth,
  restoreZeroWidth,
  isBlank,
  escapeRegExp
} = require('./text');

const MAX_TEXT = 16000;
const MAX_SEGMENTS = 10;
const MAX_SEGMENT_DELAY_MS = 10000;
const TOTAL_DELAY_BUDGET_MS = 90000;
// 自动拦截在宿主侧是异步等待，不设总时限；这里仍保留宽松的安全上限。
const LONG_MAX_SEGMENT_DELAY_MS = 600000;
const LONG_TOTAL_DELAY_BUDGET_MS = 1800000;

function buildCharPattern(chars) {
  const escaped = [];
  for (const character of chars || []) {
    if (!character) continue;
    escaped.push(escapeRegExp(character));
  }
  escaped.sort((left, right) => right.length - left.length);
  if (!escaped.length) return '[\\n]+';
  return '(?:' + escaped.join('|') + ')+';
}

function singlePlan(text, config, warnings, reason) {
  return {
    segments: [text],
    delays: [0],
    warnings,
    delayLimited: false,
    totalDelayMs: 0,
    reason: reason || '',
    stats: {chars: text.length, segments: 1, nonSpace: countNonSpace(text)},
    summary: describeConfig(config)
  };
}

function finalizeSegment(text, config, warnings) {
  let result = restoreZeroWidth(text);
  if (config.trimBlank) result = trimBlankLines(result);
  if (config.cleanAfter.items.length) result = removeItems(result, config.cleanAfter.items);
  if (config.cleanAfter.regex) {
    const cleaned = cleanRegex(result, config.cleanAfter.regex);
    result = cleaned.text;
    if (cleaned.error) warnings.push(cleaned.error);
  }
  if (config.trimBlank) result = trimBlankLines(result);
  return result;
}

function planSegments(value, config, options) {
  const warnings = (config.warnings || []).slice();
  const limit = options && options.maxText > 0 ? options.maxText : MAX_TEXT;
  let text = normalizeInput(value);
  if (isBlank(text)) throw new Error('请提供要发送的文本');
  if (text.length > limit) throw new Error('文本超过 ' + limit + ' 字，请先缩短后再发送');
  const originalChars = text.length;

  if (!config.enabled) return singlePlan(text, config, warnings, 'disabled');
  if (config.minLength > 0 && text.length < config.minLength) {
    return singlePlan(text, config, warnings, 'below_min_length');
  }
  if (config.maxLength > 0 && text.length > config.maxLength) {
    return singlePlan(text, config, warnings, 'above_max_length');
  }

  if (config.replaceRules.length) text = applyReplaceRules(text, config.replaceRules);
  if (config.cleanBefore.items.length) text = removeItems(text, config.cleanBefore.items);
  if (config.cleanBefore.regex) {
    const cleaned = cleanRegex(text, config.cleanBefore.regex);
    text = cleaned.text;
    if (cleaned.error) warnings.push(cleaned.error);
  }
  if (isBlank(text)) throw new Error('清理规则删除了全部文本，请检查前置清理设置');

  text = protectZeroWidth(text);
  const maxSegments = Math.min(MAX_SEGMENTS, Math.max(1, config.maxSegments));
  const nonSpace = countNonSpace(text);
  const ideal = config.balanced && maxSegments > 1
    ? Math.max(Math.ceil(nonSpace / maxSegments), config.minSegmentLength)
    : 0;

  const source = config.split.source === 'regex'
    ? config.split.regex
    : buildCharPattern(config.split.chars);

  let segments = splitText(text, {
    source,
    smart: config.split.smart,
    ideal,
    ratioMin: config.ratioMin,
    ratioMax: config.ratioMax,
    noSplitAround: config.noSplitAround,
    warnings
  });

  // 强制段数上限：超出部分并入最后一段。
  if (segments.length > maxSegments) {
    const tail = segments.slice(maxSegments - 1).join('');
    segments = segments.slice(0, maxSegments - 1).concat([tail]);
  }

  // 均分模式的尾部短段并入前一段；明确的换行边界不合并。
  if (config.balanced && segments.length >= 2) {
    const last = trimBlankLines(segments[segments.length - 1]).trim();
    const previous = segments[segments.length - 2] || '';
    const lineBreakBefore = /\n[ \t]*$/.test(previous);
    if (!lineBreakBefore && last.length > 0 && last.length < config.minSegmentLength) {
      segments[segments.length - 2] += segments.pop();
    }
  }

  segments = segments
    .map(segment => finalizeSegment(segment, config, warnings))
    .filter(segment => !isBlank(segment));

  if (!segments.length) throw new Error('清理后没有可发送的文本，请检查清理规则');

  const delays = [0];
  let totalDelay = 0;
  let delayLimited = false;
  const maxSegmentDelay = options && options.longWait
    ? LONG_MAX_SEGMENT_DELAY_MS
    : MAX_SEGMENT_DELAY_MS;
  const totalBudget = options && options.longWait
    ? LONG_TOTAL_DELAY_BUDGET_MS
    : TOTAL_DELAY_BUDGET_MS;
  for (let index = 1; index < segments.length; index += 1) {
    let milliseconds = Math.round(calculateDelay(config.delay, segments[index]) * 1000);
    if (milliseconds > maxSegmentDelay) {
      milliseconds = maxSegmentDelay;
      delayLimited = true;
    }
    if (milliseconds < 0) milliseconds = 0;
    if (totalDelay + milliseconds > totalBudget) {
      milliseconds = Math.max(0, totalBudget - totalDelay);
      delayLimited = true;
    }
    totalDelay += milliseconds;
    delays.push(milliseconds);
  }

  return {
    segments,
    delays,
    warnings,
    delayLimited,
    totalDelayMs: totalDelay,
    reason: '',
    stats: {chars: originalChars, segments: segments.length, nonSpace},
    summary: describeConfig(config)
  };
}

module.exports = {
  MAX_TEXT,
  MAX_SEGMENTS,
  MAX_SEGMENT_DELAY_MS,
  TOTAL_DELAY_BUDGET_MS,
  LONG_MAX_SEGMENT_DELAY_MS,
  LONG_TOTAL_DELAY_BUDGET_MS,
  planSegments,
  buildCharPattern
};
