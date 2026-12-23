/* うたことば — 가사 단어장
 * 가사를 붙여 넣으면 kuromoji로 단어를 나누고, 일한 사전에서 읽기·뜻을 찾아
 * 모르는 단어만 골라 단어장에 넣고, 간격 반복(라이트너 상자) 퀴즈로 외워요.
 * 모든 데이터는 이 기기의 localStorage에만 저장돼요.
 */
'use strict';

/* ───────── 작은 도구들 ───────── */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const k2h = s => String(s || '').replace(/[\u30A1-\u30F6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const KANJI = /[\u3400-\u9FFF\uF900-\uFAFF々〆ヶ]/;
const JA = /[\u3040-\u30FF\u3400-\u9FFF々]/;
const hasKanji = s => KANJI.test(s);
const DAY = 864e5;
const dateKey = (d = new Date()) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 6e4); return z.toISOString().slice(0, 10); };
const startOfDay = t => { const d = new Date(t); d.setHours(4, 0, 0, 0); if (d.getTime() > t) d.setDate(d.getDate() - 1); return d.getTime(); }; // 하루는 새벽 4시에 넘어가요
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sample = (a, n) => shuffle(a.slice()).slice(0, n);
const firstMeaning = m => String(m || '').split(/ · |\n|;/)[0].trim();
const POSNAME = { '명': '명사', '동': '동사', '형': '형용사', '부': '부사', '대': '대명사', '감': '감탄사', '조': '조사', '접': '접사', '구': '표현', '접속': '접속사', '수': '수사', '고': '고유명사' };

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ───────── 저장 ───────── */
const KEY = 'utakotoba:v1';
const DEFAULT = { songs: [], vocab: {}, known: {}, log: {}, settings: { hideTop: 300, newPerDay: 10, furigana: true, mode: 'mix' } };
let S = load();
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && typeof d === 'object') return { ...structuredClone(DEFAULT), ...d, settings: { ...DEFAULT.settings, ...(d.settings || {}) } };
  } catch (e) { /* 처음 쓰는 기기 */ }
  return structuredClone(DEFAULT);
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('저장 공간이 부족해요. 기록 탭에서 백업해 주세요.'); }
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ───────── 사전 (일본어 → 한국어) ─────────
 * data/dict.json = { w: {표제어: [읽기, [뜻...], 품사, 빈도순위]}, a: {다른표기·읽기: [표제어...]} } */
let DICT = null, dictP = null, POOL = null;
function loadDict() {
  return dictP ||= fetch('data/dict.json').then(r => { if (!r.ok) throw new Error('dict'); return r.json(); }).then(d => { DICT = d; return d; });
}
function entry(k, cands) {
  const e = DICT && DICT.w[k]; if (!e) return null;
  return { key: k, reading: k2h(e[0] || ''), means: e[1], pos: e[2], rank: e[3], cands: cands || null };
}
function lookup(lemma, surface, readingHint) {
  if (!DICT) return null;
  for (const c of [lemma, surface]) {
    if (!c) continue;
    if (DICT.w[c]) return entry(c);
    const al = DICT.a[c] || DICT.a[k2h(c)];
    if (al && al.length) {
      // 한자 표기는 읽기가 맞는 후보를 먼저 골라요
      let best = al[0];
      if (readingHint) { const hit = al.find(h => k2h(DICT.w[h][0]) === readingHint); if (hit) best = hit; }
      return entry(best, al.length > 1 ? al : null);
    }
  }
  return null;
}
function pool() { // 퀴즈 오답 보기용 단어 모음
  if (POOL || !DICT) return POOL;
  POOL = { all: [], byPos: {} };
  for (const [k, e] of Object.entries(DICT.w)) {
    if (e[3] > 20000 || !e[1][0]) continue;
    const it = { k, r: k2h(e[0]), m: e[1][0], pos: e[2] };
    POOL.all.push(it); (POOL.byPos[e[2]] ||= []).push(it);
  }
  return POOL;
}

/* ───────── 단어 나누기 (kuromoji) ───────── */
let tokP = null;
function getTokenizer() {
  return tokP ||= new Promise((res, rej) => {
    if (!window.kuromoji) return rej(new Error('kuromoji'));
    kuromoji.builder({ dicPath: 'vendor/kuromoji/dict/' }).build((err, t) => err ? (tokP = null, rej(err)) : res(t));
  });
}
async function analyze(text) {
  const t = await getTokenizer();
  return text.replace(/\r/g, '').split('\n').map(line => {
    if (!line.trim()) return [];
    // [겉모양, 기본형, 읽기(히라가나), 품사, 품사 세부]
    return t.tokenize(line).map(x => [x.surface_form, x.basic_form === '*' ? x.surface_form : x.basic_form, x.reading ? k2h(x.reading) : '', x.pos, x.pos_detail_1]);
  });
}

/* 토큰 → 화면에 쓰는 단위. 사전에 있는 명사 합성어(예: 夜+空)는 하나로 묶어요. */
const CONTENT = new Set(['名詞', '動詞', '形容詞', '副詞', '連体詞', '感動詞']);
function unitsOf(line) {
  const out = [];
  for (let i = 0; i < line.length; i++) {
    let merged = null;
    for (let n = 3; n >= 2 && !merged; n--) {
      const seg = line.slice(i, i + n);
      if (seg.length < n || !seg.every(t => t[3] === '名詞' || t[3] === '接頭詞')) continue;
      const s = seg.map(t => t[0]).join('');
      if (DICT && DICT.w[s] && hasKanji(s)) merged = { s, b: s, r: seg.map(t => t[2] || k2h(t[0])).join(''), p: '名詞', p1: '一般', n };
    }
    if (merged) { out.push(merged); i += merged.n - 1; continue; }
    const [s, b, r, p, p1] = line[i];
    out.push({ s, b, r, p, p1 });
  }
  for (const u of out) {
    u.content = isContent(u);
    if (u.content) {
      const e = lookup(u.b, u.s, u.b === u.s ? u.r : '');
      u.e = e; u.key = e ? e.key : u.b;
      if (!e && !hasKanji(u.s) && !/[\u30A0-\u30FF]{2,}/.test(u.s)) u.content = false; // 사전에 없는 히라가나 조각은 빼요
    }
  }
  return out;
}
function isContent(u) {
  if (!CONTENT.has(u.p)) return false;
  if (['非自立', '数', '接尾'].includes(u.p1)) return false;
  if (!JA.test(u.s)) return false; // 영어 가사 등
  if (u.s.length === 1 && !hasKanji(u.s)) return false;
  return true;
}

/* 후리가나: 한자 부분에만 읽기를 붙여요 (消えて → 消[き]えて) */
function ruby(s, r) {
  if (!r || !hasKanji(s) || k2h(s) === r) return esc(s);
  let a = 0;
  while (a < s.length && a < r.length && !KANJI.test(s[a]) && k2h(s[a]) === r[a]) a++;
  let b = 0;
  while (b < s.length - a && b < r.length - a && !KANJI.test(s[s.length - 1 - b]) && k2h(s[s.length - 1 - b]) === r[r.length - 1 - b]) b++;
  const core = s.slice(a, s.length - b), rc = r.slice(a, r.length - b);
  if (!core || !rc) return esc(s);
  return esc(s.slice(0, a)) + `<ruby>${esc(core)}<rt>${esc(rc)}</rt></ruby>` + esc(s.slice(s.length - b));
}

/* ───────── 앨범 커버 (제목으로 정해지는 무늬) ───────── */
function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const PALETTES = [
  ['#F4C7B3', '#1E2A5A', '#EE5A3A'], ['#BEE2D3', '#163B35', '#F2B53A'], ['#D8CFF1', '#2A2352', '#EC6A8D'],
  ['#BCD6F1', '#12305C', '#F6DE76'], ['#F6E2A0', '#3A2A12', '#E0533A'], ['#1F2B5C', '#F3EEE4', '#F2B53A'],
  ['#E2492D', '#FFF3E6', '#1D1B19'], ['#2F4A3A', '#F1E9D6', '#E99A5C'], ['#F1EDE4', '#1D1B19', '#E0442A'],
];
function coverHTML(song, cls = '') {
  const r = rng(hash((song.title || '') + '|' + (song.artist || '')));
  const [bg, fg, ac] = PALETTES[Math.floor(r() * PALETTES.length)];
  const kind = Math.floor(r() * 5);
  let g = '';
  const f = n => n.toFixed(1);
  if (kind === 0) { // 해와 수평선 (시티팝)
    const cx = 22 + r() * 36, cy = 30 + r() * 18, rad = 15 + r() * 12;
    g += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(rad)}" fill="${ac}"/>`;
    for (let i = 0; i < 7; i++) g += `<rect x="0" y="${f(58 + i * 6)}" width="100" height="${f(3.4 - i * .38)}" fill="${fg}"/>`;
  } else if (kind === 1) { // 레코드 판
    const cx = 30 + r() * 30, cy = 55 + r() * 25;
    for (let i = 0; i < 8; i++) g += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${46 - i * 5.5}" fill="none" stroke="${i % 3 === 0 ? ac : fg}" stroke-width="${i % 3 === 0 ? 2.4 : .9}"/>`;
    g += `<circle cx="${f(cx)}" cy="${f(cy)}" r="7" fill="${ac}"/><circle cx="${f(cx)}" cy="${f(cy)}" r="1.4" fill="${bg}"/>`;
  } else if (kind === 2) { // 점 무늬와 띠
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) g += `<circle cx="${6 + x * 11}" cy="${6 + y * 11}" r="1.3" fill="${fg}" opacity=".35"/>`;
    const a = 40 + r() * 30;
    g += `<polygon points="0,${f(a)} 100,${f(a - 35)} 100,${f(a - 12)} 0,${f(a + 23)}" fill="${ac}"/>`;
  } else if (kind === 3) { // 이퀄라이저 막대
    for (let i = 0; i < 9; i++) { const h = 14 + r() * 52; g += `<rect x="${7 + i * 9.6}" y="${f(96 - h)}" width="5.4" height="${f(h)}" rx="1" fill="${i % 3 === 1 ? ac : fg}"/>`; }
  } else { // 물결
    for (let i = 0; i < 7; i++) {
      const y = 40 + i * 8, amp = 3 + r() * 3;
      g += `<path d="M-5 ${y} Q 12 ${f(y - amp)} 25 ${y} T 55 ${y} T 85 ${y} T 115 ${y}" fill="none" stroke="${i === 2 ? ac : fg}" stroke-width="${i === 2 ? 3 : 1.4}"/>`;
    }
    g += `<circle cx="${f(25 + r() * 20)}" cy="24" r="9" fill="${ac}"/>`;
  }
  const art = (song.artist || '').slice(0, 24);
  return `<div class="cover ${cls}"><svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="100" height="100" fill="${bg}"/>${g}</svg>
    <div class="cv-title" style="color:${fg}">${esc(song.title)}</div><div class="cv-artist" style="color:${fg}">${esc(art)}</div></div>`;
}

/* ───────── 단어장 / 간격 반복 ─────────
 * 상자 0~6. 맞히면 한 칸 위, 틀리면 절반 아래로. 상자마다 다음 복습까지 날짜 수 */
const IVL = [0, 1, 2, 4, 8, 16, 32];
const MASTER = 5;
const isNew = v => !v.seen;
const isDue = v => v.seen && (v.due || 0) <= Date.now();
const isMastered = v => (v.box || 0) >= MASTER;
function vocabList() { return Object.values(S.vocab); }
function addVocab(u, song, lineText) {
  if (S.vocab[u.key]) return false;
  const e = u.e || lookup(u.key, u.s);
  S.vocab[u.key] = {
    k: u.key, r: e ? e.reading : (u.r || ''), m: e ? e.means.join(' · ') : '', pos: e ? e.pos : '', rank: e ? e.rank : 99999,
    ex: song ? [{ sid: song.id, line: lineText, s: u.s }] : [], box: 0, due: 0, seen: 0, ok: 0, ng: 0, added: Date.now(),
  };
  delete S.known[u.key];
  return true;
}
function grade(v, ok) {
  const now = Date.now();
  v.seen = (v.seen || 0) + 1; v.last = now;
  if (ok) { v.ok = (v.ok || 0) + 1; v.box = Math.min(6, (v.box || 0) + 1); v.due = startOfDay(now) + IVL[v.box] * DAY; }
  else { v.ng = (v.ng || 0) + 1; v.box = Math.max(0, Math.floor((v.box || 0) / 2)); v.due = now + 10 * 6e4; }
  const L = S.log[dateKey()] ||= { n: 0, ok: 0 };
  L.n++; if (ok) L.ok++;
}
function streak() {
  let n = 0; const d = new Date();
  if (!S.log[dateKey(d)]) d.setDate(d.getDate() - 1);
  while (S.log[dateKey(d)] && S.log[dateKey(d)].n > 0) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function todayCounts() {
  const all = vocabList();
  const due = all.filter(isDue).length;
  const introduced = all.filter(v => v.seen && v.firstSeen && dateKey(new Date(v.firstSeen)) === dateKey()).length;
  const fresh = Math.min(all.filter(isNew).length, Math.max(0, S.settings.newPerDay - introduced));
  return { due, fresh, total: all.length };
}
function songName(sid) { const s = S.songs.find(x => x.id === sid); return s ? s.title : ''; }

/* ───────── 화면 전환 ───────── */
const view = $('#view');
const routes = { '': viewHome, song: viewSong, new: viewEdit, edit: viewEdit, vocab: viewVocab, quiz: viewQuiz, play: viewPlay, stats: viewStats };
const TAB = { '': 'home', song: 'home', new: 'home', edit: 'home', vocab: 'vocab', quiz: 'quiz', play: 'quiz', stats: 'stats' };
function go(h) { if (location.hash === h) render(); else location.hash = h; }
function render() {
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  const arg = rest.length ? rest.join('/') : undefined;
  const fn = routes[name] || viewHome;
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.tab === (TAB[name] || 'home')));
  closeSheet(true);
  if (QUIZ && name !== 'play') { QUIZ = null; document.onkeydown = null; }
  view.className = 'view-in'; void view.offsetWidth;
  fn(arg !== undefined ? decodeURIComponent(arg) : undefined);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);

/* 클릭은 data-act 하나로 모아서 처리해요 */
const ACT = {};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el, e); }
});

/* ───────── 시트 ───────── */
const sheetWrap = $('#sheetWrap');
function openSheet(html, mount) {
  $('.sheet-body', sheetWrap).innerHTML = html;
  sheetWrap.hidden = false; void sheetWrap.offsetWidth; sheetWrap.classList.add('on');
  $('.sheet', sheetWrap).scrollTop = 0;
  if (mount) mount($('.sheet-body', sheetWrap));
}
function closeSheet(instant) {
  if (sheetWrap.hidden) return;
  sheetWrap.classList.remove('on');
  if (instant) sheetWrap.hidden = true; else setTimeout(() => { if (!sheetWrap.classList.contains('on')) sheetWrap.hidden = true; }, 300);
}
ACT.closeSheet = () => closeSheet();
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
(() => { // 손잡이를 아래로 끌어서 닫기
  let y0 = null; const sh = $('.sheet', sheetWrap);
  sh.addEventListener('touchstart', e => { if (sh.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  sh.addEventListener('touchmove', e => { if (y0 == null) return; const dy = e.touches[0].clientY - y0; if (dy > 0) sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
  sh.addEventListener('touchend', e => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; sh.style.transform = ''; y0 = null; if (dy > 90) closeSheet(); });
})();

function loadingHTML(msg, sub = '') {
  return `<div class="loading"><div class="pen jp">うたことば</div><div><b>${esc(msg)}</b></div><div class="small muted">${esc(sub)}</div></div>`;
}

/* ═════════ 홈: 내 노래 ═════════ */
function viewHome() {
  const c = todayCounts(), st = streak();
  const week = Object.entries(S.log).filter(([d]) => Date.now() - new Date(d).getTime() < 7 * DAY).reduce((a, [, l]) => a + l.n, 0);
  const songs = S.songs;
  let h = `<header class="top"><div class="brand"><span class="jp">うたことば</span><span class="ko">좋아하는 노래로 외우는 일본어 단어장</span></div></header>`;
  if (c.total) {
    const n = c.due + c.fresh;
    h += `<section class="today"><div><div class="eyebrow">오늘 · ${dateKey().replace(/-/g, '.')}</div>
      <div class="big">${n ? `오늘 외울 단어 <b>${n}</b>개` : '오늘 복습 끝!'}</div>
      <div class="sub">${st ? `연속 ${st}일째` : '오늘 첫 퀴즈를 풀어 보세요'} · 이번 주 ${week}문제</div></div>
      <button class="btn red" data-act="goQuiz">${n ? '퀴즈 시작' : '더 연습하기'}</button></section>`;
  }
  if (!songs.length) {
    h += `<div class="empty"><div class="paper-card">窓の外で <span class="mk">星</span>がひとつ<br><span class="mk">消えた</span><br><span class="muted small">← 모르는 단어에 형광펜</span></div>
      <h2>첫 노래를 넣어 볼까요?</h2>
      <p>좋아하는 곡 가사를 붙여 넣으면, 모르는 단어만 골라 읽기와 뜻이 붙은 단어장으로 만들어 줘요.</p>
      <div class="chips" style="justify-content:center"><a class="btn primary" href="#/new">가사 붙여 넣기</a><button class="btn ghost" data-act="sample">예시 가사로 해 보기</button></div></div>`;
  } else {
    h += `<div class="sec-h"><h2>내 노래</h2><span class="count">${songs.length}곡</span></div><div class="covers">`;
    songs.forEach(s => {
      const nv = vocabList().filter(v => v.ex.some(x => x.sid === s.id)).length;
      h += `<a class="tile" href="#/song/${s.id}">${coverHTML(s)}<div class="tile-t jp">${esc(s.title)}</div><div class="tile-a">${esc(s.artist || '가수 미상')} · 단어 ${nv}</div></a>`;
    });
    h += `<a class="tile" href="#/new"><div class="cover add"><span class="plus"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></span><span>새 노래 넣기</span></div></a></div>`;
  }
  view.innerHTML = h;
}
ACT.goQuiz = () => go('#/quiz');

const SAMPLE = {
  title: '夜明けのノート', artist: 'うたことば 예시',
  text: `窓の外で 星がひとつ消えた
眠れない夜に 君の声を探す
忘れかけた言葉を ノートに書いて
朝が来るまで そっと歌ってみる

遠回りしても 迷子になっても
この道の先で 光が待っている
震える指で 未来を描いた
明日の空は きっと晴れるから`,
};
ACT.sample = async () => {
  view.innerHTML = loadingHTML('사전을 펼치는 중…', '처음 한 번은 단어 사전(약 20MB)을 받아서 조금 걸려요');
  try {
    const [lines] = await Promise.all([analyze(SAMPLE.text), loadDict()]);
    const s = { id: uid(), title: SAMPLE.title, artist: SAMPLE.artist, text: SAMPLE.text, lines, added: Date.now() };
    S.songs.push(s); save(); go('#/song/' + s.id + '/pick');
  } catch (e) { failLoad(e); }
};
function failLoad(e) {
  console.error(e);
  view.innerHTML = `<div class="empty"><h2>사전을 불러오지 못했어요</h2><p>파일을 더블클릭해서 열었다면, README에 적힌 대로 작은 서버로 열어 주세요. 인터넷이 끊겼다면 연결한 뒤 다시 시도해 주세요.</p><button class="btn primary" onclick="location.reload()">다시 시도</button></div>`;
}

/* ═════════ 노래 추가·수정 ═════════ */
function viewEdit(id) {
  const s = id ? S.songs.find(x => x.id === id) : null;
  view.innerHTML = `<div class="backbar"><a class="icon-btn" href="${s ? '#/song/' + s.id : '#/'}" aria-label="뒤로"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></a></div>
  <h1 class="page-h" style="margin-bottom:20px">${s ? '가사 고치기' : '새 노래 넣기'}</h1>
  <form id="songForm" autocomplete="off">
    <label class="field"><span>곡 제목</span><input class="input jp" name="title" required maxlength="80" placeholder="예) Lemon" value="${esc(s?.title || '')}"></label>
    <label class="field"><span>가수</span><input class="input" name="artist" maxlength="60" placeholder="예) 米津玄師" value="${esc(s?.artist || '')}"></label>
    <label class="field"><span>가사</span><textarea class="textarea" name="text" required placeholder="여기에 가사를 붙여 넣어 주세요&#10;&#10;한 줄씩 그대로 넣으면 돼요.">${esc(s?.text || '')}</textarea></label>
    <div class="hint"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><div>가사는 이 기기 안에만 저장되고 어디에도 올라가지 않아요. 저작권이 있는 가사라서 앱에 미리 넣어 두지 않았어요.</div></div>
    <div style="display:flex;gap:10px;margin-top:20px"><button class="btn primary block" type="submit">${s ? '고친 가사 저장' : '가사에서 단어 나누기'}</button></div>
  </form>`;
  $('#songForm').onsubmit = async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const title = fd.get('title').trim(), artist = fd.get('artist').trim(), text = fd.get('text').trim();
    if (!title || !text) return;
    if (!JA.test(text)) { toast('일본어 가사가 보이지 않아요'); return; }
    view.innerHTML = loadingHTML('단어를 나누는 중…', tokP ? '' : '처음 한 번은 단어 사전(약 20MB)을 받아서 조금 걸려요');
    try {
      const [lines] = await Promise.all([analyze(text), loadDict()]);
      if (s) { Object.assign(s, { title, artist, text, lines }); save(); go('#/song/' + s.id); }
      else { const n = { id: uid(), title, artist, text, lines, added: Date.now() }; S.songs.push(n); save(); go('#/song/' + n.id + '/pick'); }
    } catch (e) { failLoad(e); }
  };
}

/* ═════════ 노래 화면: 가사 / 단어 뽑기 ═════════ */
let SONG = null; // { song, units: [[unit]], tab }
async function viewSong(arg) {
  const [id, tab] = String(arg || '').split('/');
  const song = S.songs.find(x => x.id === id);
  if (!song) return go('#/');
  if (!DICT) { view.innerHTML = loadingHTML('사전을 펼치는 중…'); try { await loadDict(); } catch (e) { return failLoad(e); } }
  if (!song.lines) { view.innerHTML = loadingHTML('단어를 나누는 중…'); try { song.lines = await analyze(song.text); save(); } catch (e) { return failLoad(e); } }
  SONG = { song, units: song.lines.map(unitsOf), tab: tab === 'pick' ? 'pick' : 'lyrics', sel: new Set() };
  const idx = S.songs.indexOf(song) + 1;
  const nv = vocabList().filter(v => v.ex.some(x => x.sid === song.id)).length;
  view.innerHTML = `<div class="backbar"><a class="icon-btn" href="#/" aria-label="뒤로"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></a><button class="icon-btn" data-act="songMenu" aria-label="메뉴"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></button></div>
  <section class="song-hero">${coverHTML(song)}<div>
    <div class="eyebrow">TRACK ${String(idx).padStart(2, '0')}</div>
    <h1 class="jp">${esc(song.title)}</h1><div class="art">${esc(song.artist || '가수 미상')}</div>
    <div class="meta-line">${song.lines.filter(l => l.length).length}줄 · 단어장 ${nv}개</div></div></section>
  <div class="seg" role="tablist"><button data-act="songTab" data-t="lyrics">가사 보기</button><button data-act="songTab" data-t="pick">단어 뽑기 <span class="badge" id="pickBadge"></span></button></div>
  <div id="songBody"></div>`;
  drawSong();
}
ACT.songTab = el => { SONG.tab = el.dataset.t; history.replaceState(null, '', '#/song/' + SONG.song.id + (SONG.tab === 'pick' ? '/pick' : '')); drawSong(); };
function drawSong() {
  $$('.seg button').forEach(b => b.classList.toggle('on', b.dataset.t === SONG.tab));
  const cands = candidates();
  const fresh = cands.filter(c => c.state === 'new').length;
  $('#pickBadge').textContent = fresh || '';
  $('#pickBadge').hidden = !fresh;
  SONG.tab === 'pick' ? drawPick(cands) : drawLyrics();
}
function drawLyrics() {
  const fur = S.settings.furigana;
  let h = `<div class="toolbar"><div class="legend"><span><i class="dot">점선</i> 눌러서 뜻 보기</span><span><i class="mk">형광펜</i> 단어장에 있음</span></div>
    <label class="switch"><input type="checkbox" id="furi" ${fur ? 'checked' : ''}>후리가나</label></div>
    <div class="card lyrics jp ${fur ? '' : 'no-ruby'}">`;
  SONG.units.forEach((line, li) => {
    if (!line.length) { h += '<div class="gap"></div>'; return; }
    h += '<p class="ln">' + line.map((u, ui) => {
      const rb = ruby(u.s, u.r);
      if (!u.content) return rb;
      const cls = S.vocab[u.key] ? 'mk' : S.known[u.key] ? 'kn' : '';
      return `<span class="w ${cls}" data-act="word" data-li="${li}" data-ui="${ui}">${rb}</span>`;
    }).join('') + '</p>';
  });
  h += '</div>';
  $('#songBody').innerHTML = h;
  $('#furi').onchange = e => { S.settings.furigana = e.target.checked; save(); $('.lyrics').classList.toggle('no-ruby', !e.target.checked); };
}
function lineText(li) { return SONG.units[li].map(u => u.s).join(''); }

/* 노래 속 단어 후보 (같은 단어는 하나로) */
function candidates() {
  const map = new Map();
  SONG.units.forEach((line, li) => line.forEach(u => {
    if (!u.content) return;
    let c = map.get(u.key);
    if (!c) { c = { u, li, n: 0 }; map.set(u.key, c); }
    c.n++;
  }));
  const top = S.settings.hideTop;
  return [...map.values()].map(c => {
    const rank = c.u.e ? c.u.e.rank : 99999;
    c.rank = rank;
    c.state = S.vocab[c.u.key] ? 'in' : S.known[c.u.key] ? 'known' : rank < top ? 'common' : 'new';
    return c;
  });
}
function drawPick(cands) {
  const top = S.settings.hideTop;
  const show = cands.filter(c => c.state === 'new' || c.state === 'in');
  const hidden = cands.filter(c => c.state === 'known' || c.state === 'common').length;
  const opts = [[0, '숨기지 않기'], [300, '흔한 300개 숨김'], [1000, '1,000개 숨김'], [3000, '3,000개 숨김']];
  let h = `<div class="toolbar" style="margin-bottom:8px"><div class="chips scroll">${opts.map(([v, l]) => `<button class="chip ${top === v ? 'on' : ''}" data-act="hideTop" data-v="${v}">${l}</button>`).join('')}</div></div>
    <div class="pick-sum">모르는 단어를 체크하세요. 새 단어 <b>${cands.filter(c => c.state === 'new').length}</b>개 · 숨긴 단어 ${hidden}개${hidden ? ` <button class="know-btn" data-act="showHidden">보기</button>` : ''}</div>
    <div class="card rows" style="padding:4px 16px">`;
  if (!show.length) h += `<div class="empty" style="padding:28px 0"><p>새로 볼 단어가 없어요.<br>숨긴 단어를 보거나 숨김 기준을 낮춰 보세요.</p></div>`;
  show.forEach(c => {
    const u = c.u, inV = c.state === 'in';
    const mean = u.e ? u.e.means.slice(0, 2).join(' · ') : '';
    const rd = u.e ? u.e.reading : u.r;
    h += `<label class="row ${inV ? 'in' : ''}" data-key="${esc(u.key)}">
      <input type="checkbox" ${SONG.sel.has(u.key) ? 'checked' : ''} ${inV ? 'disabled' : ''} data-key="${esc(u.key)}">
      <div class="wj">${esc(u.key)}${rd && rd !== u.key ? `<small>${esc(rd)}</small>` : ''}</div>
      <div class="wk ${mean ? '' : 'none'}">${esc(mean || '사전에 없음 · 눌러서 직접 적기')}</div>
      <div class="side">${inV ? '<span class="tag red">단어장</span>' : `<span class="cnt">×${c.n}</span><button class="know-btn" data-act="markKnown" data-key="${esc(u.key)}">알아요</button>`}</div></label>`;
  });
  h += `</div><div class="dock"><button class="btn ghost" data-act="selAll">모두</button><button class="btn red" data-act="addSel" id="addSel">단어장에 넣기</button></div>`;
  $('#songBody').innerHTML = h;
  updateSel();
  $$('#songBody .row input').forEach(inp => inp.onchange = () => { inp.checked ? SONG.sel.add(inp.dataset.key) : SONG.sel.delete(inp.dataset.key); updateSel(); });
  $$('#songBody .row').forEach(row => row.addEventListener('click', e => {
    if (e.target.closest('input,button')) return;
    if (!row.classList.contains('in') && !e.target.closest('.wk')) return; // 체크박스 줄은 라벨이 처리
    e.preventDefault();
    const c = cands.find(x => x.u.key === row.dataset.key);
    if (c) wordSheet(c.u, c.li);
  }));
}
function updateSel() { const b = $('#addSel'); if (!b) return; const n = SONG.sel.size; b.textContent = n ? `${n}개 단어장에 넣기` : '단어를 골라 주세요'; b.disabled = !n; }
ACT.hideTop = el => { S.settings.hideTop = +el.dataset.v; save(); drawSong(); };
ACT.selAll = () => {
  const keys = candidates().filter(c => c.state === 'new').map(c => c.u.key);
  const all = keys.every(k => SONG.sel.has(k));
  keys.forEach(k => all ? SONG.sel.delete(k) : SONG.sel.add(k));
  drawSong();
};
ACT.addSel = () => {
  let n = 0;
  candidates().forEach(c => { if (SONG.sel.has(c.u.key) && addVocab(c.u, SONG.song, lineText(c.li))) n++; });
  SONG.sel.clear(); save(); drawSong();
  toast(`${n}개를 단어장에 넣었어요`);
};
ACT.markKnown = el => {
  S.known[el.dataset.key] = 1; SONG.sel.delete(el.dataset.key); save(); drawSong();
  toast('아는 단어는 다음부터 숨겨요');
};
ACT.showHidden = () => {
  const hid = candidates().filter(c => c.state === 'known' || c.state === 'common');
  openSheet(`<h3 style="font-size:20px">숨긴 단어 ${hid.length}개</h3><p class="small muted">흔한 단어와 '알아요'로 숨긴 단어예요. 누르면 뜻을 볼 수 있어요.</p>
    <div class="rows">${hid.map(c => `<div class="vrow" data-act="hidWord" data-key="${esc(c.u.key)}"><div class="wj">${esc(c.u.key)}<small>${esc(c.u.e?.reading || c.u.r)}</small></div><div class="wk">${esc(c.u.e ? c.u.e.means[0] : '')}</div><span class="tag">${c.state === 'known' ? '알아요' : '흔한 단어'}</span></div>`).join('')}</div>`);
};
ACT.hidWord = el => { const c = candidates().find(x => x.u.key === el.dataset.key); if (c) wordSheet(c.u, c.li); };
ACT.word = el => { const u = SONG.units[+el.dataset.li][+el.dataset.ui]; wordSheet(u, +el.dataset.li); };
ACT.songMenu = () => openSheet(`<div class="menu-list"><button data-act="editSong">가사 고치기</button><button data-act="delSong" class="danger">노래 지우기</button></div>`);
ACT.editSong = () => go('#/edit/' + SONG.song.id);
ACT.delSong = () => {
  if (!confirm(`'${SONG.song.title}'를 지울까요? 단어장의 단어는 그대로 남아요.`)) return;
  S.songs = S.songs.filter(s => s !== SONG.song); save(); go('#/');
};

/* ───────── 단어 시트 ───────── */
function wordSheet(u, li) {
  const key = u.key, v = S.vocab[key];
  const e = u.e || lookup(key, u.s);
  const reading = v ? v.r : e ? e.reading : u.r;
  const means = v ? (v.m ? v.m.split(' · ') : []) : e ? e.means : [];
  const pos = v ? v.pos : e?.pos;
  const rank = e ? e.rank : 99999;
  const line = li != null && SONG ? SONG.units[li] : null;
  const exHTML = line ? line.map(x => x === u ? `<span class="mk">${esc(x.s)}</span>` : esc(x.s)).join('') : v?.ex?.[0] ? esc(v.ex[0].line).replace(esc(v.ex[0].s), `<span class="mk">${esc(v.ex[0].s)}</span>`) : '';
  const exSrc = SONG && line ? SONG.song.title : v?.ex?.[0] ? songName(v.ex[0].sid) : '';
  const freq = rank < 1000 ? `자주 쓰는 단어 · ${rank + 1}위` : rank < 10000 ? `빈도 ${rank + 1}위` : '드문 단어';
  let h = `<div class="ws-top"><div><div class="ws-word">${esc(key)}</div>${reading && reading !== key ? `<div class="ws-read">${esc(reading)}</div>` : ''}</div>
    <div style="display:flex;flex-direction:column;align-items:flex-end;gap:10px">${'speechSynthesis' in window ? `<button class="icon-btn" data-act="speak" data-t="${esc(reading || key)}" aria-label="발음 듣기" style="background:var(--paper2)"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg></button>` : ''}${v ? `<span class="stamp">${isMastered(v) ? '習得' : '単語帳'}</span>` : ''}</div></div>
    <div class="ws-tags">${pos ? `<span class="tag">${POSNAME[pos] || pos}</span>` : ''}<span class="tag">${freq}</span>${u.s !== key ? `<span class="tag">가사 속 모양 ${esc(u.s)}</span>` : ''}${v ? `<span class="tag red">복습 ${v.seen || 0}번 · 맞힘 ${v.ok || 0}</span>` : ''}</div>`;
  if (means.length) h += `<ol class="means">${means.map(m => `<li>${esc(m)}</li>`).join('')}</ol>`;
  if (!means.length || v) h += `<label class="field" style="margin:16px 0 0"><span>${means.length ? '뜻 고치기' : '사전에 없는 단어예요. 뜻을 직접 적어 주세요'}</span><input class="input" id="meanIn" placeholder="예) 사라지다" value="${esc(v ? v.m : '')}"></label>`;
  if (exHTML) h += `<div class="ex">${exHTML}${exSrc ? `<small>${esc(exSrc)}</small>` : ''}</div>`;
  if (!v && e && e.cands) h += `<div class="cands">이 단어일 수도 있어요 ${e.cands.map(c => `<button class="${c === key ? 'on' : ''}" data-act="pickCand" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>`;
  h += `<div class="ws-actions">${v
    ? `<button class="btn primary" data-act="saveMean">뜻 저장</button><button class="btn ghost" data-act="delVocab">단어장에서 빼기</button>`
    : `<button class="btn red" data-act="addOne">단어장에 넣기</button><button class="btn ghost" data-act="knowOne">${S.known[key] ? '숨김 풀기' : '알아요'}</button>`}</div>
    <a class="ext" href="https://ja.dict.naver.com/#/search?query=${encodeURIComponent(key)}" target="_blank" rel="noopener">네이버 일본어사전에서 더 보기 <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7M8 7h9v9"/></svg></a>`;
  openSheet(h);
  WS = { u, li, key };
}
let WS = null;
ACT.speak = el => {
  const u = new SpeechSynthesisUtterance(el.dataset.t); u.lang = 'ja-JP'; u.rate = .85;
  const ja = speechSynthesis.getVoices().find(v => v.lang && v.lang.startsWith('ja')); if (ja) u.voice = ja;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
};
ACT.pickCand = el => { const e = entry(el.dataset.c, WS.u.e?.cands); WS.u = { ...WS.u, key: e.key, e }; wordSheet(WS.u, WS.li); };
ACT.addOne = () => {
  const mi = $('#meanIn');
  addVocab(WS.u, SONG ? SONG.song : null, WS.li != null && SONG ? lineText(WS.li) : '');
  if (mi && mi.value.trim()) S.vocab[WS.key].m = mi.value.trim();
  save(); closeSheet(); refreshUnder(); toast('단어장에 넣었어요');
};
ACT.knowOne = () => {
  if (S.known[WS.key]) delete S.known[WS.key]; else S.known[WS.key] = 1;
  save(); closeSheet(); refreshUnder();
};
ACT.saveMean = () => {
  const v = S.vocab[WS.key]; const mi = $('#meanIn');
  if (v && mi) { v.m = mi.value.trim(); save(); }
  closeSheet(); refreshUnder(); toast('저장했어요');
};
ACT.delVocab = () => {
  if (!confirm(`'${WS.key}'를 단어장에서 뺄까요? 복습 기록도 같이 지워져요.`)) return;
  delete S.vocab[WS.key]; save(); closeSheet(); refreshUnder(); toast('뺐어요');
};
function refreshUnder() {
  if (location.hash.startsWith('#/song/') && SONG) drawSong();
  else if (location.hash.startsWith('#/vocab')) drawVocabList();
}

/* ═════════ 단어장 ═════════ */
let VF = { q: '', f: 'all', sid: '' };
function viewVocab() {
  const all = vocabList();
  view.innerHTML = `<header class="top"><div><div class="eyebrow">WORDBOOK</div><h1 class="page-h">단어장</h1></div><span class="count small muted">${all.length}개</span></header>
    ${all.length ? `<div class="search"><input class="input" id="vq" type="search" placeholder="단어, 읽기, 뜻으로 찾기" value="${esc(VF.q)}"></div>
    <div class="chips scroll" id="vf">${[['all', '전체'], ['new', '새 단어'], ['learn', '외우는 중'], ['done', '다 외움']].map(([k, l]) => `<button class="chip ${VF.f === k ? 'on' : ''}" data-act="vf" data-f="${k}">${l}</button>`).join('')}
    ${S.songs.length > 1 ? `<select class="input chip" id="vs" style="width:auto;height:34px;padding:0 12px"><option value="">모든 노래</option>${S.songs.map(s => `<option value="${s.id}" ${VF.sid === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>` : ''}</div>
    <div class="card" style="padding:2px 16px;margin-top:14px" id="vlist"></div>`
    : `<div class="empty"><div class="paper-card" style="transform:rotate(1.5deg)">単語帳<br><span class="muted small">아직 비어 있어요</span></div><h2>단어장이 비어 있어요</h2><p>노래의 '단어 뽑기'에서 모르는 단어를 체크해서 넣어 보세요.</p><a class="btn primary" href="#/">노래로 가기</a></div>`}`;
  if (!all.length) return;
  $('#vq').oninput = e => { VF.q = e.target.value.trim(); drawVocabList(); };
  if ($('#vs')) $('#vs').onchange = e => { VF.sid = e.target.value; drawVocabList(); };
  drawVocabList();
}
ACT.vf = el => { VF.f = el.dataset.f; $$('#vf .chip').forEach(c => c.classList.toggle('on', c === el)); drawVocabList(); };
function drawVocabList() {
  const box = $('#vlist'); if (!box) return viewVocab();
  const q = VF.q.toLowerCase();
  let list = vocabList().filter(v => {
    if (VF.f === 'new' && !isNew(v)) return false;
    if (VF.f === 'learn' && (isNew(v) || isMastered(v))) return false;
    if (VF.f === 'done' && !isMastered(v)) return false;
    if (VF.sid && !v.ex.some(x => x.sid === VF.sid)) return false;
    if (q && !(v.k + ' ' + v.r + ' ' + v.m).toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => b.added - a.added);
  if (!list.length) { box.innerHTML = `<div class="empty" style="padding:26px 0"><p>맞는 단어가 없어요.</p></div>`; return; }
  box.innerHTML = list.map(v => {
    const lv = Math.min(5, v.box || 0);
    return `<div class="vrow" data-act="vword" data-key="${esc(v.k)}"><div class="wj">${esc(v.k)}${v.r && v.r !== v.k ? `<small>${esc(v.r)}</small>` : ''}</div>
      <div><div class="wk ${v.m ? '' : 'none'}">${esc(v.m || '뜻을 적어 주세요')}</div>${v.ex[0] ? `<div class="src"><svg class="ic xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>${esc(songName(v.ex[0].sid))}</div>` : ''}</div>
      <div class="meter ${isMastered(v) ? 'done' : ''}" title="외운 정도 ${lv}/5">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= lv ? 'f' : ''}"></i>`).join('')}</div></div>`;
  }).join('');
}
ACT.vword = el => {
  const v = S.vocab[el.dataset.key]; if (!v) return;
  SONG = null;
  wordSheet({ key: v.k, s: v.ex[0]?.s || v.k, r: v.r, e: DICT ? lookup(v.k) : null }, null);
};

/* ═════════ 퀴즈 ═════════ */
const MODES = [
  ['mix', '混', '섞어서', '여러 문제를 골고루'],
  ['mean', '意', '뜻 맞히기', '단어 보고 뜻 고르기'],
  ['read', '読', '읽기 맞히기', '한자 읽는 법 고르기'],
  ['blank', '歌', '가사 빈칸', '가사 속 빈칸 채우기'],
  ['card', '札', '카드 넘기기', '보고 떠올리고 스스로 채점'],
  ['rev', '逆', '거꾸로', '뜻 보고 일본어 고르기'],
];
function viewQuiz() {
  const c = todayCounts(), all = vocabList();
  const mastered = all.filter(isMastered).length;
  if (!all.length) {
    view.innerHTML = `<header class="top"><div><div class="eyebrow">QUIZ</div><h1 class="page-h">퀴즈</h1></div></header>
      <div class="empty"><div class="paper-card" style="text-align:center;display:grid;place-items:center"><span class="stamp round" style="font-size:22px">問題</span></div><h2>먼저 단어를 모아 주세요</h2><p>노래에서 모르는 단어를 단어장에 넣으면 여기서 퀴즈로 외울 수 있어요.</p><a class="btn primary" href="#/">노래로 가기</a></div>`;
    return;
  }
  const m = S.settings.mode;
  view.innerHTML = `<header class="top"><div><div class="eyebrow">QUIZ</div><h1 class="page-h">퀴즈</h1></div><span class="small muted">연속 ${streak()}일</span></header>
    <div class="qhero"><div class="qstat hot"><div class="eyebrow">복습</div><div class="n">${c.due}</div></div>
      <div class="qstat"><div class="eyebrow">새 단어</div><div class="n">${c.fresh}</div></div>
      <div class="qstat"><div class="eyebrow">다 외움</div><div class="n">${mastered}</div></div></div>
    <div class="sec-h" style="margin-top:6px"><h2>문제 방식</h2></div>
    <div class="modes">${MODES.map(([k, kj, t, d]) => `<button class="mode ${m === k ? 'on' : ''}" data-act="mode" data-m="${k}"><div class="mk-k">${kj}</div><b>${t}</b><span>${d}</span></button>`).join('')}</div>
    <div class="start-wrap">${c.due + c.fresh
      ? `<button class="btn red block" data-act="startQuiz" style="height:56px;font-size:17px">오늘 단어 ${Math.min(20, c.due + c.fresh)}개 시작</button>`
      : `<div class="hint" style="margin-bottom:12px"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></svg><div>오늘 외울 단어를 다 했어요. 내일 다시 복습할 단어가 나와요.</div></div><button class="btn primary block" data-act="startQuiz" data-extra="1" style="height:56px">그래도 10문제 더 풀기</button>`}</div>`;
}
ACT.mode = el => { S.settings.mode = el.dataset.m; save(); $$('.mode').forEach(b => b.classList.toggle('on', b === el)); };
ACT.startQuiz = async el => {
  if (!DICT) { view.innerHTML = loadingHTML('문제를 준비하는 중…'); try { await loadDict(); } catch (e) { return failLoad(e); } }
  const all = vocabList();
  let cards;
  if (el.dataset.extra) cards = sample(all.filter(v => v.seen).length >= 4 ? all.filter(v => v.seen) : all, 10);
  else {
    const due = all.filter(isDue).sort((a, b) => a.due - b.due);
    const c = todayCounts();
    const fresh = all.filter(isNew).sort((a, b) => a.added - b.added).slice(0, c.fresh);
    cards = [...due, ...shuffle(fresh)].slice(0, 20);
    shuffle(cards);
  }
  QUIZ = { queue: cards.map(v => ({ k: v.k, retry: false })), i: 0, total: cards.length, right: 0, wrongKeys: new Set(), mode: S.settings.mode, answered: false };
  go('#/play');
};

let QUIZ = null;
function viewPlay() {
  if (!QUIZ) return go('#/quiz');
  if (QUIZ.i >= QUIZ.queue.length) return drawResult();
  const item = QUIZ.queue[QUIZ.i], v = S.vocab[item.k];
  if (!v) { QUIZ.i++; return viewPlay(); }
  const q = makeQuestion(v);
  QUIZ.cur = { v, q, item };
  QUIZ.answered = false;
  const done = Math.min(QUIZ.i, QUIZ.total);
  let h = `<div class="play"><div class="play-top"><button class="icon-btn" data-act="quitQuiz" aria-label="그만하기"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
    <div class="prog"><i style="width:${(done / Math.max(1, QUIZ.queue.length)) * 100}%"></i></div><span class="num">${QUIZ.i + 1}/${QUIZ.queue.length}</span></div>
    <div class="qcard" id="qcard"><div class="ask">${q.ask}</div>${q.prompt}</div>`;
  if (q.type === 'card') {
    h += `<div id="flipArea"><div class="flip-hint" style="text-align:center">뜻을 떠올린 다음 카드를 눌러 확인하세요</div>
      <div class="next-row"><button class="btn primary block" data-act="flip" style="height:54px">뜻 보기</button></div></div>`;
  } else {
    h += `<div class="opts ${q.type === 'read' ? 'two' : ''}">${q.opts.map((o, i) => `<button class="opt ${q.jpOpts ? 'jp' : ''}" data-act="answer" data-i="${i}"><span class="key">${i + 1}</span><span>${esc(o)}</span></button>`).join('')}</div>`;
  }
  h += `<div id="after"></div><div class="kbd-hint">${q.type === 'card' ? 'Space 뜻 보기 · 1 몰라요 · 2 알아요' : '숫자 키 1~4로 고르고 Enter로 다음'}</div></div>`;
  view.innerHTML = h;
  if (q.type === 'card') $('#qcard').onclick = () => ACT.flip();
  document.onkeydown = e => {
    if (!QUIZ || !location.hash.startsWith('#/play')) return;
    if (QUIZ.answered && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); nextQ(); return; }
    if (q.type === 'card') {
      if (!$('#qcard').classList.contains('flipped') && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); ACT.flip(); }
      else if ($('#qcard').classList.contains('flipped') && !QUIZ.answered && (e.key === '1' || e.key === '2')) selfGrade(e.key === '2');
      return;
    }
    const n = +e.key; if (n >= 1 && n <= q.opts.length && !QUIZ.answered) answer(n - 1);
  };
}
function lineWithBlank(ex) {
  const i = ex.line.indexOf(ex.s);
  if (i < 0) return null;
  return esc(ex.line.slice(0, i)) + '<span class="blank">　</span>' + esc(ex.line.slice(i + ex.s.length));
}
function makeQuestion(v) {
  const kinds = ['mean'];
  if (hasKanji(v.k) && v.r && v.r !== v.k) kinds.push('read');
  const ex = v.ex.find(x => x.line && x.line.includes(x.s) && x.line.length > x.s.length + 1);
  if (ex) kinds.push('blank');
  if (v.m) kinds.push('rev');
  let type = QUIZ.mode;
  if (type === 'mix') type = isNew(v) ? 'mean' : kinds[Math.floor(Math.random() * kinds.length)];
  if (!v.m && (type === 'mean' || type === 'rev')) type = kinds.includes('read') ? 'read' : ex ? 'blank' : 'card';
  if (type === 'read' && !kinds.includes('read')) type = v.m ? 'mean' : 'card';
  if (type === 'blank' && !ex) type = v.m ? 'mean' : 'card';
  const P = pool();
  const others = vocabList().filter(o => o.k !== v.k);
  const ans = firstMeaning(v.m);
  const pick = (cands, n, bad) => { const seen = new Set([bad]); const out = []; for (const c of shuffle(cands)) { if (c && !seen.has(c)) { seen.add(c); out.push(c); if (out.length >= n) break; } } return out; };
  const fillFromPool = (field, same, n, bad, fit) => {
    const src = (same && P.byPos[v.pos]) || P.all;
    const arr = []; for (let t = 0; t < 80 && arr.length < n * 4 + 8; t++) { const it = src[Math.random() * src.length | 0]; if (!fit || fit(it)) arr.push(it[field]); }
    return pick(arr, n, bad);
  };
  const mcq = (correct, mine, fromPool) => {
    const d = pick(mine, 2, correct);
    const more = fromPool(3 - d.length, [correct, ...d]);
    const opts = shuffle([correct, ...d, ...more].slice(0, 4));
    return { opts, correct: opts.indexOf(correct) };
  };
  const big = `<div class="qword">${esc(v.k)}</div>`;
  if (type === 'mean') {
    const r = mcq(ans, others.map(o => firstMeaning(o.m)), (n, bad) => fillFromPool('m', true, n + 3, null).filter(x => !bad.includes(x)).slice(0, n));
    return { type, ask: '무슨 뜻일까요?', prompt: big + `<div class="qread">${isNew(v) && v.r !== v.k ? esc(v.r) : ''}</div>`, ...r };
  }
  if (type === 'read') {
    const len = v.r.length;
    const r = mcq(v.r, others.filter(o => hasKanji(o.k)).map(o => o.r), (n, bad) => {
      const muts = mutate(v.r).filter(x => !bad.includes(x));
      const fromP = fillFromPool('r', false, n * 2, null, it => Math.abs(it.r.length - len) <= 1 && it.r !== it.k).filter(x => !bad.includes(x));
      return [...muts.slice(0, 1), ...fromP].filter((x, i, a) => a.indexOf(x) === i).slice(0, n);
    });
    return { type, ask: '어떻게 읽을까요?', prompt: big + `<div class="qhint">${esc(ans)}</div>`, jpOpts: true, ...r };
  }
  if (type === 'blank') {
    const sameSong = others.filter(o => o.ex.some(x => x.sid === ex.sid)).map(o => o.ex.find(x => x.sid === ex.sid).s);
    const r = mcq(ex.s, sameSong.concat(others.map(o => o.k)), (n, bad) => fillFromPool('k', true, n + 3, null).filter(x => !bad.includes(x)).slice(0, n));
    return { type, ask: '빈칸에 들어갈 말은?', prompt: `<div class="qline">${lineWithBlank(ex)}</div><div class="qhint">${ans ? '뜻: ' + esc(ans) : ''}${ans ? ' · ' : ''}<svg class="ic xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg> ${esc(songName(ex.sid))}</div>`, jpOpts: true, ...r };
  }
  if (type === 'rev') {
    const r = mcq(v.k, others.map(o => o.k), (n, bad) => fillFromPool('k', true, n + 3, null).filter(x => !bad.includes(x)).slice(0, n));
    return { type, ask: '일본어로 하면?', prompt: `<div class="qword ko">${esc(ans)}</div>`, jpOpts: true, ...r };
  }
  return { type: 'card', ask: '뜻을 떠올려 보세요', prompt: big + `<div class="qread" id="cardBack"></div>` };
}
function mutate(r) { // 헷갈리기 쉬운 읽기 만들기 (탁음·장음·촉음)
  const D = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
  const R = Object.fromEntries(Object.entries(D).map(([a, b]) => [b, a]));
  const out = [];
  for (let i = 0; i < r.length; i++) { const c = r[i]; if (D[c] || R[c]) out.push(r.slice(0, i) + (D[c] || R[c]) + r.slice(i + 1)); }
  const m = r.match(/^(.+?)(う|い)(.*)$/); if (m) out.push(m[1] + m[3]); // 장음 빼기
  if (r.includes('っ')) out.push(r.replace('っ', '')); else if (r.length > 2) out.push(r.slice(0, 1) + 'っ' + r.slice(1));
  return shuffle(out.filter(x => x && x !== r));
}
ACT.answer = el => answer(+el.dataset.i);
function answer(i) {
  if (QUIZ.answered) return;
  QUIZ.answered = true;
  const { q, v, item } = QUIZ.cur;
  const ok = i === q.correct;
  $$('.opt').forEach((b, j) => { b.disabled = true; if (j === q.correct) b.classList.add('right'); else if (j === i) b.classList.add('wrong'); else b.classList.add('dim'); });
  finishQ(ok, v, item);
}
ACT.flip = () => {
  const card = $('#qcard'); if (!card || card.classList.contains('flipped')) return;
  card.classList.add('flipped');
  const v = QUIZ.cur.v;
  $('#cardBack').innerHTML = `${v.r && v.r !== v.k ? esc(v.r) + '<br>' : ''}<b style="font-family:var(--sans);color:var(--ink)">${esc(v.m || '(뜻 없음)')}</b>`;
  $('#flipArea').innerHTML = `<div class="opts two"><button class="opt" data-act="self" data-ok="0"><span class="key">1</span>몰랐어요</button><button class="opt" data-act="self" data-ok="1"><span class="key">2</span>알았어요</button></div>`;
};
ACT.self = el => selfGrade(el.dataset.ok === '1');
function selfGrade(ok) {
  if (QUIZ.answered) return; QUIZ.answered = true;
  $$('.opt').forEach(b => { b.disabled = true; b.classList.add((b.dataset.ok === '1') === ok ? (ok ? 'right' : 'wrong') : 'dim'); });
  finishQ(ok, QUIZ.cur.v, QUIZ.cur.item);
}
function finishQ(ok, v, item) {
  if (!item.retry) { // 다시 나온 문제는 기록에 두 번 세지 않아요
    if (!v.seen) v.firstSeen = Date.now();
    grade(v, ok); save();
    if (ok) QUIZ.right++;
  }
  if (!ok) { QUIZ.wrongKeys.add(v.k); if (!item.retry) QUIZ.queue.splice(Math.min(QUIZ.queue.length, QUIZ.i + 4), 0, { k: v.k, retry: true }); }
  $('#qcard').insertAdjacentHTML('beforeend', `<span class="stamp ${ok ? '' : 'ng'}">${ok ? '正解' : '残念'}</span>`);
  const ex = v.ex[0];
  $('#after').innerHTML = `<div class="reveal"><span class="rw">${esc(v.k)}</span>${v.r && v.r !== v.k ? `<span class="rr">${esc(v.r)}</span>` : ''}
    <div class="rm">${esc(v.m || '')}</div>${ex && ex.line ? `<div class="rl">${esc(ex.line).replace(esc(ex.s), `<span class="mk">${esc(ex.s)}</span>`)}</div>` : ''}</div>
    <div class="next-row"><button class="btn primary block" data-act="next" style="height:54px">${QUIZ.i + 1 >= QUIZ.queue.length ? '결과 보기' : '다음'}</button></div>`;
  if (ok) QUIZ.auto = setTimeout(() => { if (QUIZ && QUIZ.answered) nextQ(); }, 1500);
}
ACT.next = () => nextQ();
function nextQ() { clearTimeout(QUIZ.auto); QUIZ.i++; viewPlay(); window.scrollTo(0, 0); }
ACT.quitQuiz = () => { if (QUIZ.i > 0 && !confirm('그만할까요? 지금까지 푼 건 저장돼요.')) return; QUIZ = null; document.onkeydown = null; go('#/quiz'); };
function drawResult() {
  const { right, total, wrongKeys } = QUIZ;
  const pct = total ? right / total : 0;
  const stamp = pct >= .9 ? 'よく<br>できました' : pct >= .6 ? 'がんばり<br>ました' : 'もう<br>すこし';
  const missed = [...wrongKeys].map(k => S.vocab[k]).filter(Boolean);
  document.onkeydown = null;
  view.innerHTML = `<div class="play result"><span class="stamp round">${stamp}</span>
    <div class="score">${right}<small> / ${total}</small></div>
    <p>${pct >= .9 ? '완벽해요! 다음 복습 날짜가 뒤로 밀렸어요.' : pct >= .6 ? '좋아요. 틀린 단어는 곧 다시 나와요.' : '틀린 단어는 10분 뒤부터 다시 복습할 수 있어요.'}<br>연속 ${streak()}일째예요.</p>
    ${missed.length ? `<div class="card missed"><div class="eyebrow" style="margin-bottom:6px">다시 볼 단어</div>${missed.map(v => `<div class="vrow" data-act="vword" data-key="${esc(v.k)}"><div class="wj">${esc(v.k)}<small>${esc(v.r)}</small></div><div class="wk">${esc(v.m)}</div><span></span></div>`).join('')}</div>` : ''}
    <div class="chips" style="justify-content:center;margin-top:24px"><a class="btn ghost" href="#/">노래로</a><button class="btn primary" data-act="again">퀴즈 화면으로</button></div></div>`;
  QUIZ = null;
}
ACT.again = () => go('#/quiz');

/* ═════════ 기록 ═════════ */
function viewStats() {
  const all = vocabList(), mastered = all.filter(isMastered).length;
  const tot = Object.values(S.log).reduce((a, l) => ({ n: a.n + l.n, ok: a.ok + l.ok }), { n: 0, ok: 0 });
  // 이번 주 (월~일)
  const now = new Date(); const dow = (now.getDay() + 6) % 7;
  const mon = new Date(now); mon.setDate(now.getDate() - dow);
  const days = [...Array(7)].map((_, i) => { const d = new Date(mon); d.setDate(mon.getDate() + i); return d; });
  const wk = days.map(d => S.log[dateKey(d)] || { n: 0, ok: 0 });
  const max = Math.max(10, ...wk.map(l => l.n));
  const wkN = wk.reduce((a, l) => a + l.n, 0), wkOk = wk.reduce((a, l) => a + l.ok, 0);
  // 16주 도장 달력
  const cal = []; const end = new Date(mon); end.setDate(mon.getDate() + 6);
  const start = new Date(mon); start.setDate(mon.getDate() - 7 * 15);
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const k = dateKey(d), n = S.log[k]?.n || 0;
    cal.push(`<i class="${n >= 30 ? 'l3' : n >= 12 ? 'l2' : n > 0 ? 'l1' : ''} ${k === dateKey() ? 't' : ''}" title="${k} · ${n}문제"></i>`);
  }
  const songRows = S.songs.map(s => {
    const vs = all.filter(v => v.ex.some(x => x.sid === s.id));
    const m = vs.filter(isMastered).length, l = vs.filter(v => v.seen && !isMastered(v)).length;
    return { s, n: vs.length, m, l };
  }).filter(r => r.n);
  const knownN = Object.keys(S.known).length;
  const set = S.settings;
  view.innerHTML = `<header class="top"><div><div class="eyebrow">RECORD</div><h1 class="page-h">기록</h1></div></header>
  <div class="tiles3"><div class="tile3 ink"><div class="eyebrow">연속</div><div class="n">${streak()}<small>일</small></div></div>
    <div class="tile3"><div class="eyebrow">모은 단어</div><div class="n">${all.length}<small>개</small></div></div>
    <div class="tile3"><div class="eyebrow">다 외움</div><div class="n">${mastered}<small>개</small></div></div></div>

  <div class="sec-h"><h2>이번 주</h2><span class="count">${wkN}문제 · 정답률 ${wkN ? Math.round(wkOk / wkN * 100) : 0}%</span></div>
  <div class="card"><div class="bars">${wk.map((l, i) => `<div class="bar ${dateKey(days[i]) === dateKey() ? 'now' : ''}"><i style="height:${(l.n / max) * 100}%">${l.n ? `<em>${l.n}</em>` : ''}</i><span>${'월화수목금토일'[i]}</span></div>`).join('')}</div></div>

  <div class="sec-h"><h2>공부한 날</h2><span class="count">최근 16주 · 누적 ${tot.n}문제</span></div>
  <div class="card"><div class="cal">${cal.join('')}</div><div class="legend" style="margin-top:12px"><span>도장이 진할수록 많이 푼 날</span></div></div>

  ${songRows.length ? `<div class="sec-h"><h2>노래별 진도</h2><span class="count">빨강 다 외움 · 회색 외우는 중</span></div>
  <div class="card prog-rows">${songRows.map(r => `<div class="pr"><div class="ph"><span class="jp">${esc(r.s.title)}</span><span>${r.m}/${r.n}</span></div><div class="pbar"><i class="a" style="width:${r.m / r.n * 100}%"></i><i class="b" style="width:${r.l / r.n * 100}%"></i></div></div>`).join('')}</div>` : ''}

  <div class="sec-h"><h2>설정</h2></div>
  <div class="card" style="padding:4px 18px">
    <div class="set-row"><div><b>하루 새 단어</b><span>퀴즈에 하루에 새로 나오는 단어 수</span></div><select class="input" id="setNew">${[5, 10, 15, 20, 30].map(n => `<option ${set.newPerDay === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="set-row"><div><b>아는 단어</b><span>'알아요'로 숨긴 단어 ${knownN}개</span></div><button class="btn sm ghost" data-act="clearKnown" ${knownN ? '' : 'disabled'}>모두 다시 보기</button></div>
    <div class="set-row"><div><b>백업 내보내기</b><span>맥북 ↔ 폰으로 옮길 때 파일로 저장</span></div><button class="btn sm ghost" data-act="exportData">내보내기</button></div>
    <div class="set-row"><div><b>백업 가져오기</b><span>내보낸 파일로 덮어써요</span></div><button class="btn sm ghost" data-act="importData">가져오기</button><input type="file" id="importFile" accept="application/json,.json" hidden></div>
  </div>

  <div class="sec-h"><h2>만든 재료</h2></div>
  <div class="credits card">
    단어 나누기: <a href="https://github.com/takuyaa/kuromoji.js" target="_blank" rel="noopener">kuromoji.js</a> (Apache License 2.0), 사전 데이터 mecab-ipadic (NAIST).<br>
    한국어 뜻·읽기: <a href="https://www.npmjs.com/package/@langle/ja-ko" target="_blank" rel="noopener">@langle/ja-ko</a>, <a href="https://www.npmjs.com/package/@langle/ja" target="_blank" rel="noopener">@langle/ja</a> (CC BY-SA 4.0). 원자료: 위키낱말사전·영어 위키낱말사전(기여자들), JMdict (EDRDG), FrequencyWords. 일부 뜻은 AI가 쓴 것이라 틀릴 수 있어요. 앱에서는 형식을 줄이고 골라서 썼어요.<br>
    가사는 이 기기에만 저장돼요.
  </div>`;
  $('#setNew').onchange = e => { S.settings.newPerDay = +e.target.value; save(); toast('바꿨어요'); };
  $('#importFile').onchange = importFile;
}
ACT.clearKnown = () => { if (!confirm('숨긴 단어를 모두 다시 보이게 할까요?')) return; S.known = {}; save(); viewStats(); };
ACT.exportData = () => {
  const blob = new Blob([JSON.stringify({ app: 'utakotoba', v: 1, at: new Date().toISOString(), data: S })], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `utakotoba-backup-${dateKey()}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
ACT.importData = () => $('#importFile').click();
async function importFile(e) {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (j.app !== 'utakotoba' || !j.data) throw new Error('형식');
    if (!confirm('지금 기기의 노래·단어장을 백업 파일 내용으로 바꿀까요?')) return;
    S = { ...structuredClone(DEFAULT), ...j.data, settings: { ...DEFAULT.settings, ...(j.data.settings || {}) } };
    save(); toast('가져왔어요'); viewStats();
  } catch (err) { toast('이 앱의 백업 파일이 아니에요'); }
}

/* ───────── 시작 ───────── */
render();
// 사전은 미리 받아 두면 노래 화면이 바로 열려요
setTimeout(() => { loadDict().catch(() => {}); if (S.songs.length) getTokenizer().catch(() => {}); }, 600);
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
