'use strict';

/* 核心纯逻辑（解析/判词/队列/统计）由 src/wordlogic.js 提供，见 README「模块划分」 */
const WL = window.WordLogic;

/* ================= 基础工具 ================= */
const $ = s => document.querySelector(s);
const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
let demoMode = false;   // 演示模式（?demo=1 / #demo-）：不联网抓图，保证离线可复现

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2600);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchTimeout(url, ms = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function speak(word) {
  try {
    const u = new SpeechSynthesisUtterance(word);
    u.lang = 'en-US';
    u.rate = 0.9;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch (e) { /* ignore */ }
}
let audioEl = null;
function playAudio(url, word) {
  if (url && /^https?:/i.test(url)) {
    if (!audioEl) audioEl = new Audio();
    audioEl.src = url;
    audioEl.play().catch(() => speak(word));
    return;
  }
  speak(word);
}

/* ================= 状态与持久化 ================= */
const STATE_KEY = 'wb_state_v1';
const CACHE_KEY = 'wb_wcache_v1';

function lsGet(k, fb) {
  try {
    const v = localStorage.getItem(k);
    return v ? JSON.parse(v) : fb;
  } catch (e) { return fb; }
}
let state = lsGet(STATE_KEY, null);
if (!state || typeof state !== 'object' || !state.words || !Array.isArray(state.order)) {
  state = { words: {}, order: [] };
}
let cache = lsGet(CACHE_KEY, {}) || {};

function saveState() {
  try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); }
  catch (e) { toast('保存失败：' + e.message); }
}
function saveCache() {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 1500) {
      cache = {}; // 超出容量则重置释义缓存
      keys.slice(-400).forEach(k => { cache[k] = {}; });
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (e) { cache = {}; }
}
function fmtPhonetic(ph) { return WL.fmtPhonetic(ph); }
function getWord(w) { return state.words[w]; }
function wordsInOrder() { return WL.wordsInOrder(state); }
function counts() { return WL.counts(state); }
function renderStats() {
  const c = counts();
  $('#st-total').textContent = c.total;
  $('#st-mastered').textContent = c.mastered;
  $('#st-due').textContent = c.due;
  $('#st-bar').style.width = c.total ? Math.round(c.mastered / c.total * 100) + '%' : '0%';
}

/* ================= 单词解析 ================= */
/* 提取规则与停用词表见 src/wordlogic.js 的 parseWords，此处仅做接口绑定 */
function parseWords(text) { return WL.parseWords(text); }

/* ================= 词典查询（含中文翻译，多源回退，本地缓存） ================= */
const IRREGULAR_BASE = WL.IRREGULAR_BASE;

async function fetchEntry(w) {
  try {
    const r = await fetchTimeout('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(w));
    if (r.ok) return (await r.json())[0];
  } catch (e) { /* ignore */ }
  return null;
}

async function lookup(word) {
  const c = cache[word];
  if (c && c.at && Date.now() - c.at < 30 * DAY) return c;

  const out = { w: word, phonetic: '', audio: '', pos: '', cn: '', def: '', example: '', at: Date.now() };
  const base = IRREGULAR_BASE[word];

  // 1) 英英词典：音标从原词取；不规则动词的释义/例句改查原形
  const wordEntry = await fetchEntry(word);
  if (wordEntry) {
    out.phonetic = wordEntry.phonetic || (wordEntry.phonetics || []).find(p => p.text && /[^\d]/.test(p.text))?.text || '';
    const audio = (wordEntry.phonetics || []).find(p => p.audio && /^https?:/i.test(p.audio));
    out.audio = audio ? audio.audio : '';
  }
  let defEntry = wordEntry;
  if (base && base !== word) {
    const baseEntry = await fetchEntry(base);
    if (baseEntry) defEntry = baseEntry;
  }
  if (defEntry) {
    const meanings = defEntry.meanings || [];
    const allDefs = meanings.flatMap(m => (m.definitions || []).map(x => ({ pos: m.partOfSpeech, def: x.definition, ex: x.example })));
    let mainDef;
    if (base && defEntry !== wordEntry) {
      mainDef = allDefs.find(x => x.def && x.pos === 'verb') || allDefs.find(x => x.def) || {};
    } else {
      const isInflected = /(ing|ed|s)$/.test(word);
      mainDef = allDefs.find(x => x.def && (!isInflected || x.pos === 'verb' || x.pos === 'adjective')) || allDefs.find(x => x.def) || {};
    }
    out.pos = mainDef.pos || meanings[0]?.partOfSpeech || '';
    out.def = mainDef.def || '';
    out.example = (allDefs.find(x => x.ex) || {}).ex || '';
  }

  // 2) 释义回退：datamuse
  if (!out.def) {
    try {
      const r = await fetchTimeout('https://api.datamuse.com/words?sp=' + encodeURIComponent(base || word) + '&md=d&max=1');
      if (r.ok) {
        const a = await r.json();
        const defs = (a[0] && a[0].defs) || [];
        if (defs.length) {
          const first = defs[0].split('\t');
          out.pos = first[0] || out.pos;
          out.def = first[1] || '';
        }
      }
    } catch (e) { /* ignore */ }
  }

  // 3) 中文翻译：优先翻译原形词义
  const src = base ? (out.pos ? base + ' (' + out.pos + ')' : base) : (out.pos ? word + ' (' + out.pos + ')' : word);
  out.cn = await translateZh(src);

  out.ok = !!(out.cn || out.def);
  cache[word] = out;
  saveCache();
  return out;
}

async function translateZh(text) {
  const tries = [
    async () => {
      const r = await fetchTimeout('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) + '&langpair=en|zh-CN&de=' + encodeURIComponent('demo@demo.demo'));
      if (!r.ok) throw new Error('mymemory ' + r.status);
      const j = await r.json();
      if (j && j.responseStatus && Number(j.responseStatus) === 429) throw new Error('quota');
      const t = j && j.responseData && j.responseData.translatedText || '';
      return t;
    },
    async () => {
      const r = await fetchTimeout('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' + encodeURIComponent(text), 8000);
      if (!r.ok) throw new Error('gtx ' + r.status);
      const j = await r.json();
      const t = (j && j[0] || []).map(x => x[0]).join('');
      return t;
    },
  ];
  for (const fn of tries) {
    try {
      const t = (await fn()).trim();
      if (t && t.toLowerCase() !== text.toLowerCase()) return t;
    } catch (e) { /* 下一个来源 */ }
    await sleep(300);
  }
  return '';
}

/* ================= 单词配图（SkyEng 图库） ================= */
let imgCache = {};
try { imgCache = JSON.parse(localStorage.getItem('wb_imgcache_v1') || '{}'); } catch (e) { imgCache = {}; }
const imgInFlight = new Set();

function saveImgCache() {
  try { localStorage.setItem('wb_imgcache_v1', JSON.stringify(imgCache)); } catch (e) { /* 超限时放弃 */ }
}

function imgVariants(w) {
  const v = [];
  const add = x => { if (x && !v.includes(x)) v.push(x); };
  add(w);
  add(IRREGULAR_BASE[w]);
  if (w.endsWith('ies') && w.length > 5) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ing') && w.length > 6) { const b = w.slice(0, -3); add(b); add(b + 'e'); }
  if (w.endsWith('ed') && w.length > 5) { const b = w.slice(0, -2); add(b); add(b + 'e'); }
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && w.length > 5) add(w.slice(0, -1));
  return v.slice(0, 4);
}

async function fetchImg(word) {
  const hit = imgCache[word];
  if (hit) {
    if (hit.u) return hit.u;
    if (Date.now() - hit.at < 7 * DAY) return '';
  }
  if (imgInFlight.has(word)) return '';
  imgInFlight.add(word);
  try {
    for (const q of imgVariants(word)) {
      try {
        const r = await fetchTimeout('https://dictionary.skyeng.ru/api/public/v1/words/search?search=' + encodeURIComponent(q), 8000);
        if (!r.ok) continue;
        const arr = await r.json();
        if (!Array.isArray(arr) || !arr.length) continue;
        const entry = arr.find(x => x && Array.isArray(x.meanings) && x.meanings.some(m => m.imageUrl)) || arr[0];
        const m = entry && entry.meanings ? entry.meanings.find(x => x.imageUrl) : null;
        if (m && m.imageUrl) {
          let u = m.imageUrl;
          if (u.startsWith('//')) u = 'https:' + u;
          if (/^https?:/i.test(u)) {
            imgCache[word] = { u, at: Date.now() };
            saveImgCache();
            return u;
          }
        }
      } catch (e) { /* 换下一个词形 */ }
    }
    imgCache[word] = { u: '', at: Date.now() };
    saveImgCache();
  } finally {
    imgInFlight.delete(word);
  }
  return '';
}

async function ensureImages(words, onImg) {
  let i = 0;
  const todo = words.slice(0, 12).filter(wd => !wd.img);
  const worker = async () => {
    while (i < todo.length) {
      const wd = todo[i++];
      const u = await fetchImg(wd.w);
      if (u && !wd.img) {
        wd.img = u;
        saveState();
        if (onImg) onImg(wd.w);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

function putImg(box, url) {
  if (!box || !url || box.querySelector('img')) return;
  const im = document.createElement('img');
  im.src = url;
  im.alt = '';
  im.addEventListener('error', () => im.remove());
  box.appendChild(im);
}

/* 受限速的批量查询 */
async function enrich(words, onProgress) {
  let done = 0;
  const total = words.length;
  onProgress && onProgress(done, total);
  const queue = words.slice();
  const worker = async () => {
    while (queue.length) {
      const w = queue.shift();
      try {
        const hit = await lookupCached(w);
        if (getWord(w)) Object.assign(getWord(w), hit);
      } catch (e) { /* 单个词失败不影响整体 */ }
      done++;
      onProgress && onProgress(done, total);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
async function lookupCached(w) {
  const c = cache[w];
  if (c && c.at && Date.now() - c.at < 30 * DAY) return c;
  const r = await lookup(w);
  return r;
}

/* ================= 视图切换 ================= */
const VIEWS = ['import', 'list', 'learn', 'test', 'review'];
function showView(name) {
  VIEWS.forEach(v => {
    const sec = $('#view-' + v);
    sec.classList.toggle('active', v === name);
  });
  document.querySelectorAll('.tabs button').forEach(b => {
    b.classList.toggle('active', b.dataset.view === name);
  });
  renderStats();
}

/* ================= 导入 ================= */
let pending = [];

function renderExtract() {
  const box = $('#extract-box');
  const list = $('#extract-list');
  box.hidden = pending.length === 0;
  if (!pending.length) return;
  $('#ex-count').textContent = '（' + pending.length + ' 个）';
  list.textContent = '';
  pending.forEach((w, i) => {
    const chip = h('span', 'chip');
    if (state.words[w]) chip.classList.add('exist');
    chip.appendChild(document.createTextNode(w));
    const x = h('button', null, '×');
    x.type = 'button';
    x.addEventListener('click', () => {
      pending.splice(pending.indexOf(w), 1);
      renderExtract();
    });
    chip.appendChild(x);
    list.appendChild(chip);
  });
}

$('#seg-text').addEventListener('click', () => {
  $('#seg-text').classList.add('active');
  $('#seg-ocr').classList.remove('active');
  $('#pane-text').hidden = false;
  $('#pane-ocr').hidden = true;
});
$('#seg-ocr').addEventListener('click', () => {
  $('#seg-ocr').classList.add('active');
  $('#seg-text').classList.remove('active');
  $('#pane-ocr').hidden = false;
  $('#pane-text').hidden = true;
});

$('#btn-parse').addEventListener('click', () => {
  const text = $('#text-input').value.trim();
  if (!text) { toast('请先输入或粘贴英文内容'); return; }
  const found = parseWords(text);
  if (!found.length) { toast('未识别到英文单词'); return; }
  const fresh = found.filter(w => !state.words[w]);
  pending = fresh.length ? fresh : found;
  renderExtract();
  toast(fresh.length ? '解析出 ' + found.length + ' 个单词，其中 ' + fresh.length + ' 个新词' : '解析出的单词均已存在');
});

const SAMPLES = 'environment pollution ozone emission mitigate sustainable ecosystem renewable carbon neutral climate biodiversity conservation sediment fertilizer nitrogen agriculture transportation urbanization monitoring regulation accountability resilience pandemic vaccine inequality inflation negotiation collaboration innovation infrastructure democracy education technology medicine literature philosophy psychology economy physics chemistry biology mathematics history geography cultural heritage civilization agriculture irrigation irrigation agriculture';
$('#btn-sample').addEventListener('click', async () => {
  $('#text-input').value = SAMPLES;
  const found = parseWords(SAMPLES);
  pending = found.filter(w => !state.words[w]);
  renderExtract();
  toast('示例词组已载入');
});

$('#btn-clear-extract').addEventListener('click', () => { pending = []; renderExtract(); });

async function importPreset(btn, file, label, tier) {
  if (btn.disabled) return;
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = '导入中…';
  try {
    const r = await fetch(file, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const arr = await r.json();
    let added = 0, filled = 0;
    for (const item of arr) {
      const t = item[3] || 0;
      if (tier && t !== tier) continue;
      const w = item[0], ph = item[1] || '', cn = item[2] || '';
      const existing = state.words[w];
      if (existing) {
        if (ph && !existing.phonetic) { existing.phonetic = ph; filled++; }
        if (cn && !existing.cn) { existing.cn = cn; filled++; }
        if (t && !existing.tier) existing.tier = t;
      } else {
        state.words[w] = { w, phonetic: ph, audio: '', pos: '', cn, def: '', example: '', status: 'new', correct: 0, wrong: 0, due: 0, tier: t };
        state.order.push(w);
        added++;
      }
    }
    saveState();
    renderStats();
    toast(label + '导入完成：新增 ' + added + ' 词，补充释义 ' + filled + ' 词');
    setTimeout(() => showView('list'), 600);
  } catch (e) {
    toast('导入失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

$('#btn-cet-import').addEventListener('click', () => importPreset($('#btn-cet-import'), './data/cet46.json', '四六级词库', 0));

const TIER_NAMES = ['全部', '基础', '进阶', '高阶', '挑战'];
let ieltsTier = 0;

async function initIeltsTiers() {
  const box = $('#ielts-tiers');
  try {
    const arr = await (await fetch('./data/ielts.json', { cache: 'no-store' })).json();
    const counts = [0, 0, 0, 0];
    for (const it of arr) counts[it[3] - 1]++;
    const nOf = t => (t ? counts[t - 1] : arr.length);
    box.innerHTML = TIER_NAMES.map((name, t) =>
      '<button type="button" class="tier-chip' + (t === 0 ? ' active' : '') + '" data-tier="' + t + '">' + name + ' ' + nOf(t) + '</button>'
    ).join('');
    const sync = () => {
      $('#btn-ielts-import').textContent = ieltsTier ? '一键导入（' + TIER_NAMES[ieltsTier] + ' ' + nOf(ieltsTier) + ' 词）' : '一键导入';
      box.querySelectorAll('.tier-chip').forEach(c => c.classList.toggle('active', Number(c.dataset.tier) === ieltsTier));
    };
    box.querySelectorAll('.tier-chip').forEach(ch => ch.addEventListener('click', () => { ieltsTier = Number(ch.dataset.tier); sync(); }));
    sync();
  } catch (e) { box.innerHTML = ''; }
}
initIeltsTiers();

$('#btn-ielts-import').addEventListener('click', () => importPreset($('#btn-ielts-import'), './data/ielts.json', '雅思词库' + (ieltsTier ? '（' + TIER_NAMES[ieltsTier] + '）' : ''), ieltsTier));

$('#btn-add-words').addEventListener('click', async () => {
  if (!pending.length) { toast('没有待添加的单词'); return; }
  const words = pending.slice();
  const btn = $('#btn-add-words');
  btn.disabled = true;
  const orig = btn.textContent;
  try {
    for (const w of words) {
      if (!state.words[w]) {
        state.words[w] = { w, phonetic: '', audio: '', pos: '', cn: '', def: '', example: '', status: 'new', correct: 0, wrong: 0, due: 0 };
        state.order.push(w);
      }
    }
    saveState();
    renderStats();
    await enrich(words, (done, total) => {
      btn.textContent = '查询释义中 ' + done + '/' + total + '…';
    });
    saveState();
    pending = [];
    renderExtract();
    toast('已添加 ' + words.length + ' 个单词，共 ' + words.filter(w => getWord(w).cn || getWord(w).def).length + ' 个查询到释义');
    setTimeout(() => showView('list'), 600);
  } catch (e) {
    toast('出错了：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
});

/* ---- OCR ---- */
let tesseractPromise = null;
function loadTesseract() {
  if (!tesseractPromise) {
    tesseractPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
      s.onload = () => res(window.Tesseract);
      s.onerror = () => rej(new Error('识别组件下载失败，请检查网络'));
      document.head.appendChild(s);
    });
  }
  return tesseractPromise;
}

const dropzone = $('#dropzone');
dropzone.addEventListener('click', () => $('#ocr-file').click());
dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('over'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('over'));
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('over');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) runOcr(f);
});
$('#ocr-file').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (f) runOcr(f);
});

async function runOcr(file) {
  const st = $('#ocr-status');
  const txt = $('#ocr-status-text');
  const bar = $('#ocr-bar');
  st.hidden = false;
  txt.textContent = '加载识别组件中（首次使用需下载约十几 MB，请稍候）…';
  bar.style.width = '0%';
  try {
    const T = await loadTesseract();
    const worker = await T.createWorker('eng', 1, {
      logger: m => {
        if (m.status === 'recognizing text') {
          txt.textContent = '识别中 ' + Math.round(m.progress * 100) + '%…';
          bar.style.width = Math.round(m.progress * 100) + '%';
        }
      },
    });
    try {
      const { data } = await worker.recognize(file);
      const found = parseWords(data.text || '');
      if (!found.length) { toast('未在图片中识别到英文单词'); return; }
      pending = found;
      renderExtract();
      $('#pane-ocr').scrollIntoView({ behavior: 'smooth' });
      toast('识别到 ' + found.length + ' 个单词，请确认后添加到单词簿');
    } finally {
      await worker.terminate();
    }
  } catch (e) {
    toast('识别失败：' + e.message);
  } finally {
    st.hidden = true;
  }
}

/* ================= 单词列表 ================= */
const meaningful = wd => WL.meaningful(wd);
const statusOf = wd => WL.statusOf(wd);
const statusLabel = s => WL.statusLabel(s);

function renderList() {
  const q = $('#list-search').value.trim().toLowerCase();
  const f = $('#list-filter').value;
  const tbl = $('#list-table');
  tbl.textContent = '';
  const ws = wordsInOrder().filter(wd => {
    if (q && !wd.w.includes(q)) return false;
    const s = statusOf(wd);
    if (f !== 'all' && s !== f) return false;
    return true;
  });
  if (!ws.length) {
    tbl.appendChild(h('div', 'empty-tip', state.order.length ? '没有符合条件的单词' : '单词簿还是空的，先到「导入」页添加单词吧'));
    return;
  }
  ws.forEach(wd => {
    const row = h('div', 'lrow');
    row.appendChild(h('span', 'w', wd.w));
    row.appendChild(h('span', 'ph', fmtPhonetic(wd.phonetic)));
    const cn = h('span', 'cn', wd.cn || wd.def || '（暂无释义，可点击「补释义」）');
    row.appendChild(cn);
    const badge = h('span', 'badge ' + statusOf(wd), statusLabel(statusOf(wd)));
    row.appendChild(badge);
    const acts = h('span', 'acts');
    const speakBtn = h('button', 'icon-btn', '发音');
    speakBtn.type = 'button';
    speakBtn.addEventListener('click', () => playAudio(wd.audio, wd.w));
    const editBtn = h('button', 'icon-btn', '补释义');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => {
      const v = prompt('为 ' + wd.w + ' 补充中文释义（可留空删除）：', wd.cn) || '';
      if (v === null) return;
      wd.cn = v.trim();
      saveState();
      renderList();
    });
    const mkBtn = h('button', 'icon-btn', wd.status === 'mastered' ? '取消掌握' : '标掌握');
    mkBtn.type = 'button';
    mkBtn.addEventListener('click', () => {
      if (wd.status === 'mastered') unmarkMastered(wd); else markMastered(wd);
      renderList();
    });
    const delBtn = h('button', 'icon-btn', '删除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => {
      if (!confirm('删除单词 ' + wd.w + ' 及其学习记录？')) return;
      delete state.words[wd.w];
      state.order = state.order.filter(x => x !== wd.w);
      saveState();
      renderList();
      renderStats();
    });
    acts.append(speakBtn, editBtn, mkBtn);
    if (!wd.cn && !wd.def) {
      const reBtn = h('button', 'icon-btn', '重查');
      reBtn.type = 'button';
      reBtn.addEventListener('click', async () => {
        const w = wd.w;
        delete cache[w];
        reBtn.disabled = true;
        reBtn.textContent = '查询中…';
        try {
          const hit = await lookup(w);
          Object.assign(getWord(w), hit);
          saveState();
        } finally {
          renderList();
        }
      });
      acts.appendChild(reBtn);
    }
    acts.appendChild(delBtn);
    row.appendChild(acts);
    tbl.appendChild(row);
  });
}

$('#list-search').addEventListener('input', renderList);
$('#list-filter').addEventListener('change', renderList);

$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'wordbook-backup.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#btn-import-json').addEventListener('click', () => $('#import-json-file').click());
$('#import-json-file').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const j = JSON.parse(rd.result);
      if (!j || typeof j !== 'object' || !j.words || !Array.isArray(j.order)) throw new Error('bad');
      let n = 0;
      Object.keys(j.words).forEach(w => {
        const d = j.words[w];
        if (d && typeof d === 'object' && typeof d.w === 'string') {
          if (!state.words[w]) { state.words[w] = d; state.order.push(w); n++; }
          else Object.assign(state.words[w], d);
        }
      });
      saveState();
      renderStats();
      renderList();
      toast('导入完成，新增 ' + n + ' 个单词');
    } catch (err) { toast('导入失败：文件格式不正确'); }
  };
  rd.readAsText(f);
  e.target.value = '';
});
$('#btn-clear-all').addEventListener('click', () => {
  if (!confirm('确定清空全部单词和学习记录？此操作不可撤销（建议先导出备份）')) return;
  state = { words: {}, order: [] };
  saveState();
  renderStats();
  renderList();
});

/* ================= 学习卡片（学习/复习共用） ================= */
let session = null; // { queue: Word[], idx, word, card }

function buildCard(stage, wd, meta, onJudge, onSkip) {
  stage.textContent = '';
  const card = h('div', 'wcard');
  card.appendChild(h('div', 'pager', meta.pager));
  if (meta.prog != null) {
    const pb = h('div', 'pbar');
    const pi = h('div', 'pbar-in');
    pi.style.width = Math.max(1.5, Math.round(meta.prog * 1000) / 10) + '%';
    pb.appendChild(pi);
    card.appendChild(pb);
  }
  const imgBox = h('div', 'imgbox');
  if (wd.img) putImg(imgBox, wd.img);
  card.appendChild(imgBox);
  card.appendChild(h('div', 'w', wd.w));

  const ph = fmtPhonetic(wd.phonetic);
  card.appendChild(h('div', 'ph', ph));

  const speakBtn = h('button', 'speak');
  speakBtn.type = 'button';
  speakBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a4.5 4.5 0 0 1 0 7M18.5 6a8 8 0 0 1 0 12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>播放发音';
  speakBtn.addEventListener('click', () => playAudio(wd.audio, wd.w));
  card.appendChild(speakBtn);

  const revealBtn = h('button', 'btn ghost reveal-btn', '显示释义');
  revealBtn.type = 'button';
  revealBtn.addEventListener('click', () => revealAnswer(card, wd));
  card.appendChild(revealBtn);

  const judge = h('div', 'judge');
  const noBtn = h('button', 'btn orange', '不认识');
  const yesBtn = h('button', 'btn primary', '认识');
  noBtn.type = yesBtn.type = 'button';
  noBtn.addEventListener('click', () => onJudge(false));
  yesBtn.addEventListener('click', () => onJudge(true));
  judge.append(noBtn, yesBtn);
  card.appendChild(judge);
  const skipBtn = h('button', 'skip-btn', '已会，标为掌握并跳过');
  skipBtn.type = 'button';
  skipBtn.addEventListener('click', () => onSkip && onSkip());
  card.appendChild(skipBtn);
  card.appendChild(h('div', 'kbd', meta.kbd || '快捷键：1=不认识 · 2=认识'));

  stage.appendChild(card);
}

function revealAnswer(card, wd) {
  if (card.querySelector('.answer')) return;
  const revealBtn = card.querySelector('.reveal-btn');
  if (revealBtn) revealBtn.remove();
  const ans = h('div', 'answer');
  const title = h('div');
  title.appendChild(h('span', 'cn', wd.cn || wd.def || '（暂无在线释义，可在单词列表「补释义」）'));
  if (wd.pos) title.appendChild(h('span', 'pos', wd.pos));
  ans.appendChild(title);
  if (wd.example) ans.appendChild(h('div', 'ex', '“' + wd.example + '”'));
  if (wd.cn && wd.def) ans.appendChild(h('div', 'def', wd.def));
  card.insertBefore(ans, card.querySelector('.judge'));
}

function judgeWord(wd, known) {
  WL.judgeWord(wd, known); // 判词规则在 wordlogic.js（含自动化测试）
  saveState();
  renderStats();
}

function markMastered(wd) { WL.markMastered(wd); saveState(); renderStats(); }

function unmarkMastered(wd) { WL.unmarkMastered(wd); saveState(); renderStats(); }

function startSession(stageId, buildQueue, emptyMsg, onDone) {
  const stage = $('#' + stageId);
  const queue = buildQueue();
  if (!queue.length) {
    stage.textContent = '';
    const tip = h('div', 'setup');
    tip.appendChild(h('div', 'big', emptyMsg.title));
    tip.appendChild(document.createTextNode(' '));
    stage.appendChild(tip);
    session = null;
    return;
  }
  session = { queue, idx: 0, word: null, card: null };
  if (!demoMode) ensureImages(queue, w => {
    if (session && session.word === w && session.card) {
      const wd = state.words[w];
      putImg(session.card.querySelector('.imgbox'), wd && wd.img);
    }
  });
  showCard();
  function showCard() {
    if (session.idx >= session.queue.length) {
      session = null;
      const done = h('div', 'done');
      const ic = h('div', 'done-icon');
      ic.innerHTML = '<svg viewBox="0 0 24 24" width="58" height="58" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#E6F7F1"/><path d="M7.6 12.6l3 3 5.8-6.4" fill="none" stroke="#05916B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      done.appendChild(ic);
      done.appendChild(h('h2', null, '本轮完成'));
      done.appendChild(h('p', emptyMsg.done || '已按掌握程度安排后续复习。'));
      const again = h('button', 'btn primary', '再来一轮');
      again.type = 'button';
      again.addEventListener('click', () => startSession(stageId, buildQueue, emptyMsg, onDone));
      done.appendChild(again);
      stage.textContent = '';
      stage.appendChild(done);
      return;
    }
    const wd = session.queue[session.idx];
    const advance = fn => {
      fn();
      session.idx++;
      showCard();
      if (onDone) onDone();
    };
    buildCard(stage, wd, {
      pager: (session.idx + 1) + ' / ' + session.queue.length,
      prog: (session.idx + 1) / session.queue.length,
    },
      known => advance(() => judgeWord(wd, known)),
      () => advance(() => markMastered(wd))
    );
    session.card = stage.querySelector('.wcard');
    session.word = wd.w;
  }
}

document.addEventListener('keydown', e => {
  const activeView = document.querySelector('.view.active');
  if (!activeView) return;
  if ((activeView.id === 'view-learn' || activeView.id === 'view-review') && session) {
    if (e.key === '1') { e.preventDefault(); clickJudge(activeView, false); }
    else if (e.key === '2') { e.preventDefault(); clickJudge(activeView, true); }
  }
});
function clickJudge(stageEl, known) {
  const btn = stageEl.querySelector(known ? '.judge .primary' : '.judge .orange');
  if (btn && !stageEl.querySelector('.answer')) return; // 需先显示释义
  if (btn) btn.click();
}

/* 学习/复习队列的构造与排序规则在 wordlogic.js（learnQueue/reviewQueue） */
function learnQueue() { return WL.learnQueue(state); }
function reviewQueue() { return WL.reviewQueue(state); }

/* ================= 测试 ================= */
let quiz = null;

function renderTestSetup(stage) {
  stage.textContent = '';
  const setup = h('div', 'setup quiz-setup');
  setup.appendChild(h('div', 'big', '选择题测试'));
  const tip = document.createTextNode('四选一，答完显示得分，错词可一键加入复习。');
  setup.appendChild(tip);
  const tbl = document.createElement('table');
  tbl.innerHTML = '';
  const mk = (label, opts, vals, def) => {
    const tr = document.createElement('tr');
    const td1 = h('td', null, label);
    const td2 = h('td');
    const sel = document.createElement('select');
    opts.forEach((o, i) => {
      const op = h('option', null, o);
      op.value = vals[i];
      if (vals[i] === def) op.selected = true;
      sel.appendChild(op);
    });
    td2.appendChild(sel);
    tr.append(td1, td2);
    tbl.appendChild(tr);
    return { tr, sel };
  };
  const modeRow = mk('题型', ['词汇测试', '语法测试'], ['word', 'grammar'], 'word');
  const dirRow = mk('题目方向', ['英译中', '中译英'], ['en2cn', 'cn2en'], 'en2cn');
  const nRow = mk('题目数量', ['5 题', '10 题', '20 题'], ['5', '10', '20'], '10');
  modeRow.sel.addEventListener('change', () => {
    const isG = modeRow.sel.value === 'grammar';
    dirRow.tr.hidden = isG;
    tip.textContent = isG
      ? '四选一，覆盖时态、虚拟语气、各类从句等考点，答完显示得分与解析。'
      : '四选一，答完显示得分，错词可一键加入复习。';
  });
  setup.appendChild(tbl);

  const start = h('button', 'btn primary', '开始测试');
  start.type = 'button';
  start.addEventListener('click', () => {
    const n = parseInt(nRow.sel.value, 10);
    if (modeRow.sel.value === 'grammar') startGrammarQuiz(stage, n);
    else startQuiz(stage, dirRow.sel.value, n);
  });
  setup.appendChild(start);
  stage.appendChild(setup);
}

let grammarBank = null;
async function loadGrammar() {
  if (grammarBank) return grammarBank;
  const r = await fetchTimeout('./data/grammar.json', 10000);
  if (!r.ok) throw new Error('grammar load failed');
  grammarBank = await r.json();
  return grammarBank;
}

async function startGrammarQuiz(stage, n) {
  try {
    const bank = await loadGrammar();
    const shuffled = bank.slice().sort(() => Math.random() - 0.5);
    const total = Math.min(n, shuffled.length);
    const questions = shuffled.slice(0, total).map(g => {
      const options = g.o.slice().sort(() => Math.random() - 0.5);
      return { g, options, ansIdx: options.indexOf(g.o[g.a]) };
    });
    quiz = { mode: 'grammar', total, idx: 0, correct: 0, wrongList: [], questions };
    showQuestion(stage);
  } catch (e) {
    toast('语法题库加载失败，请确认通过「启动单词簿.bat」打开应用');
  }
}

const GRAMMAR_TIP = {
  '时态': '考查各种时态的区分与标志词',
  '主谓一致': '考查主语与谓语在人称和数上的一致',
  '非谓语动词': '考查动名词、分词、不定式的用法',
  '虚拟语气': '考查与事实相反假设的表达',
  '定语从句': '考查关系代词、关系副词的选用',
  '名词性从句': '考查主语、宾语、表语、同位语从句',
  '状语从句': '考查各类连接词的选用',
  '介词搭配': '考查常用介词与固定搭配',
  '代词': '考查代词的指代与区分',
  '形容词副词': '考查比较级与最高级的用法',
  '情态动词': '考查情态动词的推测与回答',
  '倒装': '考查部分倒装的触发条件'
};

function startQuiz(stage, dir, n) {
  const pool = wordsInOrder().filter(wd => wd.status !== 'mastered' && (dir === 'cn2en' ? !!wd.cn : !!(wd.cn || wd.def)));
  if (pool.length < 4) {
    toast('需要未掌握且有释义的单词至少 4 个');
    return;
  }
  const shuffled = pool.slice().sort(() => Math.random() - 0.5);
  const total = Math.min(n, shuffled.length);
  const questions = shuffled.slice(0, total).map(wd => {
    const others = pool.filter(x => x.w !== wd.w && (dir === 'cn2en' ? x.cn : (x.cn || x.def)))
      .sort(() => Math.random() - 0.5).slice(0, 3);
    const options = others.concat(wd).sort(() => Math.random() - 0.5);
    return { wd, options, ansIdx: options.indexOf(wd) };
  });
  quiz = { mode: 'word', dir, total, idx: 0, correct: 0, wrongList: [], questions };
  const qws = questions.map(x => x.wd);
  if (!demoMode) ensureImages(qws, w => {
    const qc = document.querySelector('#test-stage .qcard');
    const cur = quiz && quiz.questions[quiz.idx];
    if (qc && cur && cur.wd.w === w) putImg(qc.querySelector('.imgbox'), cur.wd.img);
  });
  showQuestion(stage);
}

function renderBlank(el, text) {
  text.split('___').forEach((part, i, arr) => {
    if (part) el.appendChild(document.createTextNode(part));
    if (i < arr.length - 1) {
      const b = document.createElement('span');
      b.className = 'qblank';
      b.textContent = '_____';
      el.appendChild(b);
    }
  });
}

function showQuestion(stage) {
  const q = quiz;
  if (q.idx >= q.total) return showResult(stage);
  const qs = q.questions[q.idx];
  const isG = q.mode === 'grammar';
  stage.textContent = '';
  const card = h('div', 'qcard');
  const meta = h('div', 'qmeta');
  meta.append(h('span', null, '第 ' + (q.idx + 1) + ' / ' + q.total + ' 题'), h('span', null, '得分 ' + q.correct));
  card.appendChild(meta);
  const qb = h('div', 'qbar');
  const qi = h('div', 'qbar-in');
  qi.style.width = Math.round((q.idx + 1) / q.total * 100) + '%';
  qb.appendChild(qi);
  card.appendChild(qb);
  if (isG) {
    const gq = h('div', 'q gq');
    renderBlank(gq, qs.g.q);
    card.appendChild(gq);
    card.appendChild(h('div', 'qsub', '考点：' + qs.g.t + ' · ' + (GRAMMAR_TIP[qs.g.t] || '')));
  } else {
    const wd = qs.wd;
    if (q.dir === 'en2cn') {
      const imgBox = h('div', 'imgbox');
      if (wd.img) putImg(imgBox, wd.img);
      card.appendChild(imgBox);
      card.appendChild(h('div', 'q', wd.w));
      card.appendChild(h('div', 'qsub', fmtPhonetic(wd.phonetic)));
    } else {
      card.appendChild(h('div', 'q', wd.cn.length > 90 ? wd.cn.slice(0, 90) + '…' : wd.cn));
      card.appendChild(h('div', 'qsub', '请选择对应的英文单词'));
    }
  }
  const opts = h('div', 'opts');
  qs.options.forEach((o, i) => {
    const btn = h('button', 'opt');
    btn.dataset.i = String(i);
    btn.appendChild(h('span', 'opt-key', 'ABCD'[i]));
    btn.appendChild(document.createTextNode(isG ? o
      : (q.dir === 'en2cn' ? (o.cn || o.def || '（无释义）') : o.w)));
    btn.type = 'button';
    btn.addEventListener('click', () => answer(btn, opts, i, stage));
    opts.appendChild(btn);
  });
  card.appendChild(opts);
  stage.appendChild(card);
}

function answer(btn, container, i, stage) {
  const q = quiz;
  const cur = q.questions[q.idx];
  const isCorrect = i === cur.ansIdx;
  const buttons = Array.from(container.children);
  buttons.forEach(b => { b.disabled = true; });
  if (isCorrect) { q.correct++; btn.classList.add('correct'); }
  else {
    btn.classList.add('wrong');
    const rightBtn = buttons.find(b => b.dataset.i === String(cur.ansIdx));
    if (rightBtn) rightBtn.classList.add('correct');
    q.wrongList.push(cur);
  }

  const ex = h('div', isCorrect ? 'qexplain' : 'qexplain wrong');
  ex.appendChild(h('div', 'qe-title', isCorrect ? '回答正确' : '回答错误'));
  if (q.mode === 'grammar') {
    if (!isCorrect) ex.appendChild(h('div', 'qe-ans', '正确答案：' + cur.g.o[cur.g.a]));
    ex.appendChild(h('div', 'qe-body', cur.g.e));
  } else {
    const wd = cur.wd;
    const ans = h('div', 'qe-ans', wd.w + '  ' + fmtPhonetic(wd.phonetic));
    ex.appendChild(ans);
    const body = (wd.cn || '') + (wd.def ? ' ' + wd.def : '') + (wd.example ? ' 例：“' + wd.example + '”' : '');
    ex.appendChild(h('div', 'qe-body', body || '（暂无释义）'));
  }
  const card = container.parentElement;
  card.appendChild(ex);
  const next = h('button', 'btn primary next-q', q.idx >= q.total - 1 ? '查看结果' : '下一题');
  next.type = 'button';
  next.addEventListener('click', () => {
    q.idx++;
    showQuestion(stage);
  });
  card.appendChild(next);
  if (stage.querySelector('.next-q')) stage.querySelector('.next-q').focus();
}

function showResult(stage) {
  const q = quiz;
  quiz = null;
  stage.textContent = '';
  const sum = h('div', 'quiz-sum');
  const score = h('div', 'score', String(q.correct) + ' / ' + q.total);
  score.appendChild(h('small', null, ' 题答对'));
  sum.appendChild(score);
  let txt = q.mode === 'grammar' ? '继续加油，错题解析已列在下方！' : '继续加油，错词已可加入复习！';
  if (q.correct === q.total) txt = '全部答对！';
  else if (q.correct >= q.total * 0.8) txt = '不错，再来巩固一下！';
  sum.appendChild(h('p', null, txt));
  if (q.wrongList.length) {
    if (q.mode === 'grammar') {
      const wl = h('div', 'wl');
      wl.appendChild(h('h3', null, '错题与解析（' + q.wrongList.length + ' 题）'));
      q.wrongList.forEach((item, k) => {
        const it = h('div', 'miss');
        const head = h('div', 'miss-q');
        head.appendChild(h('span', 'miss-no', (k + 1) + '.'));
        renderBlank(head, item.g.q);
        it.appendChild(head);
        it.appendChild(h('div', 'miss-a', '正确答案：' + item.g.o[item.g.a]));
        it.appendChild(h('div', 'miss-e', item.g.e));
        wl.appendChild(it);
      });
      sum.appendChild(wl);
    } else {
      const wl = h('div', 'wl');
      wl.appendChild(h('h3', null, '错词（' + q.wrongList.length + ' 个）'));
      const chips = h('div', 'chip-list');
      q.wrongList.forEach(item => {
        const wd = item.wd;
        const it = h('div', 'wl-item');
        it.appendChild(h('span', 'wl-chip', wd.w));
        const cn = wd.cn || wd.def || '';
        it.appendChild(h('span', 'wl-cn', cn.length > 26 ? cn.slice(0, 26) + '…' : cn));
        chips.appendChild(it);
      });
      wl.appendChild(chips);
      sum.appendChild(wl);
      const addBtn = h('button', 'btn orange review-add', '把错词加入复习');
      addBtn.type = 'button';
      addBtn.addEventListener('click', () => {
        const now = Date.now();
        q.wrongList.forEach(item => {
          const wd = getWord(item.wd.w);
          if (wd) { wd.due = now; wd.status = 'learning'; }
        });
        saveState();
        renderStats();
        toast('已加入复习队列');
        addBtn.disabled = true;
      });
      sum.appendChild(addBtn);
    }
  }
  const again = h('button', 'btn ghost', '再来一次');
  again.type = 'button';
  again.addEventListener('click', () => renderTestSetup(stage));
  sum.appendChild(again);
  stage.appendChild(sum);
}

/* ================= 导航与初始化 ================= */
const EMPTY_LEARN = { title: '没有可学习的单词了', done: '全部单词都已掌握或已安排复习。' };
const EMPTY_REVIEW = { title: '当前没有到期单词', done: '复习结束，答错的词将在约 10 分钟后再次出现。' };

/* 进入某个视图：切换界面并构建该视图所需内容（列表/学习队列/复习队列/测试设置） */
function enterView(v) {
  if (!VIEWS.includes(v)) return;
  showView(v);
  if (v === 'list') renderList();
  if (v === 'learn') startSession('learn-stage', learnQueue, EMPTY_LEARN);
  if (v === 'review') startSession('review-stage', reviewQueue, EMPTY_REVIEW);
  if (v === 'test') renderTestSetup($('#test-stage'));
}

document.querySelectorAll('.tabs button').forEach(b => {
  b.addEventListener('click', () => enterView(b.dataset.view));
});

/* 支持 URL 片段路由：WordBook/#list 直达单词列表（便于分享与无头截图） */
window.addEventListener('hashchange', () => enterView(location.hash.slice(1)));

/* 演示模式：URL 带 ?demo=1 或 #demo-<视图> 且单词簿为空时，注入 8 个示例词并模拟
   新词/学习中/已掌握、到期与未到期等状态，便于首次体验与自动截图（评审可复现）。
   数据优先取内联常量（file:// 直开无网络时），否则从内置词库取前 8 条。
   #demo-<视图> 用于无参数纯路径入口（shots/*.html 跳转而来）：命令行传 ?query 在
   file:// 协议下不可靠，hash 走浏览器内部导航则始终完好。 */
function demoWords() {
  if (window.__DEMO_WORDS__ && window.__DEMO_WORDS__.length) return Promise.resolve(window.__DEMO_WORDS__);
  return fetch('./data/cet46.json', { cache: 'no-store' }).then(r => r.json());
}
function initDemo() {
  const qs = new URLSearchParams(location.search).get('demo') === '1';
  const hd = location.hash.slice(1).startsWith('demo-');   // #demo-import 等
  if (!qs && !hd) return;
  demoMode = true;
  const view = hd ? location.hash.slice(1).slice('demo-'.length).split('&')[0].split('?')[0] : null;
  if (state.order.length) {
    // 历史状态也要清图：截图专用 profile 的 localStorage 里存着旧图片 URL，
    // 不清会把学习/复习卡片撑高、判词按钮顶出视口。演示必须始终无图。
    wordsInOrder().forEach(wd => { wd.img = ''; });
    saveState();
    if (view) enterView(view);
    return;
  }
  demoWords()
    .then(arr => {
      if (state.order.length) return;
      const demo = arr.slice(0, 8);
      demo.forEach(item => {
        const w = item[0], ph = item[1] || '', cn = item[2] || '';
        state.words[w] = { w, phonetic: ph, audio: '', pos: '', cn, def: '', example: '', status: 'new', correct: 0, wrong: 0, due: 0 };
        state.order.push(w);
      });
      const ws = wordsInOrder();
      if (ws[0]) { ws[0].status = 'learning'; ws[0].correct = 1; ws[0].due = Date.now() - 1000; }   // 已到期，复习页可见
      if (ws[1]) { ws[1].status = 'learning'; ws[1].correct = 1; ws[1].due = Date.now() + DAY; }      // 未到期
      if (ws[2]) { ws[2].status = 'mastered'; ws[2].correct = 3; ws[2].due = 0; }                    // 已掌握
      // 演示词不联网抓图、不读图片缓存：截图应离线可复现（且图会把卡片撑高、顶出判词按钮）
      ws.forEach(wd => { wd.img = ''; });
      saveState();
      renderStats();
      renderList();
      const cur = (document.querySelector('.view.active') || {}).id || '';
      enterView(view || cur.replace('view-', '') || 'import');
    })
    .catch(() => { /* 演示数据加载失败不影响正常使用 */ });
}

renderStats();
renderList();
initDemo();
enterView(location.hash.slice(1) || 'import');