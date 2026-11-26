/* pixiv random — クライアント側で完結する版 (GitHub Pages 対応) */
'use strict';

const PIXIV = 'https://www.pixiv.net';
const DECORATE = 'https://embed.pixiv.net/decorate.php?illust_id=';
const DEFAULT_UPPER_BOUND = 150000000;
const MAX_PROBE_ATTEMPTS = 200;  // サムネイル存在確認の試行上限
const MAX_META_CALLS = 50;       // プロキシ経由メタデータ取得の試行上限

/* --------------------------------------------------------------- */
/* CORSプロキシ (pixivのajaxはブラウザから直接読めないため)            */
/* 動いたものを覚えておき、次回はそこから順に試す                      */
/* --------------------------------------------------------------- */
const PROXIES = [
  {
    name: 'r.jina.ai',
    build: (u) => 'https://r.jina.ai/' + u,
    init: () => ({ headers: { 'x-return-format': 'text' } }),
  },
  {
    name: 'allorigins',
    build: (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u),
    init: () => ({}),
  },
  {
    name: 'codetabs',
    build: (u) => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u),
    init: () => ({}),
  },
];

let proxyIndex = 0;
try {
  proxyIndex = Number(localStorage.getItem('pixivrandom:proxy')) % PROXIES.length || 0;
} catch (_) { /* localStorageが使えない環境では常に先頭から */ }

function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text.trim());
  } catch (_) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {
      return null;
    }
  }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* プロキシを順番に試して pixiv の JSON を取る。失敗したら null */
async function fetchJsonViaProxy(url, timeoutMs = 15000) {
  for (let i = 0; i < PROXIES.length; i++) {
    const proxy = PROXIES[(proxyIndex + i) % PROXIES.length];
    try {
      const response = await fetchWithTimeout(proxy.build(url), proxy.init(), timeoutMs);
      if (!response.ok) continue;
      const data = parseJsonLoose(await response.text());
      if (!data) continue;
      proxyIndex = (proxyIndex + i) % PROXIES.length;
      try { localStorage.setItem('pixivrandom:proxy', String(proxyIndex)); } catch (_) {}
      return data;
    } catch (_) {
      /* 次のプロキシへ */
    }
  }
  return null;
}

/* --------------------------------------------------------------- */
/* 上限IDの取得 (抽選開始時に1回だけ。再抽選では使い回す)               */
/* --------------------------------------------------------------- */
async function getUpperBound() {
  const data = await fetchJsonViaProxy(`${PIXIV}/ajax/illust/discovery?mode=safe&max=18`);
  const ids = data && data.body && Array.isArray(data.body.illusts)
    ? data.body.illusts.map((item) => Number(item && item.id)).filter(Number.isFinite)
    : [];
  if (ids.length) {
    const bound = Math.max(...ids);
    try { localStorage.setItem('pixivrandom:upperBound', String(bound)); } catch (_) {}
    return bound;
  }
  let cached = 0;
  try { cached = Number(localStorage.getItem('pixivrandom:upperBound')); } catch (_) {}
  return Number.isFinite(cached) && cached > 0 ? cached : DEFAULT_UPPER_BOUND;
}

/* --------------------------------------------------------------- */
/* 存在確認: サムネイルimgはCORS制約を受けないので直接読める            */
/*  - onload  = 作品が存在する (匿名ではR-18は404になる=全年齢と判定可)  */
/*  - onerror = 削除済み/存在しない/R-18                                */
/* --------------------------------------------------------------- */
function probeByImage(id, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const done = (value) => {
      if (!settled) { settled = true; image.src = ''; resolve(value); }
    };
    image.onload = () => done(true);
    image.onerror = () => done(false);
    setTimeout(() => done(false), timeoutMs);
    image.src = DECORATE + id;
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function matchesRating(work, rating) {
  const restricted = Number(work && work.xRestrict) > 0;
  if (rating === 'r18') return restricted;
  if (rating === 'all_ages') return !restricted;
  return true;
}

function illustKind(body) {
  return Number(body && body.illustType) === 1 ? 'manga' : 'illust';
}

/* --------------------------------------------------------------- */
/* 抽選本体                                                          */
/* --------------------------------------------------------------- */
async function pickWork(type, rating, onProgress) {
  const upperBound = await getUpperBound();
  const boundForMessage = Number.isFinite(upperBound) ? upperBound : '?';

  let attempts = 0;   // 乱数を引いた回数
  let metaCalls = 0;  // プロキシ経由の取得回数

  for (;;) {
    if (attempts >= MAX_PROBE_ATTEMPTS || metaCalls >= MAX_META_CALLS) {
      throw new Error(
        `試行上限(${MAX_PROBE_ATTEMPTS}回)に達しました。条件を緩めるか、しばらく待ってからもう一度お試しください`
      );
    }
    attempts++;
    const id = 1 + Math.floor(Math.random() * upperBound);
    onProgress(attempts, metaCalls, boundForMessage);
    if (attempts > 1) await sleep(120); // 連打しすぎない程度の間隔

    if (type === 'novel') {
      /* 小説はサムネイル判定ができないのでメタデータで直接確認 */
      metaCalls++;
      const data = await fetchJsonViaProxy(`${PIXIV}/ajax/novel/${id}`);
      const body = data && !data.error ? data.body : null;
      if (body && matchesRating(body, rating)) {
        return { id, attempts, metaCalls, url: `${PIXIV}/novel/show.php?id=${id}` };
      }
      continue;
    }

    const existsAsImage = await probeByImage(id);
    if (existsAsImage) {
      /* 存在する & 匿名で見られる = 全年齢作品 */
      if (rating === 'r18') continue;               // R-18希望なのに全年齢 → 再抽選
      if (type === 'all') {
        return { id, attempts, metaCalls, url: `${PIXIV}/artworks/${id}` };
      }
      /* イラスト/漫画の区別が必要なときだけメタデータを取りに行く */
      metaCalls++;
      const data = await fetchJsonViaProxy(`${PIXIV}/ajax/illust/${id}`);
      const body = data && !data.error ? data.body : null;
      if (body && illustKind(body) === type) {
        return { id, attempts, metaCalls, url: `${PIXIV}/artworks/${id}` };
      }
      continue;
    }

    /* サムネが取れない = 削除済み/存在しない/R-18 のどれか */
    if (rating === 'all_ages') continue;            // 全年齢希望ならどのみち除外 → 再抽選
    metaCalls++;
    const data = await fetchJsonViaProxy(`${PIXIV}/ajax/illust/${id}`);
    const body = data && !data.error ? data.body : null;
    if (body && matchesRating(body, rating)) {
      if (type !== 'all' && illustKind(body) !== type) continue;
      return { id, attempts, metaCalls, url: `${PIXIV}/artworks/${id}` };
    }
  }
}

/* --------------------------------------------------------------- */
/* UI                                                               */
/* --------------------------------------------------------------- */
const button = document.querySelector('#pick');
const status = document.querySelector('#status');
const rating = document.querySelector('#rating');
const type = document.querySelector('#type');
const resultLink = document.querySelector('#result');

/* ポップアップブロック対策: クリック同時に窓を開けておく */
let popup = null;

function loadSettings() {
  try {
    const savedRating = localStorage.getItem('pixivrandom:rating');
    const savedType = localStorage.getItem('pixivrandom:type');
    if (savedRating) rating.value = savedRating;
    if (savedType) type.value = savedType;
  } catch (_) {}
}

function saveSettings() {
  try {
    localStorage.setItem('pixivrandom:rating', rating.value);
    localStorage.setItem('pixivrandom:type', type.value);
  } catch (_) {}
}

loadSettings();
rating.addEventListener('change', saveSettings);
type.addEventListener('change', saveSettings);

button.addEventListener('click', async () => {
  button.disabled = true;
  resultLink.hidden = true;
  status.textContent = '上限IDを確認しています…';
  popup = window.open('', '_blank');
  try {
    const work = await pickWork(
      type.value,
      rating.value,
      (attempts, metaCalls, upperBound) => {
        status.textContent =
          `作品を探しています… ${attempts} 回目の抽選 (上限 ${upperBound} / 検索 ${metaCalls} 回)`;
      }
    );
    status.textContent =
      `作品 ID ${work.id} を見つけました(${work.attempts} 回目の抽選、検索 ${work.metaCalls} 回)`;
    if (popup && !popup.closed) {
      popup.location.href = work.url;
    } else {
      window.open(work.url, '_blank', 'noopener');
    }
    resultLink.href = work.url;
    resultLink.textContent = `pixivで開く: ${work.url}`;
    resultLink.hidden = false;
  } catch (error) {
    if (popup && !popup.closed) popup.close();
    status.textContent = error.message || '作品を取得できませんでした';
  } finally {
    button.disabled = false;
  }
});
