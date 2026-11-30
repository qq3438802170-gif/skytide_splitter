// 配置读取与模式归一化。
// 原 AstrBot 插件有三套配置分组（简易/进阶/专业），这里在每次调用时把当前模式
// 折叠成一份统一的运行配置，分段与发送逻辑只依赖归一化后的字段。

'use strict';

const MODES = ['简易模式', '进阶模式', '专业模式'];
const SPEEDS = ['快速', '自然', '慢速'];
const DELAY_STRATEGIES = ['linear', 'log', 'random', 'fixed'];
const DEFAULT_CHARS = ['。', '？', '！', '?', '!', '；', ';', '\n'];
const DEFAULT_REGEX = '[。？！?!\\n…]+';
const HARD_MAX_SEGMENTS = 10;

function pick(raw, key, fallback) {
  if (!raw || raw[key] === undefined || raw[key] === null) return fallback;
  return raw[key];
}

function boolValue(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

function intValue(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : parseInt(value, 10);
  if (!isFinite(number)) return fallback;
  const rounded = Math.round(number);
  return Math.min(max, Math.max(min, rounded));
}

function floatValue(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : parseFloat(value);
  if (!isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function enumValue(value, allowed, fallback) {
  const text = String(value === undefined || value === null ? '' : value);
  return allowed.indexOf(text) >= 0 ? text : fallback;
}

// 配置字符串里的 \n、\t、\s 与界面提示一致：\n 换行、\t 制表符、\s 空格。
function unescapeText(value) {
  return String(value)
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\s/g, ' ');
}

function textLines(value) {
  if (Array.isArray(value)) return value.map(item => String(item)).filter(item => item.length > 0);
  if (typeof value !== 'string' || value.trim() === '') return [];
  return value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

function parseDelimiters(value) {
  const lines = textLines(value);
  const result = [];
  for (const line of lines) {
    const character = unescapeText(line);
    if (character !== '') result.push(character);
  }
  return result.length ? result : DEFAULT_CHARS.slice();
}

function parseItems(value) {
  return textLines(value).map(unescapeText);
}

// 每行一条「查找=>替换」，替换可以留空表示删除。
function parseRules(value) {
  const rules = [];
  const warnings = [];
  const lines = Array.isArray(value)
    ? value.map(item => String(item))
    : (typeof value === 'string' ? value.split(/\r?\n/) : []);
  for (const line of lines) {
    const source = line.trim();
    if (!source) continue;
    const at = source.indexOf('=>');
    if (at < 0) {
      warnings.push('替换规则缺少 "=>"，已跳过：' + source.slice(0, 40));
      continue;
    }
    const find = unescapeText(source.slice(0, at).trim());
    const replace = unescapeText(source.slice(at + 2).trim());
    if (!find) {
      warnings.push('替换规则的查找文本为空，已跳过');
      continue;
    }
    rules.push({find, replace});
  }
  return {rules, warnings};
}

function delayFromSpeed(speed) {
  if (speed === '快速') {
    return {strategy: 'fixed', fixed: 0.3, base: 0.5, factor: 0.1, logBase: 0.5, logFactor: 0.8,
      randomMin: 1, randomMax: 3};
  }
  if (speed === '慢速') {
    return {strategy: 'fixed', fixed: 2.5, base: 0.5, factor: 0.1, logBase: 0.5, logFactor: 0.8,
      randomMin: 1, randomMax: 3};
  }
  return {strategy: 'linear', fixed: 1.5, base: 0.5, factor: 0.1, logBase: 0.5, logFactor: 0.8,
    randomMin: 1, randomMax: 3};
}

function delayFromPro(raw) {
  return {
    strategy: enumValue(pick(raw, 'pro_delay_strategy', 'linear'), DELAY_STRATEGIES, 'linear'),
    base: floatValue(pick(raw, 'pro_linear_base', 0.5), 0.5, 0, 600),
    factor: floatValue(pick(raw, 'pro_linear_factor', 0.1), 0.1, 0, 2),
    logBase: floatValue(pick(raw, 'pro_log_base', 0.5), 0.5, 0, 600),
    logFactor: floatValue(pick(raw, 'pro_log_factor', 0.8), 0.8, 0, 5),
    randomMin: floatValue(pick(raw, 'pro_random_min', 1), 1, 0, 600),
    randomMax: floatValue(pick(raw, 'pro_random_max', 3), 3, 0, 600),
    fixed: floatValue(pick(raw, 'pro_fixed_delay', 1.5), 1.5, 0, 600)
  };
}

function readConfig(raw) {
  const warnings = [];
  const mode = enumValue(pick(raw, 'config_mode', '简易模式'), MODES, '简易模式');
  const config = {
    mode,
    enabled: true,
    split: {smart: true, source: 'chars', chars: DEFAULT_CHARS.slice(), regex: DEFAULT_REGEX},
    noSplitAround: [],
    maxSegments: 7,
    balanced: true,
    minSegmentLength: 10,
    ratioMin: 0.4,
    ratioMax: 0.9,
    trimBlank: true,
    cleanBefore: {items: [], regex: ''},
    cleanAfter: {items: [], regex: ''},
    replaceRules: [],
    reverseReplace: false,
    stopOnInterrupt: false,
    minLength: 0,
    maxLength: 0,
    delay: delayFromSpeed('自然'),
    warnings
  };

  if (mode === '简易模式') {
    config.enabled = boolValue(pick(raw, 'simple_enable', true), true);
    config.maxSegments = intValue(pick(raw, 'simple_max_segments', 5), 5, 1, HARD_MAX_SEGMENTS);
    config.minSegmentLength = 8;
    config.delay = delayFromSpeed(enumValue(pick(raw, 'simple_speed', '自然'), SPEEDS, '自然'));
    config.cleanBefore.items = parseItems(pick(raw, 'simple_remove_texts', ''));
  } else if (mode === '进阶模式') {
    config.split.chars = parseDelimiters(pick(raw, 'adv_split_chars',
      '。\n？\n！\n?\n!\n；\n;\n\\n'));
    config.noSplitAround = parseItems(pick(raw, 'adv_no_split_around', ''));
    config.maxSegments = intValue(pick(raw, 'adv_max_segments', 7), 7, 1, HARD_MAX_SEGMENTS);
    config.balanced = boolValue(pick(raw, 'adv_balanced', true), true);
    config.minSegmentLength = intValue(pick(raw, 'adv_min_segment_length', 10), 10, 0, 200);
    config.trimBlank = boolValue(pick(raw, 'adv_trim_blank', true), true);
    config.cleanBefore.items = parseItems(pick(raw, 'adv_clean_before', ''));
    config.cleanAfter.items = parseItems(pick(raw, 'adv_clean_after', ''));
    config.reverseReplace = boolValue(pick(raw, 'adv_reverse_replace', false), false);
    config.stopOnInterrupt = boolValue(pick(raw, 'adv_stop_on_interrupt', false), false);
    config.minLength = intValue(pick(raw, 'adv_min_length', 0), 0, 0, 16000);
    config.maxLength = intValue(pick(raw, 'adv_max_length', 0), 0, 0, 16000);
    config.delay = delayFromSpeed(enumValue(pick(raw, 'adv_speed', '自然'), SPEEDS, '自然'));
  } else {
    const regex = String(pick(raw, 'pro_split_regex', DEFAULT_REGEX)).trim();
    config.split = {
      smart: boolValue(pick(raw, 'pro_smart_split', true), true),
      source: 'regex',
      chars: DEFAULT_CHARS.slice(),
      regex: regex === '' ? DEFAULT_REGEX : regex
    };
    config.noSplitAround = parseItems(pick(raw, 'pro_no_split_around', ''));
    config.maxSegments = intValue(pick(raw, 'pro_max_segments', 7), 7, 1, HARD_MAX_SEGMENTS);
    config.balanced = boolValue(pick(raw, 'pro_balanced', true), true);
    config.minSegmentLength = intValue(pick(raw, 'pro_min_segment_length', 10), 10, 0, 200);
    config.ratioMin = floatValue(pick(raw, 'pro_ratio_min', 0.4), 0.4, 0.1, 1);
    config.ratioMax = floatValue(pick(raw, 'pro_ratio_max', 0.9), 0.9, 0.1, 1);
    if (config.ratioMin > config.ratioMax) {
      const swap = config.ratioMin;
      config.ratioMin = config.ratioMax;
      config.ratioMax = swap;
    }
    config.trimBlank = boolValue(pick(raw, 'pro_trim_blank', true), true);
    config.cleanBefore.regex = String(pick(raw, 'pro_clean_before_regex', ''));
    config.cleanAfter.regex = String(pick(raw, 'pro_clean_after_regex', ''));
    config.reverseReplace = boolValue(pick(raw, 'pro_reverse_replace', false), false);
    config.stopOnInterrupt = boolValue(pick(raw, 'pro_stop_on_interrupt', false), false);
    config.minLength = intValue(pick(raw, 'pro_min_length', 0), 0, 0, 16000);
    config.maxLength = intValue(pick(raw, 'pro_max_length', 0), 0, 0, 16000);
    config.delay = delayFromPro(raw);
  }

  const rulesKey = mode === '专业模式' ? 'pro_replace_rules'
    : (mode === '进阶模式' ? 'adv_replace_rules' : '');
  if (rulesKey) {
    const parsed = parseRules(pick(raw, rulesKey, ''));
    config.replaceRules = parsed.rules;
    for (const warning of parsed.warnings) warnings.push(warning);
  }

  return config;
}

function delayLabel(delay) {
  const config = delay || {};
  if (config.strategy === 'fixed') return '固定 ' + Number(config.fixed).toFixed(1) + ' 秒';
  if (config.strategy === 'random') {
    const min = Math.min(config.randomMin, config.randomMax);
    const max = Math.max(config.randomMin, config.randomMax);
    return '随机 ' + min.toFixed(1) + '～' + max.toFixed(1) + ' 秒';
  }
  if (config.strategy === 'log') return '对数节奏';
  return '自然节奏';
}

function describeConfig(config) {
  const parts = [config.mode, '最多 ' + config.maxSegments + ' 段', delayLabel(config.delay)];
  parts.push(config.split.source === 'regex' ? '正则断句' : '符号断句');
  if (config.minLength > 0) parts.push('最短 ' + config.minLength + ' 字');
  if (config.maxLength > 0) parts.push('最长 ' + config.maxLength + ' 字');
  if (config.cleanBefore.items.length || config.cleanAfter.items.length) parts.push('清理文本');
  if (config.cleanBefore.regex || config.cleanAfter.regex) parts.push('清理正则');
  if (config.replaceRules.length) parts.push('替换 ' + config.replaceRules.length + ' 条');
  if (config.stopOnInterrupt) parts.push('打断保护');
  if (config.reverseReplace) parts.push('反向替换');
  return parts.join(' · ');
}

module.exports = {
  MODES,
  SPEEDS,
  DELAY_STRATEGIES,
  DEFAULT_CHARS,
  DEFAULT_REGEX,
  HARD_MAX_SEGMENTS,
  readConfig,
  describeConfig,
  parseRules,
  parseItems,
  parseDelimiters,
  unescapeText
};

