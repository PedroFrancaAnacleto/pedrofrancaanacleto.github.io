// Lê o widget público de atualizações do Goodreads e guarda, por livro, a última atualização de leitura
// (porcentagem ou página, comentário, data e link). O site lê o reading.json gerado aqui para mostrar
// o progresso e o comentário na tooltip da subcategoria.
//
// Uso: node .github/scripts/reading-status.mjs <reading.json anterior> <reading.json novo>
// Sem mudança nas atualizações, o arquivo novo sai igual ao anterior e a saída "changed" fica false.
// Se o Goodreads mudar o formato do widget ou recusar a leitura, o script falha sem apagar o que já existia.

import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';

const USER = '103227047';
const FEED = `https://www.goodreads.com/widgets/user_update_widget?num_updates=10&user=${USER}`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const [prevPath, outPath] = process.argv.slice(2);
if (!outPath) {
  console.error('Uso: node reading-status.mjs <anterior.json> <novo.json>');
  process.exit(2);
}

const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const text = html => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

// "December 18" ou "Dec 18, 2025" -> "2026-12-18". Sem ano, vale o ano corrente, a não ser que a data caia no futuro.
function isoDate(label, now = new Date()) {
  const m = /^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/.exec(label.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
  if (month < 0) return null;
  let year = m[3] ? Number(m[3]) : now.getUTCFullYear();
  if (!m[3] && Date.UTC(year, month, Number(m[2])) > now.getTime() + 2 * 864e5) year -= 1;
  return `${year}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

// Cada atualização do widget fica em <div class="update ...">: data em <p>, frase em .updateAction, link do status
function parse(html) {
  if (!html.includes('gr_reviews_widget')) throw new Error('O widget não veio no formato esperado.');
  const updates = [];
  for (const chunk of html.split(/<div class="update[\s"]/).slice(1)) {
    const action = /<div class="updateAction">([\s\S]*?)<\/div>/.exec(chunk);
    if (!action) continue;
    const body = action[1].replace(/<strong>[\s\S]*?<\/strong>/, '');
    const pct = /is (\d+)% done with\s*<a href="\/book\/show\/(\d+)[^"]*">([\s\S]*?)<\/a>([\s\S]*)$/.exec(body);
    const page = /is on page (\d+) of (\d+) of\s*<a href="\/book\/show\/(\d+)[^"]*">([\s\S]*?)<\/a>([\s\S]*)$/.exec(body);
    if (!pct && !page) continue;
    const status = /href="\/user_status\/show\/(\d+)"/.exec(chunk);
    const day = /<p>([^<]+)<\/p>/.exec(chunk);
    const [id, title, rest, progress, pages] = pct
      ? [pct[2], pct[3], pct[4], Number(pct[1]), null]
      : [page[3], page[4], page[5], Math.round(Number(page[1]) / Number(page[2]) * 100), [Number(page[1]), Number(page[2])]];
    updates.push({
      id,
      title: text(title),
      progress: Math.max(0, Math.min(100, progress)),
      ...(pages ? { page: pages[0], pages: pages[1] } : {}),
      comment: text(rest.replace(/^\s*:/, '')),
      date: day ? isoDate(text(day[1])) : null,
      status: status ? `https://www.goodreads.com/user_status/show/${status[1]}` : null
    });
  }
  return updates;
}

const read = p => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const previous = read(prevPath) || { updated: null, books: {} };

const res = await fetch(FEED, { headers: { 'User-Agent': 'portfolio-reading-status (GitHub Actions)' } });
if (!res.ok) throw new Error(`Goodreads respondeu ${res.status}.`);
const updates = parse(await res.text());

// O widget vem da mais recente para a mais antiga: a primeira de cada livro é a atual.
// Atualização já conhecida (mesmo link de status) mantém a data salva e recebe só edições do comentário.
const books = { ...previous.books };
const seen = new Set();
for (const u of updates) {
  if (seen.has(u.id)) continue;
  seen.add(u.id);
  const { id, ...entry } = u;
  const known = books[id] && books[id].status === entry.status;
  books[id] = known ? { ...entry, date: books[id].date || entry.date } : entry;
}

const changed = JSON.stringify(books) !== JSON.stringify(previous.books);
const out = changed ? { updated: new Date().toISOString(), books } : previous;
writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
console.log(`${updates.length} atualização(ões) de leitura no widget; ${changed ? 'reading.json mudou' : 'sem mudanças'}.`);
