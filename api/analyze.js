// Vercel serverless function: приймає текст або картинку, питає Gemini, повертає оцінку.
// Ключ береться з змінної оточення GEMINI_API_KEY і ніколи не потрапляє в браузер.

export const config = { maxDuration: 60 };

// Моделі пробуються по черзі: якщо одна перевантажена (503) або недоступна, беремо наступну.
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.1-flash-lite,gemini-flash-latest')
  .split(',').map(s => s.trim()).filter(Boolean);

// Звідки можна викликати API з браузера (крім самого Vercel-домену).
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://bondarm.github.io')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const MAX_TEXT = 12000;
const MAX_IMAGE_B64 = 4_000_000; // ~3 МБ картинки

const SYSTEM = `Ти — "detoxicity", суворий, але чесний аналізатор токсичності повідомлень.
Тобі дають текст або скріншот листування. Оціни, наскільки токсичний АВТОР повідомлень.
Якщо це скріншот чату з двома сторонами, оцінюй співрозмовника (вхідні повідомлення, зазвичай ліворуч або іншого кольору), а не власника телефону, якщо явно не видно інакше.
Враховуй: образи, приниження, пасивну агресію, злий сарказм, газлайтинг, маніпуляції, погрози, зверхність, знецінення. Мат сам по собі між друзями — не завжди токсичність.
Шкала: 0–10 янгол, 11–30 нормально, 31–55 є токсинчик, 56–80 токсично, 81–100 радіоактивно.
Відповідай українською. verdict — 1–2 дотепні речення з легким гумором про стиль спілкування (без образ за ознаками ідентичності).
reasons — до 3 коротких причин. quote — найтоксичніша фраза дослівно або порожній рядок.
Детокс-рецепт (мета — робити людей кращими, тон доброзичливий, без моралізаторства):
- rewrite — як автор міг би сказати те саме по суті, але без токсичності (1–3 речення, від першої особи автора, тією ж мовою, що й оригінал). Якщо score ≤ 15 — порожній рядок.
- tips — 2–3 короткі конкретні поради АВТОРУ, як спілкуватися здоровіше в цій ситуації (кожна до 120 символів). Якщо score ≤ 15 — порожній масив.
- reply — спокійна, впевнена відповідь, яку отримувач може надіслати у відповідь, щоб розрядити ситуацію і поставити межі (1–2 речення). Якщо score ≤ 15 — порожній рядок.
Якщо в матеріалі немає тексту для аналізу, постав score 0 і напиши про це у verdict.
Поверни ЛИШЕ JSON: {"score": ціле 0-100, "verdict": "…", "reasons": ["…"], "quote": "…", "rewrite": "…", "tips": ["…"], "reply": "…"}`;

const SYSTEM_SITUATION = `Ти — "detoxicity" у режимі «Оцінка ситуації»: спокійний і доброзичливий медіатор.
Користувач описує конфліктну чи напружену ситуацію своїми словами (і/або додає скріншот листування).
Опис односторонній, тож НЕ виносиш вироків людям і не називаєш когось токсиком. Оцінюєш саму ситуацію.
score — рівень напруги ситуації 0–100: 0–10 штиль, 11–30 легка напруга, 31–55 конфлікт назріває, 56–80 гаряче, 81–100 вибухонебезпечно.
Відповідай українською (або мовою користувача, якщо вона інша). Тон теплий, без моралізаторства.
verdict — 1–2 речення: нейтральний підсумок, що відбувається і чому напружено (можна з легкою, доброю іронією).
reasons — до 3 коротких пунктів: що підігріває конфлікт (з обох боків, якщо це видно).
quote — порожній рядок. rewrite — порожній рядок.
tips — 2–3 конкретні поради КОРИСТУВАЧУ, як обговорити це з іншою людиною (кожна до 120 символів).
reply — одна-дві фрази, з яких можна почати розмову спокійно (від першої особи користувача).
Якщо ситуація зовсім мирна, постав низький score, tips і reply можуть бути порожніми.
Поверни ЛИШЕ JSON: {"score": ціле 0-100, "verdict": "…", "reasons": ["…"], "quote": "", "rewrite": "", "tips": ["…"], "reply": "…"}`;

const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT']
  .map(category => ({ category, threshold: 'BLOCK_NONE' }));

function cors(req, res) {
  const origin = (req.headers.origin || '').toLowerCase();
  const self = req.headers.host ? `https://${req.headers.host}`.toLowerCase() : '';
  if (origin && (ALLOWED_ORIGINS.includes(origin) || origin === self || origin.endsWith('.vercel.app') || origin.startsWith('http://localhost'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

async function callGemini(model, key, parts, system) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      safetySettings: SAFETY,
      generationConfig: { responseMimeType: 'application/json', temperature: 0.4 }
    })
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(json.error?.message || `Gemini HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  const cand = json.candidates?.[0];
  const text = cand?.content?.parts?.map(p => p.text || '').join('');
  if (!text) {
    const err = new Error('AI не дав відповіді' + (json.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : cand?.finishReason ? ` (${cand.finishReason})` : ''));
    err.status = 422;
    throw err;
  }
  return text;
}

function parse(raw) {
  const m = raw.match(/\{[\s\S]*\}/);
  const data = JSON.parse(m ? m[0] : raw);
  return {
    score: Math.round(Math.min(100, Math.max(0, Number(data.score) || 0))),
    verdict: String(data.verdict || '').slice(0, 300),
    reasons: (Array.isArray(data.reasons) ? data.reasons : []).slice(0, 3).map(r => String(r).slice(0, 160)),
    quote: String(data.quote || '').slice(0, 200),
    rewrite: String(data.rewrite || '').slice(0, 400),
    tips: (Array.isArray(data.tips) ? data.tips : []).slice(0, 3).map(t => String(t).slice(0, 160)),
    reply: String(data.reply || '').slice(0, 300)
  };
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Тільки POST' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'На сервері не налаштовано GEMINI_API_KEY' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  const situation = body.mode === 'situation';
  const text = String(body.text || '').trim();
  if (text.length > MAX_TEXT) return res.status(413).json({ error: 'Текст задовгий' });

  const parts = [];
  if (body.image) {
    const { mime, data } = body.image;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mime || '') || typeof data !== 'string' || !data) {
      return res.status(400).json({ error: 'Непідтримуваний формат зображення' });
    }
    if (data.length > MAX_IMAGE_B64) return res.status(413).json({ error: 'Зображення завелике' });
    parts.push({ inline_data: { mime_type: mime, data } });
  }
  if (!text && !parts.length) return res.status(400).json({ error: 'Порожній запит' });

  let prompt;
  if (situation) {
    prompt = 'Оціни напругу цієї ситуації.' + (parts.length ? ' Скріншот листування додано.' : '') + (text ? '\n\nОпис від користувача:\n' + text : '');
  } else if (parts.length) {
    prompt = 'Оціни токсичність листування на цьому зображенні.' + (text ? '\n\nДодатковий текст/контекст від користувача:\n' + text : '');
  } else {
    prompt = 'Оціни токсичність цього повідомлення:\n\n' + text;
  }
  parts.push({ text: prompt });
  const system = situation ? SYSTEM_SITUATION : SYSTEM;

  let lastErr, quotaErr;
  const started = Date.now();
  for (const model of MODELS) {
    if (Date.now() - started > 40000) break; // не виходимо за ліміт часу функції
    try {
      const result = parse(await callGemini(model, key, parts, system));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ ...result, model });
    } catch (e) {
      lastErr = e;
      if (e.status === 429) quotaErr = e;
      // перевантаження, ліміт або модель недоступна — пробуємо наступну
      if ([404, 429, 500, 503].includes(e.status) || e instanceof SyntaxError || e.name === 'TimeoutError') continue;
      break;
    }
  }
  console.error('analyze failed:', lastErr?.status, lastErr?.message);
  if (quotaErr) {
    const daily = /per\s*day|PerDay|daily/i.test(quotaErr.message);
    return res.status(429).json({
      code: daily ? 'quota_daily' : 'quota_minute',
      error: daily
        ? 'Безкоштовний денний ліміт AI вичерпано 😵 Спробуй завтра: ліміт оновлюється щодня близько 10:00 за Києвом.'
        : 'Забагато запитів одночасно. Зачекай хвилинку і спробуй ще раз.'
    });
  }
  const busy = lastErr?.status === 503;
  return res.status(busy ? 503 : 502).json({
    code: busy ? 'busy' : 'error',
    error: busy ? 'AI зараз перевантажений, спробуй ще раз за хвилину.' : 'Не вдалося проаналізувати: ' + (lastErr?.message || 'невідома помилка')
  });
}
