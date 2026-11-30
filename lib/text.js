// 文本预处理与后处理：替换规则、清理、空行修剪、零宽空格保护。

'use strict';

const ZERO_WIDTH_SENTINEL = '\u2063';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeInput(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '');
}

// 所有规则一次性替换（长的优先），避免顺序执行时互相覆盖，行为与原插件一致。
function applyReplaceRules(text, rules) {
  const source = String(text);
  if (!rules || !rules.length) return source;
  const usable = rules
    .filter(rule => rule && rule.find)
    .slice()
    .sort((left, right) => right.find.length - left.find.length);
  if (!usable.length) return source;
  const replacements = Object.create(null);
  const pattern = [];
  for (const rule of usable) {
    replacements[rule.find] = rule.replace === undefined || rule.replace === null ? '' : String(rule.replace);
    pattern.push(escapeRegExp(rule.find));
  }
  return source.replace(new RegExp(pattern.join('|'), 'g'),
    match => (Object.prototype.hasOwnProperty.call(replacements, match) ? replacements[match] : match));
}

function reverseRules(rules) {
  const result = [];
  for (const rule of rules || []) {
    if (!rule || !rule.find || !rule.replace) continue;
    result.push({find: rule.replace, replace: rule.find});
  }
  return result;
}

function applyReverseRules(text, rules) {
  return applyReplaceRules(text, reverseRules(rules));
}

function removeItems(text, items) {
  let result = String(text);
  for (const item of items || []) {
    if (!item) continue;
    result = result.split(item).join('');
  }
  return result;
}

function cleanRegex(text, source) {
  const pattern = String(source === undefined || source === null ? '' : source).trim();
  if (!pattern) return {text: String(text), error: ''};
  let expression;
  try {
    expression = new RegExp(pattern, 'gs');
  } catch (dotAllError) {
    try {
      expression = new RegExp(pattern, 'g');
    } catch (error) {
      return {text: String(text), error: '清理正则无效，已跳过：' + (error && error.message ? error.message : error)};
    }
  }
  try {
    return {text: String(text).replace(expression, ''), error: ''};
  } catch (error) {
    return {text: String(text), error: '清理正则执行失败，已跳过：' + (error && error.message ? error.message : error)};
  }
}

function trimBlankLines(text) {
  return String(text)
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '');
}

function protectZeroWidth(text) {
  return String(text).split('\u200b').join(ZERO_WIDTH_SENTINEL);
}

function restoreZeroWidth(text) {
  return String(text).split(ZERO_WIDTH_SENTINEL).join('\u200b');
}

function isBlank(text) {
  return String(text).replace(/[\s\u200b\u2063]/g, '').length === 0;
}

module.exports = {
  ZERO_WIDTH_SENTINEL,
  escapeRegExp,
  normalizeInput,
  applyReplaceRules,
  reverseRules,
  applyReverseRules,
  removeItems,
  cleanRegex,
  trimBlankLines,
  protectZeroWidth,
  restoreZeroWidth,
  isBlank
};
