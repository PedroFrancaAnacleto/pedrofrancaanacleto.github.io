// Lê os widgets públicos do Goodreads e grava reading.json, que o site usa nas tooltips das subcategorias.
// Para cada livro (pela id do Goodreads, o número em book/show/<id>):
//   - progress: a porcentagem da atualização de leitura mais recente;
//   - updates: as 3 últimas atualizações com comentário, da mais nova para a mais antiga;
//   - read: nota e resenha, quando o livro está na estante "read".
// O widget de atualizações só mostra as mais recentes, então o histórico se acumula a cada execução
// a partir do reading.json anterior. Uma atualização apagada no Goodreads também sai daqui.
//
// Datas: o widget só traz o dia, e no fuso do Goodreads (Pacífico, EUA), sem hora. Uma atualização feita depois
// das 21h no Brasil cai no dia seguinte por aqui e no mesmo dia por lá. Então a data vem do horário de Brasília:
// a atualização foi feita depois da execução anterior que não a viu (PREV_RUN, hora de início) e antes desta,
// e dentro do dia que o widget mostra; vale o dia de Brasília que ocupa a maior parte desse intervalo.
// A data de uma atualização já gravada não muda mais (corrigir à mão no reading.json também fica).
//
// Uso: [PREV_RUN=<ISO>] node .github/scripts/reading-status.mjs <reading.json anterior> <reading.json novo>
// Sem mudança, o arquivo novo sai igual ao anterior e a saída "changed" fica false.
// Se o widget de atualizações falhar, o script para sem apagar nada; se só a estante "read" falhar,
// as atualizações são gravadas e o que já se sabia sobre os livros lidos fica como estava.

import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';

const USER = '103227047';
const KEEP = 3;
const UPDATES = `https://www.goodreads.com/widgets/user_update_widget?num_updates=30&user=${USER}`;
// O Goodreads guarda a resposta da estante por widget_id: um número novo a cada execução evita uma cópia antiga
const READ_SHELF = `https://www.goodreads.com/review/custom_widget/${USER}.read?cover_position=left&cover_size=small&num_books=100&order=d&shelf=read&show_author=1&show_cover=1&show_rating=1&show_review=1&show_tags=0&show_title=1&sort=date_read&widget_id=${Date.now()}`;
const HEADERS = { 'User-Agent': 'portfolio-reading-status (GitHub Actions)' };
const LOCAL_TZ = 'America/Sao_Paulo';     // o dia que aparece no site
const WIDGET_TZ = 'America/Los_Angeles';  // o dia que o widget mostra
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const text = html => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const newer = (a, b) => (BigInt(a) > BigInt(b) ? -1 : 1); // ordena ids de status do maior (mais novo) para o menor

// "December 18" ou "Dec 18, 2025" -> "2026-12-18". Sem ano, vale o ano corrente, a não ser que a data caia no futuro.
export function isoDate(label, now = new Date()) {
  const m = /^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/.exec(label.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
  if (month < 0) return null;
  let year = m[3] ? Number(m[3]) : now.getUTCFullYear();
  if (!m[3] && Date.UTC(year, month, Number(m[2])) > now.getTime() + 2 * 864e5) year -= 1;
  return `${year}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

// Fusos: a diferença de um fuso para UTC num instante, o instante da meia-noite de um dia num fuso e o dia de um instante
const tzOffset = (t, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(new Date(t)).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
};
const midnight = (iso, tz) => {
  const [y, m, d] = iso.split('-').map(Number), guess = Date.UTC(y, m - 1, d);
  const t = guess - tzOffset(guess, tz);
  return guess - tzOffset(t, tz);
};
const dayOf = (t, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const nextDay = iso => new Date(Date.parse(iso + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);

// Dia de Brasília de uma atualização: o widget diz o dia no Pacífico; ela foi feita entre "after" e "before"
export function localDay(widgetDay, after = -Infinity, before = Infinity) {
  const dayStart = midnight(widgetDay, WIDGET_TZ), dayEnd = midnight(nextDay(widgetDay), WIDGET_TZ);
  let lo = Math.max(dayStart, after), hi = Math.min(dayEnd, before);
  if (!(lo < hi)) [lo, hi] = [dayStart, dayEnd]; // horários incoerentes: fica o dia inteiro do widget
  let best = null, most = -1;
  for (let t = lo; t < hi;) {
    const day = dayOf(t, LOCAL_TZ), end = Math.min(hi, midnight(nextDay(day), LOCAL_TZ));
    if (end - t > most) [best, most] = [day, end - t];
    t = end;
  }
  return best;
}

// Widget de atualizações: cada uma em <div class="update ...">. A data aparece só na primeira atualização
// de cada dia, então as seguintes herdam a última data vista. Devolve as atualizações de leitura e as ids
// de todos os status mostrados (para saber o que foi apagado).
export function parseUpdates(html, now) {
  if (!html.includes('gr_reviews_widget')) throw new Error('O widget de atualizações não veio no formato esperado.');
  const updates = [], shown = [];
  let day = null;
  for (const chunk of html.split(/<div class="update[\s"]/).slice(1)) {
    const header = /^[^>]*>\s*<p>([^<]+)<\/p>/.exec(chunk);
    if (header) day = isoDate(text(header[1]), now) || day;
    const status = /href="\/user_status\/show\/(\d+)"/.exec(chunk);
    if (status) shown.push(status[1]);
    const action = /<div class="updateAction">([\s\S]*?)<\/div>/.exec(chunk);
    if (!action || !status) continue;
    const body = action[1].replace(/<strong>[\s\S]*?<\/strong>/, '');
    const pct = /is (\d+)% done with\s*<a href="\/book\/show\/(\d+)[^"]*">([\s\S]*?)<\/a>([\s\S]*)$/.exec(body);
    const page = /is on page (\d+) of (\d+) of\s*<a href="\/book\/show\/(\d+)[^"]*">([\s\S]*?)<\/a>([\s\S]*)$/.exec(body);
    if (!pct && !page) continue;
    const [book, title, rest, progress, pages] = pct
      ? [pct[2], pct[3], pct[4], Number(pct[1]), null]
      : [page[3], page[4], page[5], Math.round(Number(page[1]) / Number(page[2]) * 100), [Number(page[1]), Number(page[2])]];
    updates.push({
      book,
      title: text(title),
      status: status[1],
      day, // dia no fuso do widget
      progress: Math.max(0, Math.min(100, progress)),
      ...(pages ? { page: pages[0], pages: pages[1] } : {}),
      comment: text(rest.replace(/^\s*:/, ''))
    });
  }
  return { updates, shown };
}

// Estante "read" (widget de estante, em JavaScript): nota pelas estrelas ativas, resenha como o Goodreads mostra
// (cortada em ~240 caracteres, terminando em "..."), id do livro pelo número da capa (books/<data>/<id>._S...)
export function parseReadShelf(js) {
  const m = /var widget_code = '([\s\S]*?)'\s*\n\s*var widget_div/.exec(js);
  if (!m) throw new Error('A estante "read" não veio no formato esperado.');
  const html = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\\'/g, "'");
  const read = {};
  for (const block of html.split(/gr_custom_each_container_\w+/).slice(1)) {
    const cover = /\/books\/\d+[a-z]?\/(\d+)\._S/.exec(block);
    const title = /gr_custom_title_\w+">\s*<a[^>]+href="(https:\/\/www\.goodreads\.com\/review\/show\/\d+)[^"]*">([\s\S]*?)<\/a>/.exec(block);
    if (!cover || !title) continue;
    const author = /gr_custom_author_\w+">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const review = /gr_custom_review_\w+">([\s\S]*?)<\/div>/.exec(block);
    const reviewText = review ? text(review[1]) : '';
    read[cover[1]] = {
      title: text(title[2]),
      author: author ? text(author[1]) : '',
      rating: (block.match(/gr_flat_red_star_active/g) || []).length,
      review: reviewText.replace(/\s*\.\.\.$/, ''),
      truncated: /\.\.\.$/.test(reviewText)
    };
  }
  return read;
}

// Junta o reading.json anterior com o que os widgets mostram agora.
// prevRun: início da execução anterior bem-sucedida (ms), now: agora (ms), para datar atualizações novas.
export function merge(previous, { updates, shown }, readShelf, { prevRun = null, now = Date.now() } = {}) {
  const books = {}, seenBefore = latestBefore(previous);
  for (const [id, b] of Object.entries(previous.books || {})) {
    // formato antigo (um comentário por livro) vira a lista de atualizações
    const old = b.updates || (b.status ? [{ status: b.status.split('/').pop(), date: b.date || null, progress: b.progress, comment: b.comment || '' }] : []);
    books[id] = { ...b, updates: old.map(u => ({ ...u, status: String(u.status).split('/').pop() })), progressAt: b.progressAt || (old[0] && String(old[0].status).split('/').pop()) || null };
    delete books[id].comment; delete books[id].date; delete books[id].status;
  }
  const oldest = shown.length ? shown.reduce((a, b) => (BigInt(a) < BigInt(b) ? a : b)) : null;
  // um status dentro do intervalo que o widget mostra, mas ausente dele, foi apagado no Goodreads
  const gone = s => oldest && BigInt(s) >= BigInt(oldest) && !shown.includes(s);
  for (const b of Object.values(books)) {
    b.updates = b.updates.filter(u => !gone(u.status));
    if (b.progressAt && gone(b.progressAt)) {
      b.progressAt = null;
      if (b.updates[0]) b.progress = b.updates[0].progress;
    }
  }
  for (const u of updates) {
    const b = books[u.book] || (books[u.book] = { title: u.title, progress: u.progress, progressAt: null, updates: [] });
    b.title = u.title;
    if (!b.progressAt || BigInt(u.status) >= BigInt(b.progressAt)) {
      b.progress = u.progress;
      b.progressAt = u.status;
    }
    const known = b.updates.find(x => x.status === u.status);
    // nova desde a execução anterior: id maior que todas as já vistas
    const fresh = prevRun && seenBefore !== null && BigInt(u.status) > seenBefore;
    const date = (known && known.date) || (u.day && localDay(u.day, fresh ? prevRun : -Infinity, now)) || null;
    const entry = { status: u.status, date, progress: u.progress, ...(u.pages ? { page: u.page, pages: u.pages } : {}), comment: u.comment };
    b.updates = [entry, ...b.updates.filter(x => x.status !== u.status)];
  }
  for (const b of Object.values(books)) {
    b.updates = b.updates.filter(u => u.comment).sort((x, y) => newer(x.status, y.status)).slice(0, KEEP);
  }
  if (readShelf) {
    for (const b of Object.values(books)) delete b.read;
    for (const [id, r] of Object.entries(readShelf)) {
      const { title, author, ...read } = r;
      const b = books[id] || (books[id] = { title, updates: [] });
      b.title = b.title || title;
      if (author) b.author = author;
      b.read = read;
    }
  }
  // mesma ordem de livros e de campos em toda execução, para comparar com o arquivo anterior
  const canon = b => Object.fromEntries(Object.entries({
    title: b.title, author: b.author, progress: b.progress, progressAt: b.progressAt, updates: b.updates, read: b.read
  }).filter(([, v]) => v !== undefined && v !== null));
  return Object.fromEntries(Object.keys(books).sort().map(id => [id, canon(books[id])]));
}

// maior id de status já visto (gravado em "latest"; em arquivos antigos, a maior id guardada)
export function latestBefore(previous) {
  if (previous.latest) return BigInt(previous.latest);
  const ids = Object.values(previous.books || {}).flatMap(b => [b.progressAt, ...(b.updates || []).map(u => u.status), b.status])
    .filter(Boolean).map(s => BigInt(String(s).split('/').pop()));
  return ids.length ? ids.reduce((a, b) => (a > b ? a : b)) : null;
}

async function get(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Goodreads respondeu ${res.status} em ${url.split('?')[0]}.`);
  return res.text();
}

async function main([prevPath, outPath]) {
  if (!outPath) {
    console.error('Uso: node reading-status.mjs <anterior.json> <novo.json>');
    process.exit(2);
  }
  const previous = prevPath && existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : { books: {} };
  const feed = parseUpdates(await get(UPDATES));
  let readShelf = null;
  try {
    readShelf = parseReadShelf(await get(READ_SHELF));
  } catch (e) {
    console.log(`::warning::Estante "read" não lida: ${e.message}`);
  }
  const prevRun = Date.parse(process.env.PREV_RUN || '') || null;
  const books = merge(previous, feed, readShelf, { prevRun });
  const seen = [latestBefore(previous), ...feed.shown.map(BigInt)].filter(x => x !== null);
  const latest = seen.length ? String(seen.reduce((a, b) => (a > b ? a : b))) : undefined;
  const changed = JSON.stringify(books) !== JSON.stringify(previous.books) || latest !== previous.latest || previous.version !== 2;
  const out = changed ? { version: 2, updated: new Date().toISOString(), latest, books } : previous;
  writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  console.log(`Execução anterior: ${prevRun ? new Date(prevRun).toISOString() : 'desconhecida'}.`);
  console.log(`${feed.updates.length} atualização(ões) de leitura, ${readShelf ? Object.keys(readShelf).length : '?'} livro(s) na estante "read"; ${changed ? 'reading.json mudou' : 'sem mudanças'}.`);
}

if (process.argv[1] && process.argv[1].endsWith('reading-status.mjs')) {
  await main(process.argv.slice(2));
}
