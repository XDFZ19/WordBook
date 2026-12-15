'use strict';
/*
 * wordlogic.js —— WordBook 核心纯逻辑模块
 *
 * 设计目标：把「与界面无关、可独立验证」的规则全部集中在此，
 * 既在浏览器里被 app.js 调用，也可以被 Node.js 直接 require，
 * 从而用 tests/run-tests.mjs 做自动化测试。
 *
 * 涉及的课程知识：
 *  - 数据建模：每个单词一个对象，words 用哈希表（对象）存，order 数组保序
 *  - 查找与排序：学习队列按「正确次数-错误次数」升序排序
 *  - 调度：间隔重复（错词 10 分钟、答对按 2^n 天指数退避）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WordLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 24 * 60 * 60 * 1000;
  const MIN = 60 * 1000;

  /* ---- 常见虚词停用词表：解析文章时自动过滤 ---- */
  const STOP = new Set(('a an the and or but nor so yet if then than that this these those i you he she it we they me him her us them my your his its our their am is are was were be been being have has had do does did doing done will would shall should can could may might must of to in on at for with by from as into over under about above below between through during before after up down out off again once here there when where why how all any both each few more most other some such no not only own same too very just because until while who whom whose what which').split(' '));

  /* ---- 常见不规则动词 → 原形（查词典时用原形取释义） ---- */
  const IRREGULAR_BASE = {
    made: 'make', lost: 'lose', sold: 'sell', told: 'tell', held: 'hold', spent: 'spend',
    sent: 'send', meant: 'mean', built: 'build', felt: 'feel', kept: 'keep', left: 'leave',
    met: 'meet', bought: 'buy', brought: 'bring', caught: 'catch', taught: 'teach', fought: 'fight',
    thought: 'think', sought: 'seek', found: 'find', stood: 'stand', understood: 'understand',
    heard: 'hear', said: 'say', paid: 'pay', laid: 'lay', ran: 'run', sang: 'sing', rang: 'ring',
    swam: 'swim', began: 'begin', drank: 'drink', saw: 'see', went: 'go', came: 'come', took: 'take',
    wore: 'wear', spoke: 'speak', broke: 'break', chose: 'choose', drove: 'drive', rode: 'ride',
    wrote: 'write', rose: 'rise', grew: 'grow', knew: 'know', threw: 'throw', flew: 'fly', drew: 'draw',
    ate: 'eat', fell: 'fall', gave: 'give', became: 'become', got: 'get', won: 'win', sat: 'sit',
    hit: 'hit', cut: 'cut', put: 'put', let: 'let', set: 'set', read: 'read',
  };

  /*
   * parseWords(text)：从任意英文文本中提取单词。
   * 规则：字母开头，含连字符/撇号；小写化；去掉所有格 's 与首尾连字符；
   *       长度 <2 丢弃；命中停用词丢弃；Map 保序去重。
   * 复杂度：O(n)，n 为文本长度（单次正则扫描）。
   */
  function parseWords(text) {
    const map = new Map();
    const re = /[A-Za-z][A-Za-z\-']*/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      let w = m[0].toLowerCase();
      w = w.replace(/'s$/, '').replace(/^-+|-+$/g, '');
      if (w.length < 2) continue;
      if (STOP.has(w)) continue;
      map.set(w, true);
    }
    return Array.from(map.keys());
  }

  /* ---- 单词记录 ---- */
  function createWord(w, extra) {
    return Object.assign({
      w,
      phonetic: '', audio: '', pos: '', cn: '', def: '', example: '',
      status: 'new', correct: 0, wrong: 0, due: 0, tier: 0,
    }, extra || {});
  }

  /* 导入内置词库条目 [词, 音标, 释义, 难度档]：新词建档，已有词只补缺字段 */
  function fillWord(state, item) {
    const w = item[0], ph = item[1] || '', cn = item[2] || '', tier = item[3] || 0;
    const existing = state.words[w];
    if (existing) {
      if (ph && !existing.phonetic) existing.phonetic = ph;
      if (cn && !existing.cn) existing.cn = cn;
      if (tier && !existing.tier) existing.tier = tier;
      return 'filled';
    }
    state.words[w] = createWord(w, { phonetic: ph, cn, tier });
    state.order.push(w);
    return 'added';
  }

  /*
   * judgeWord(wd, known, now)：一次判词后更新学习状态。
   * 答对：correct+1；累计 3 次 → mastered；否则 due = now + 2^min(correct,8) 天。
   * 答错：wrong+1、correct 不降到 0 以下；due = now + 10 分钟。
   * （修复：学习队列排序权重改为 correct-wrong，避免“错过多次的词”混在
   *   新词堆里被淹没——答错也会让词更靠前，而不是只看正确次数。）
   */
  function judgeWord(wd, known, now) {
    const t = now == null ? Date.now() : now;
    if (known) {
      wd.correct = (wd.correct || 0) + 1;
      if (wd.correct >= 3) { wd.status = 'mastered'; wd.due = 0; }
      else { wd.status = 'learning'; wd.due = t + DAY * Math.pow(2, Math.min(wd.correct, 8)); }
    } else {
      wd.wrong = (wd.wrong || 0) + 1;
      wd.correct = Math.max((wd.correct || 0) - 1, 0);
      wd.status = 'learning';
      wd.due = t + 10 * MIN;
    }
    return wd;
  }

  function markMastered(wd) {
    wd.status = 'mastered';
    wd.correct = Math.max(wd.correct || 0, 3);
    wd.due = 0;
    return wd;
  }
  function unmarkMastered(wd) {
    wd.status = wd.correct > 0 ? 'learning' : 'new';
    wd.due = 0;
    return wd;
  }

  /* ---- 状态判定与统计 ---- */
  function meaningful(wd) { return wd && (wd.cn || wd.def); }
  function statusOf(wd) { return meaningful(wd) ? wd.status : 'empty'; }
  const STATUS_LABEL = { new: '新词', learning: '学习中', mastered: '已掌握', empty: '暂无释义' };
  function statusLabel(s) { return STATUS_LABEL[s] || s; }

  function wordsInOrder(state) {
    return state.order.map(w => state.words[w]).filter(Boolean);
  }
  function counts(state, now) {
    const ws = wordsInOrder(state);
    const t = now == null ? Date.now() : now;
    return {
      total: ws.length,
      mastered: ws.filter(x => x.status === 'mastered').length,
      due: ws.filter(x => x.status !== 'mastered' && x.due && x.due <= t).length,
    };
  }

  /*
   * 学习队列：未掌握词，按「掌握程度」升序。
   * 权重 = correct - wrong：错得越多越靠前（需要更多复习），
   * 答对次数多、接近掌握的排后面。稳定排序保证同权词保持导入顺序。
   */
  function learnQueue(state) {
    return wordsInOrder(state)
      .filter(wd => wd.status !== 'mastered')
      .map((wd, i) => [wd, i])
      .sort((a, b) => ((a[0].correct || 0) - (a[0].wrong || 0)) - ((b[0].correct || 0) - (b[0].wrong || 0)) || a[1] - b[1])
      .map(x => x[0]);
  }

  /* 复习队列：未掌握且 due 已到期的词，按到期时间升序 */
  function reviewQueue(state, now) {
    const t = now == null ? Date.now() : now;
    return wordsInOrder(state)
      .filter(wd => wd.status !== 'mastered' && wd.due && wd.due <= t)
      .sort((a, b) => (a.due || 0) - (b.due || 0));
  }

  /* 音标格式化：无定界符时补斜杠 */
  function fmtPhonetic(ph) {
    if (!ph) return '';
    const p = String(ph).trim();
    if (!p) return '';
    if (p.startsWith('/') || p.startsWith('[')) return p;
    return '/' + p + '/';
  }

  return {
    DAY, MIN, STOP, IRREGULAR_BASE,
    parseWords, createWord, fillWord,
    judgeWord, markMastered, unmarkMastered,
    meaningful, statusOf, statusLabel, wordsInOrder, counts,
    learnQueue, reviewQueue, fmtPhonetic,
  };
});
