import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WL = require('../src/wordlogic.js');

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0, failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ✔ ' + name); }
  else { failed++; failures.push(name + (detail ? '  ← ' + detail : '')); console.log('  ✘ ' + name + (detail ? '  ← ' + detail : '')); }
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

/* ---------- 1. parseWords：文本解析 ---------- */
console.log('\n[1] parseWords 文本解析');
{
  // 大小写、重复、标点
  check('大小写归一与去重', same(WL.parseWords('Apple apple APPLE'), ['apple']));
  check('基本提取', same(WL.parseWords('The city has made great progress in reducing air pollution.'), ['city', 'made', 'great', 'progress', 'reducing', 'air', 'pollution']));
  // 停用词过滤：the/has/in 被过滤
  check('停用词过滤', same(WL.parseWords('the has in of to a an and'), []));
  // 撇号：所有格
  check('所有格 ’s 去除', same(WL.parseWords("Tom's idea"), ['tom', 'idea']));
  // 连字符：保留词内连字符，去除首尾连字符
  check('词内连字符保留', same(WL.parseWords('well-known self-made'), ['well-known', 'self-made']));
  check('首尾连字符去除', same(WL.parseWords('-word-'), ['word']));
  // 长度 <2 丢弃
  check('单字母丢弃', same(WL.parseWords('I a x y go'), ['go']));
  // 数字不参与
  check('数字不参与', same(WL.parseWords('2024 version 3rd'), ['version', 'rd']));
  // 空输入
  check('空输入返回空', same(WL.parseWords(''), []));
  check('纯中文返回空', same(WL.parseWords('今天天气很好，没有英文'), []));
  // 不规则动词映射表存在
  check('不规则动词表 went→go', WL.IRREGULAR_BASE.went === 'go' && WL.IRREGULAR_BASE.read === 'read');
}

/* ---------- 2. judgeWord：间隔重复调度 ---------- */
console.log('\n[2] judgeWord 判词与调度');
{
  const T0 = 1700000000000;
  const mk = () => WL.createWord('test');
  // 答对 1 次：learning，2^1=2 天后到期
  let w = mk(); WL.judgeWord(w, true, T0);
  check('答对1次→learning、2天后到期', w.status === 'learning' && w.due === T0 + 2 * WL.DAY && w.correct === 1);
  // 连续答对 3 次：掌握
  w = mk(); WL.judgeWord(w, true, T0); WL.judgeWord(w, true, T0); WL.judgeWord(w, true, T0);
  check('答对3次→mastered', w.status === 'mastered' && w.due === 0);
  // 指数退避：第 2 次答对 due=4 天
  w = mk(); for (let i = 0; i < 2; i++) WL.judgeWord(w, true, T0);
  check('第2次答对 due=4天', w.due === T0 + 4 * WL.DAY);
  // mastered 后重复答对保持 mastered、due=0
  w = mk(); for (let i = 0; i < 3; i++) WL.judgeWord(w, true, T0);
  WL.judgeWord(w, true, T0);
  check('mastered 后重复答对保持 mastered', w.status === 'mastered' && w.due === 0 && w.correct === 4);
  // 答错：10 分钟后重现
  w = mk(); WL.judgeWord(w, false, T0);
  check('答错→learning、10分钟后到期', w.status === 'learning' && w.due === T0 + 10 * WL.MIN && w.wrong === 1);
  // 答错扣减 correct 但不低于 0
  w = mk(); WL.judgeWord(w, true, T0); WL.judgeWord(w, false, T0);
  check('答对后答错：correct 回 0', w.correct === 0 && w.wrong === 1);
}

/* ---------- 3. 队列排序（修复验证） ---------- */
console.log('\n[3] 学习/复习队列排序');
{
  const T0 = 1700000000000;
  const state = { words: {}, order: [] };
  const add = (w, extra) => { state.words[w] = WL.createWord(w, extra); state.order.push(w); };
  // A 答对 2 次（correct=2）；B 新词（0）；C 答错 1 次（-1 权重）→ C 应排最前
  add('alpha'); add('bravo'); add('charlie');
  WL.judgeWord(state.words.alpha, true, T0); WL.judgeWord(state.words.alpha, true, T0);
  WL.judgeWord(state.words.charlie, false, T0);
  const q = WL.learnQueue(state).map(w => w.w);
  check('答错词排最前（修复 wrong 权重）', same(q, ['charlie', 'bravo', 'alpha']), 'got ' + JSON.stringify(q));
  // 稳定排序：同权词保持导入顺序
  add('delta'); const q2 = WL.learnQueue(state).map(w => w.w);
  check('同权词保持导入顺序', q2[0] === 'charlie' && q2[1] === 'bravo' && q2[2] === 'delta');
  // 掌握词不进学习队列
  WL.markMastered(state.words.alpha);
  check('mastered 不进学习队列', !WL.learnQueue(state).includes(state.words.alpha));
  // 复习队列：只含到期词，按 due 升序
  const s2 = { words: {}, order: [] };
  const add2 = (w, due) => { s2.words[w] = WL.createWord(w, { status: 'learning', due }); s2.order.push(w); };
  add2('due-tomorrow', T0 + WL.DAY); add2('due-now', T0); add2('due-later', T0 + 3600000);
  const rq = WL.reviewQueue(s2, T0 + 2 * 3600000).map(w => w.w);
  check('复习队列只含到期且按 due 升序', same(rq, ['due-now', 'due-later']), 'got ' + JSON.stringify(rq));
}

/* ---------- 4. 统计 ---------- */
console.log('\n[4] 统计');
{
  const state = { words: {}, order: [] };
  const add = (w, extra) => { state.words[w] = WL.createWord(w, extra); state.order.push(w); };
  add('a', { status: 'mastered' });
  add('b', { status: 'learning', due: 1700000000000 });
  add('c', { status: 'learning', due: 1900000000000 });
  const c = WL.counts(state, 1800000000000);
  check('total/mastered/due 统计', c.total === 3 && c.mastered === 1 && c.due === 1);
  check('statusLabel 映射', WL.statusLabel('new') === '新词' && WL.statusLabel('empty') === '暂无释义');
  check('fmtPhonetic 补斜杠', WL.fmtPhonetic('hɛləʊ') === '/hɛləʊ/' && WL.fmtPhonetic('/hɛləʊ/') === '/hɛləʊ/' && WL.fmtPhonetic('') === '');
}

/* ---------- 5. 词库数据完整性 ---------- */
console.log('\n[5] 内置词库数据校验');
{
  const cet = JSON.parse(readFileSync(join(here, '..', 'data', 'cet46.json'), 'utf8'));
  const ielts = JSON.parse(readFileSync(join(here, '..', 'data', 'ielts.json'), 'utf8'));
  const gram = JSON.parse(readFileSync(join(here, '..', 'data', 'grammar.json'), 'utf8'));
  // cet46 为 [词,音标,释义] 三字段（无难度档，全量导入）；ielts 为四字段含难度 1-4
  const okCet = r => Array.isArray(r) && r.length >= 3 && typeof r[0] === 'string' && r[0].length > 0 && typeof r[1] === 'string' && typeof r[2] === 'string';
  const okRow = (r, n) => Array.isArray(r) && r.length >= 4 && typeof r[0] === 'string' && r[0].length > 0 && typeof r[3] === 'number' && r[3] >= 1 && r[3] <= 4;
  check('cet46 条目格式 [词,音标,释义]', cet.length > 0 && cet.every(r => okCet(r)));
  check('ielts 条目格式与难度档位', ielts.length > 0 && ielts.every(r => okRow(r)));
  check('grammar 题目格式 {t,q,o,a,e}', gram.length > 0 && gram.every(g => typeof g.q === 'string' && Array.isArray(g.o) && g.o.length === 4 && g.a >= 0 && g.a < 4 && typeof g.e === 'string'));
  // 词库合并去重：fillWord 幂等
  const st = { words: {}, order: [] };
  WL.fillWord(st, ['apple', '/æpl/', '苹果', 1]);
  WL.fillWord(st, ['apple', '', '苹果', 0]);
  check('fillWord 去重且不覆盖', st.order.length === 1 && st.words.apple.phonetic === '/æpl/');
  check('词库规模', cet.length >= 3000 && ielts.length >= 3000, `cet=${cet.length} ielts=${ielts.length} gram=${gram.length}`);
}

/* ---------- 汇总 ---------- */
console.log('\n================ 结果 ================');
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
if (failures.length) {
  console.log('失败明细：');
  failures.forEach(f => console.log('  ✘ ' + f));
  process.exit(1);
} else {
  console.log('全部测试通过 ✔');
}
