# detoxicity

Встав текст або скріншот листування, і AI (Google Gemini) оцінить рівень токсичності від 0 до 100.
Результат показується на анімованій шкалі, його можна скачати картинкою PNG і надіслати «пацієнту».

## Як це влаштовано

- `index.html` — весь фронтенд (без збірки): ввід тексту / зображення, шкала на canvas, експорт PNG.
- `api/analyze.js` — serverless-функція Vercel. Тримає ключ Gemini у змінній оточення `GEMINI_API_KEY`
  і пересилає запит у Gemini. Ключ ніколи не потрапляє в браузер чи в репозиторій.
  Якщо модель перевантажена, функція пробує наступну зі списку.

## Деплой на Vercel

1. vercel.com → Add New → Project → імпортувати цей репозиторій (Framework Preset: Other, нічого не міняти).
2. Settings → Environment Variables → додати `GEMINI_API_KEY` = ключ з https://aistudio.google.com/apikey.
3. Deploy (або Redeploy, якщо ключ додано після першого деплою).

Необов'язкові змінні:
- `GEMINI_MODELS` — список моделей через кому (за замовчуванням `gemini-3.5-flash,gemini-3.6-flash,...`).
- `ALLOWED_ORIGINS` — з яких сайтів можна викликати API (за замовчуванням `https://bondarm.github.io`).

## GitHub Pages

Сторінка на `bondarm.github.io/detoxicity` теж працює: вона звертається до API на `https://detoxicity.vercel.app`.
Якщо Vercel видасть інший домен, поміняй `API_BASE` в `index.html`.

## Локальний запуск

```
npx vercel env pull .env.local   # один раз, щоб забрати ключ з Vercel
node dev-server.mjs              # http://localhost:3000
```
