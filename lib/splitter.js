// 分段核心算法：符号/正则断点、智能保护（成对符号、代码块、<think>、Markdown 表格）、
// 保护词、字数权重与拟真延迟计算。移植自 AstrBot 插件 splitter/splitter.py。

'use strict';

// 成对符号：智能分段时避免在这些符号内部切断。
const PAIR_MAP = {
  '"': '"', '《': '》', '（': '）', '(': ')',
  '[': ']', '{': '}', "'": "'", '【': '】', '「': '」', '『': '』', '<': '>'
};
const QUOTE_CHARS = '"\'`';
const SECONDARY_SOURCE = '[，,、；;]+';
const PUNCTUATION_EDGE = /^[ \t.?!,;:\-']+$/;
const LATIN_OR_PUNCT = /^[a-zA-Z0-9 \t.?!,;:\-']$/;
const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_CHAR = /[a-zA-Z0-9]/;

function countNonSpace(text) {
  return String(text).replace(/\s/g, '').length;
}

function buildDelimiter(source, warnings, fallbackSource) {
  try {
    return new RegExp(source, 'y');
  } catch (error) {
    const fallback = fallbackSource || '[。？！?!\\n…]+';
    if (warnings) {
      warnings.push('分段正则无效，已回退默认规则：' + (error && error.message ? error.message : error));
    }
    return new RegExp(fallback, 'y');
  }
}

function matchAt(expression, text, position) {
  expression.lastIndex = position;
  const match = expression.exec(text);
  if (!match || match.index !== position || !match[0]) return null;
  return match;
}

// 从分隔符之后跳过空格，判断是否紧邻保护词。
function protectedAt(text, position, words) {
  let scan = position;
  while (scan < text.length && (text.charAt(scan) === ' ' || text.charAt(scan) === '\t')) scan += 1;
  for (const word of words) {
    if (!word) continue;
    if (text.slice(scan, scan + word.length) === word) return true;
  }
  return false;
}

// 简单分段：遇到分隔符就直接断开，只做保护词检查。
function splitPlain(text, delimiter, noSplitAround) {
  const segments = [];
  const words = noSplitAround || [];
  let start = 0;
  let index = 0;
  while (index < text.length) {
    // 明确的换行始终作为分段点，即使这一行很短。
    if (text.charAt(index) === '\n') {
      const piece = text.slice(start, index + 1);
      if (piece.trim() !== '') {
        segments.push(piece);
        start = index + 1;
      }
      index += 1;
      continue;
    }
    const match = matchAt(delimiter, text, index);
    if (!match) {
      index += 1;
      continue;
    }
    const delimiterText = match[0];
    if (!protectedAt(text, index + delimiterText.length, words)) {
      segments.push(text.slice(start, index + delimiterText.length));
      start = index + delimiterText.length;
    }
    index += delimiterText.length;
  }
  if (start < text.length) segments.push(text.slice(start));
  return segments;
}

function splitSmart(text, delimiter, options) {
  const noSplitAround = options.noSplitAround || [];
  const warnings = options.warnings || [];
  const ideal = options.ideal > 0 ? options.ideal : 0;
  const ratioMin = typeof options.ratioMin === 'number' ? options.ratioMin : 0.4;
  const ratioMax = typeof options.ratioMax === 'number' ? options.ratioMax : 0.9;
  const secondary = new RegExp(SECONDARY_SOURCE, 'y');
  const segments = [];
  const stack = [];
  const length = text.length;
  let chunk = '';
  let weight = 0;
  let index = 0;

  while (index < length) {
    // Markdown 代码块整体保留。
    if (text.startsWith('```', index) && (index === 0 || text.charAt(index - 1) === '\n')) {
      const end = text.indexOf('```', index + 3);
      let block;
      if (end !== -1) {
        block = text.slice(index, end + 3);
        index = end + 3;
      } else {
        block = text.slice(index);
        index = length;
      }
      chunk += block;
      weight += block.length;
      continue;
    }

    // 思维链标签整体保留。
    if (text.startsWith('<think>', index) && (index === 0 || text.charAt(index - 1) === '\n')) {
      const end = text.indexOf('</think>', index + 7);
      let block;
      if (end !== -1) {
        block = text.slice(index, end + 8);
        index = end + 8;
      } else {
        block = text.slice(index);
        index = length;
      }
      chunk += block;
      weight += block.length;
      continue;
    }

    // Markdown 表格整体保留（连续以 | 开头的行与分隔行）。
    if ((index === 0 || text.charAt(index - 1) === '\n') && text.charAt(index) === '|') {
      let tableEnd = index;
      let position = index;
      while (position < length) {
        let lineEnd = text.indexOf('\n', position);
        if (lineEnd === -1) lineEnd = length;
        const line = text.slice(position, lineEnd).trim();
        const separator = line.length > 0 && /^[-| :]+$/.test(line);
        if (line.charAt(0) === '|' || separator) {
          tableEnd = lineEnd < length ? lineEnd + 1 : length;
          position = tableEnd;
        } else {
          break;
        }
      }
      if (tableEnd > index + 1) {
        const table = text.slice(index, tableEnd);
        chunk += table;
        weight += countNonSpace(table);
        index = tableEnd;
        // 表格自带结尾换行时，让表格成为独立的一段，避免和后面的正文粘在一起。
        if (table.endsWith('\n') && index < length && chunk.trim() !== '') {
          segments.push(chunk);
          chunk = '';
          weight = 0;
        }
        continue;
      }
    }

    // 明确的换行是强分段点：即使每行很短，也各自成段。
    if (text.charAt(index) === '\n') {
      if (chunk.trim() !== '') {
        chunk += '\n';
        segments.push(chunk);
        chunk = '';
        weight = 0;
      } else {
        chunk += '\n';
      }
      index += 1;
      continue;
    }

    const match = matchAt(delimiter, text, index);
    if (match) {
      const delimiterText = match[0];
      const containsNewline = delimiterText.indexOf('\n') !== -1;
      let shouldSplit = stack.length === 0 || containsNewline;

      if (shouldSplit && !containsNewline && ideal > 0 && weight < ideal * ratioMin) shouldSplit = false;

      if (shouldSplit && !containsNewline && PUNCTUATION_EDGE.test(delimiterText)) {
        const previous = index > 0 ? text.charAt(index - 1) : '';
        const next = index + delimiterText.length < length ? text.charAt(index + delimiterText.length) : '';
        if (LATIN_OR_PUNCT.test(previous) && LATIN_OR_PUNCT.test(next)) shouldSplit = false;
        if (shouldSplit && /^[ \t]+$/.test(delimiterText) && previous && next) {
          if ((CJK_CHAR.test(previous) && LATIN_CHAR.test(next)) ||
            (LATIN_CHAR.test(previous) && CJK_CHAR.test(next))) {
            shouldSplit = false;
          }
        }
      }

      if (shouldSplit && !containsNewline && noSplitAround.length &&
        protectedAt(text, index + delimiterText.length, noSplitAround)) {
        shouldSplit = false;
      }

      if (shouldSplit) {
        chunk += delimiterText;
        segments.push(chunk);
        chunk = '';
        weight = 0;
        index += delimiterText.length;
      } else {
        chunk += delimiterText;
        weight += delimiterText.length;
        index += delimiterText.length;
      }
      continue;
    }

    // 均分模式：超过理想长度上限后，在次级标点处提前断开。
    if (ideal > 0 && weight >= ideal * ratioMax && stack.length === 0) {
      const secondaryMatch = matchAt(secondary, text, index);
      if (secondaryMatch) {
        chunk += secondaryMatch[0];
        segments.push(chunk);
        chunk = '';
        weight = 0;
        index += secondaryMatch[0].length;
        continue;
      }
    }

    const character = text.charAt(index);
    if (QUOTE_CHARS.indexOf(character) !== -1) {
      if (stack.length && stack[stack.length - 1] === character) stack.pop();
      else if (!stack.length) stack.push(character);
    } else if (!stack.length && Object.prototype.hasOwnProperty.call(PAIR_MAP, character)) {
      stack.push(character);
    } else if (stack.length && character === PAIR_MAP[stack[stack.length - 1]]) {
      stack.pop();
    }

    chunk += character;
    index += 1;
    weight += /\s/.test(character) ? 0 : 1;
  }

  if (chunk) segments.push(chunk);
  if (warnings && warnings.length > 200) warnings.length = 200;
  return segments;
}

function splitText(text, options) {
  const settings = options || {};
  const warnings = settings.warnings || [];
  const source = String(settings.source || '[。？！?!\\n…]+');
  const fallback = settings.fallbackSource || '[。？！?!\\n…]+';
  const delimiter = buildDelimiter(source, warnings, fallback);
  if (settings.smart === false) {
    return splitPlain(text, delimiter, settings.noSplitAround || []);
  }
  return splitSmart(text, delimiter, {
    noSplitAround: settings.noSplitAround || [],
    ideal: settings.ideal || 0,
    ratioMin: settings.ratioMin,
    ratioMax: settings.ratioMax,
    warnings
  });
}

function calculateDelay(delay, text) {
  const settings = delay || {};
  const length = String(text === undefined || text === null ? '' : text).length;
  let seconds;
  switch (settings.strategy) {
    case 'random': {
      const min = Math.min(settings.randomMin, settings.randomMax);
      const max = Math.max(settings.randomMin, settings.randomMax);
      seconds = min + Math.random() * (max - min);
      break;
    }
    case 'log':
      seconds = Math.min(settings.logBase + settings.logFactor * Math.log(length + 1), 300);
      break;
    case 'linear':
      seconds = settings.base + length * settings.factor;
      break;
    case 'fixed':
      seconds = settings.fixed;
      break;
    default:
      seconds = 0;
  }
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  return seconds;
}

module.exports = {
  PAIR_MAP,
  splitText,
  calculateDelay,
  countNonSpace
};
