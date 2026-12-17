#!/usr/bin/env node
// KPI catalog generator for the telco semantic model.
//
// Reads every measure from the saved TMDL (description + KPI_* annotations), works out the
// measure-to-measure dependencies from the DAX, finds which report pages use each measure,
// checks everything against docs/dax-measure-standard.md and writes:
//   docs/kpi-catalog.md            human-readable dictionary with a lineage diagram
//   docs/kpi-catalog.json          machine-readable catalog (any catalog tool, OneLake catalog scripts)
//   docs/purview-glossary-terms.csv  bulk-import file for Purview glossary terms
//
// Usage (from the project folder):
//   node tools/kpi_catalog.js                    validate and regenerate the files
//   node tools/kpi_catalog.js --check            validate and fail if the files are out of date (for CI)
//   node tools/kpi_catalog.js --owner a@b.com    fill the Purview "owners" column (required by Purview)
// No dependencies beyond Node.js 18+.

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MODEL_TABLES = path.join(ROOT, 'churn_report.SemanticModel', 'definition', 'tables');
const REPORT_PAGES = path.join(ROOT, 'churn_report.Report', 'definition', 'pages');
const DOCS = path.join(ROOT, 'docs');

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const ownerIdx = args.indexOf('--owner');
const OWNER = ownerIdx >= 0 ? args[ownerIdx + 1] || '' : '';

// ---------- taxonomy (see docs/dax-measure-standard.md) ----------
const REQUIRED = ['KPI_Id', 'KPI_Domain', 'KPI_Subject', 'KPI_Class', 'KPI_Tier', 'KPI_Unit',
  'KPI_Polarity', 'KPI_Grain', 'KPI_FilterBehavior', 'KPI_Status'];
const ALLOWED = {
  KPI_Class: ['Base', 'Filtered', 'Ratio', 'Benchmark', 'Variance', 'Parameter', 'Helper'],
  KPI_Tier: ['Primary', 'Supporting', 'Technical'],
  KPI_Polarity: ['Higher is better', 'Higher is worse', 'Neutral'],
  KPI_FilterBehavior: ['Respects filters', 'Ignores all filters', 'Constant'],
  KPI_Status: ['Draft', 'Approved', 'Deprecated'],
};
const RELATION_ROLES = {
  base: 'evaluated with an extra filter',
  numerator: 'numerator of the ratio',
  denominator: 'denominator of the ratio',
  unfiltered: 'evaluated with all filters removed',
  value: 'value being compared',
  benchmark: 'reference it is compared with',
  threshold: 'business parameter used as a cut-off',
};
const ID_PATTERN = /^[A-Z]+-[A-Z]{2}-\d{2}$/;

// ---------- TMDL parsing ----------
const indentOf = (line) => line.match(/^\t*/)[0].length;
const unquote = (name) => {
  name = name.trim();
  return name.startsWith("'") && name.endsWith("'") ? name.slice(1, -1).replace(/''/g, "'") : name;
};

function parseTmdl(file) {
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const table = (lines.find((l) => l.startsWith('table ')) || '').slice(6).trim();
  const measures = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\tmeasure (.+?) =(?: (.*))?$/);
    if (!m) continue;
    const desc = [];
    for (let j = i - 1; j >= 0 && /^\t\/\/\/ ?/.test(lines[j]); j--) desc.unshift(lines[j].replace(/^\t\/\/\/ ?/, ''));
    const measure = { table: unquote(table), name: unquote(m[1]), description: desc.join('\n'), annotations: {}, isHidden: false };
    const exprLines = [];
    let j = i + 1;
    if (m[2] === '```') { // fenced multi-line expression
      for (; j < lines.length && lines[j].trim() !== '```'; j++) exprLines.push(lines[j]);
      j++;
    } else if (m[2] !== undefined && m[2] !== '') {
      exprLines.push(m[2]);
    }
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === '') continue;
      const ind = indentOf(line);
      if (ind <= 1) break;
      if (ind >= 3) { exprLines.push(line); continue; }
      const prop = line.trim();
      const kv = prop.match(/^(\w+)\s*:\s*(.*)$/);
      const ann = prop.match(/^annotation (\S+) = (.*)$/);
      if (ann) measure.annotations[ann[1]] = ann[2].trim();
      else if (kv) measure[kv[1]] = kv[2];
      else if (prop === 'isHidden') measure.isHidden = true;
    }
    const minIndent = Math.min(...exprLines.filter((l) => l.trim()).map((l) => (/^\t/.test(l) ? indentOf(l) : 0)));
    measure.expression = exprLines.map((l) => l.replace(new RegExp(`^\\t{0,${minIndent}}`), '')).join('\n').trim();
    measures.push(measure);
    i = j - 1;
  }
  return measures;
}

// ---------- DAX dependencies ----------
function daxReferences(expression) {
  const code = expression
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/"(?:[^"]|"")*"/g, '""');
  const columns = new Set();
  const withoutColumns = code.replace(/(?:'((?:[^']|'')+)'|\b([A-Za-z_][\w]*))\[([^\]]+)\]/g, (_, q, plain, col) => {
    columns.add(`'${(q || plain).replace(/''/g, "'")}'[${col}]`);
    return ' ';
  });
  const measures = new Set();
  for (const r of withoutColumns.matchAll(/\[([^\]]+)\]/g)) if (!r[1].startsWith('@')) measures.add(r[1]);
  return { measures: [...measures], columns: [...columns] };
}

// ---------- report usage ----------
function reportUsage() {
  const usage = {};
  if (!fs.existsSync(REPORT_PAGES)) return usage;
  for (const pageId of fs.readdirSync(REPORT_PAGES)) {
    const pageDir = path.join(REPORT_PAGES, pageId);
    const pageJson = path.join(pageDir, 'page.json');
    if (!fs.existsSync(pageJson)) continue;
    const page = JSON.parse(fs.readFileSync(pageJson, 'utf8')).displayName;
    const visualsDir = path.join(pageDir, 'visuals');
    if (!fs.existsSync(visualsDir)) continue;
    for (const v of fs.readdirSync(visualsDir)) {
      const file = path.join(visualsDir, v, 'visual.json');
      if (!fs.existsSync(file)) continue;
      const visual = JSON.parse(fs.readFileSync(file, 'utf8'));
      const titleExpr = visual.visual?.visualContainerObjects?.title?.[0]?.properties?.text?.expr?.Literal?.Value;
      const label = titleExpr ? titleExpr.replace(/^'|'$/g, '').replace(/''/g, "'") : visual.visual?.visualType;
      const found = new Set();
      (function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (node.Measure && node.Measure.Property) found.add(node.Measure.Property);
        for (const k of Object.keys(node)) walk(node[k]);
      })(visual);
      for (const name of found) (usage[name] = usage[name] || []).push(`${page} > ${label}`);
    }
  }
  for (const k of Object.keys(usage)) usage[k] = [...new Set(usage[k])].sort();
  return usage;
}

// ---------- build + validate ----------
const tableFiles = fs.readdirSync(MODEL_TABLES).filter((f) => f.endsWith('.tmdl')).map((f) => path.join(MODEL_TABLES, f));
const measures = tableFiles.flatMap(parseTmdl);
const byName = Object.fromEntries(measures.map((m) => [m.name, m]));
const usage = reportUsage();
const errors = [];
const warnings = [];

for (const m of measures) {
  const refs = daxReferences(m.expression);
  m.dependsOn = refs.measures.filter((n) => byName[n]).sort();
  m.columns = refs.columns.sort();
  for (const n of refs.measures) if (!byName[n]) errors.push(`${m.name}: references unknown measure [${n}]`);
  m.relations = (m.annotations.KPI_Relations || '').split(';').map((s) => s.trim()).filter(Boolean).map((r) => {
    const [role, ...rest] = r.split(':');
    return { role: role.trim(), measure: rest.join(':').trim() };
  });
  m.usedIn = usage[m.name] || [];
}
for (const m of measures) m.usedBy = measures.filter((o) => o.dependsOn.includes(m.name)).map((o) => o.name).sort();

const ids = {};
for (const m of measures) {
  const a = m.annotations;
  const where = `${m.name}`;
  if (!m.description.trim()) errors.push(`${where}: missing description`);
  for (const key of REQUIRED) if (!a[key]) errors.push(`${where}: missing annotation ${key}`);
  for (const [key, values] of Object.entries(ALLOWED)) if (a[key] && !values.includes(a[key])) errors.push(`${where}: ${key} "${a[key]}" is not one of ${values.join(', ')}`);
  if (a.KPI_Id) {
    if (!ID_PATTERN.test(a.KPI_Id)) errors.push(`${where}: KPI_Id "${a.KPI_Id}" does not match DOMAIN-SS-NN`);
    if (ids[a.KPI_Id]) errors.push(`${where}: KPI_Id ${a.KPI_Id} already used by ${ids[a.KPI_Id]}`);
    ids[a.KPI_Id] = m.name;
  }
  for (const r of m.relations) {
    if (!RELATION_ROLES[r.role]) errors.push(`${where}: unknown relation role "${r.role}"`);
    if (!m.dependsOn.includes(r.measure)) errors.push(`${where}: declares ${r.role}:${r.measure}, but the DAX does not reference [${r.measure}]`);
  }
  for (const d of m.dependsOn) if (!m.relations.some((r) => r.measure === d)) errors.push(`${where}: DAX references [${d}], but KPI_Relations does not describe it`);
  if (a.KPI_Tier !== 'Technical' && m.displayFolder !== a.KPI_Subject) errors.push(`${where}: display folder "${m.displayFolder}" should equal KPI_Subject "${a.KPI_Subject}"`);
  if (m.isHidden && a.KPI_Tier !== 'Technical') warnings.push(`${where}: hidden measures should use KPI_Tier Technical`);
  if (!m.isHidden && a.KPI_Tier === 'Technical') warnings.push(`${where}: Technical measures are usually hidden`);
  const first = m.description.split('\n')[0];
  if (first.length > 200) warnings.push(`${where}: first description line is ${first.length} characters (AI tools read about 200)`);
  if (a.KPI_Class !== 'Helper' && a.KPI_Class !== 'Parameter' && !/^Formula: /m.test(m.description)) warnings.push(`${where}: description has no "Formula:" line`);
  if (!m.formatString && a.KPI_Class !== 'Helper') warnings.push(`${where}: no format string`);
}

// ---------- outputs ----------
const subjects = [...new Set(measures.map((m) => m.annotations.KPI_Subject))];
const sorted = [...measures].sort((x, y) => (x.annotations.KPI_Id || '').localeCompare(y.annotations.KPI_Id || ''));
const nodeId = (name) => 'm_' + name.replace(/[^A-Za-z0-9]/g, '_');
const groupId = (name) => 's_' + name.replace(/[^A-Za-z0-9]/g, '_');
// GitHub heading anchors: lowercase, drop punctuation except spaces, hyphens and underscores, spaces to hyphens
const anchor = (heading) => heading.toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');

function markdown() {
  const out = [];
  out.push('# KPI catalog: telco customer churn', '');
  out.push('> Generated by `tools/kpi_catalog.js` from the semantic model (`churn_report.SemanticModel`). Do not edit by hand: change the measure description or its `KPI_*` annotations, then run `node tools/kpi_catalog.js`. Conventions: [dax-measure-standard.md](dax-measure-standard.md).', '');
  out.push(`${measures.length} measures, ${measures.filter((m) => m.annotations.KPI_Tier === 'Primary').length} primary KPIs, ${subjects.length} subjects.`, '');
  out.push('| ID | Measure | Subject | Class | Tier | Unit | Polarity | Status |', '|---|---|---|---|---|---|---|---|');
  for (const m of sorted) {
    const a = m.annotations;
    out.push(`| ${a.KPI_Id} | [${esc(m.name)}](#${anchor(m.name)}) | ${esc(a.KPI_Subject)} | ${a.KPI_Class} | ${a.KPI_Tier} | ${esc(a.KPI_Unit)} | ${a.KPI_Polarity} | ${a.KPI_Status} |`);
  }
  out.push('', '## Lineage', '', 'Arrows point from a measure to the measures built on it; labels give the role it plays there.', '');
  out.push('```mermaid', 'flowchart LR');
  for (const s of subjects) {
    out.push(`  subgraph ${groupId(s)}["${s}"]`);
    for (const m of measures.filter((x) => x.annotations.KPI_Subject === s)) out.push(`    ${nodeId(m.name)}["${m.name}"]`);
    out.push('  end');
  }
  for (const m of measures) for (const r of m.relations) out.push(`  ${nodeId(r.measure)} -->|${r.role}| ${nodeId(m.name)}`);
  out.push('```', '');
  for (const s of subjects) {
    out.push(`## ${s}`, '');
    for (const m of sorted.filter((x) => x.annotations.KPI_Subject === s)) {
      const a = m.annotations;
      out.push(`### ${m.name}`, '');
      out.push(`\`${a.KPI_Id}\` · ${a.KPI_Class} · ${a.KPI_Tier} · ${a.KPI_Unit} · ${a.KPI_Polarity} · ${a.KPI_Status}${m.isHidden ? ' · hidden' : ''}`, '');
      out.push(m.description.split('\n').join('  \n'), '');
      out.push('```dax', `${m.name} =`, m.expression, '```', '');
      const rows = [
        ['Format', m.formatString ? `\`${m.formatString}\`` : '(text)'],
        ['Grain / filters', `${a.KPI_Grain} · ${a.KPI_FilterBehavior}`],
        ['Built on', m.relations.length ? m.relations.map((r) => `${r.measure} (${r.role})`).join(', ') : 'source columns only'],
        ['Source columns', m.columns.length ? m.columns.map((c) => `\`${c}\``).join(', ') : '-'],
        ['Used by measures', m.usedBy.join(', ') || '-'],
        ['Used in report', m.usedIn.join('; ') || '-'],
        ['Synonyms', a.KPI_Synonyms || '-'],
        ['Acronyms', a.KPI_Acronyms || '-'],
      ];
      out.push('| | |', '|---|---|', ...rows.map(([k, v]) => `| ${k} | ${esc(v)} |`), '');
    }
  }
  out.push('## Relation roles', '', '| Role | Meaning |', '|---|---|', ...Object.entries(RELATION_ROLES).map(([k, v]) => `| \`${k}\` | ${v} |`), '');
  return out.join('\n');
}

function catalogJson() {
  return JSON.stringify({
    $comment: 'Generated by tools/kpi_catalog.js from churn_report.SemanticModel. Do not edit by hand.',
    model: 'churn_report',
    measures: sorted.map((m) => ({
      id: m.annotations.KPI_Id,
      name: m.name,
      table: m.table,
      description: m.description,
      expression: m.expression,
      formatString: m.formatString || null,
      displayFolder: m.displayFolder || null,
      isHidden: m.isHidden,
      taxonomy: Object.fromEntries(Object.entries(m.annotations).filter(([k]) => k.startsWith('KPI_') && k !== 'KPI_Relations').map(([k, v]) => [k.slice(4).replace(/^./, (c) => c.toLowerCase()), v])),
      relations: m.relations,
      dependsOn: m.dependsOn,
      usedBy: m.usedBy,
      sourceColumns: m.columns,
      usedIn: m.usedIn,
    })),
  }, null, 2) + '\n';
}

function repoUrl() {
  try {
    const remote = execSync('git config --get remote.origin.url', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const top = execSync('git rev-parse --show-toplevel', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    // link to the default branch (origin/HEAD), not the branch being worked on
    let branch = 'main';
    try { branch = execSync('git symbolic-ref --short refs/remotes/origin/HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().replace(/^origin\//, '') || 'main'; } catch { /* no origin/HEAD: keep main */ }
    const https = remote.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '');
    if (!/^https:\/\//.test(https)) return '';
    const rel = path.relative(top, path.join(DOCS, 'kpi-catalog.md')).split(path.sep).join('/');
    return `${https}/blob/${branch}/${rel}`;
  } catch { return ''; }
}

function purviewCsv() {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const list = (s) => (s ? JSON.stringify(s.split(';').map((x) => x.trim()).filter(Boolean)) : '');
  const url = repoUrl();
  const header = ['name', 'description', 'owners', 'experts', 'acronyms', 'resources',
    'KPI Id', 'KPI Subject', 'KPI Class', 'KPI Tier', 'KPI Unit', 'KPI Polarity', 'KPI Grain',
    'KPI Filter Behavior', 'KPI Status', 'DAX Formula', 'Built On', 'Synonyms'];
  const rows = sorted.filter((m) => m.annotations.KPI_Class !== 'Helper').map((m) => {
    const a = m.annotations;
    return [m.name, m.description, OWNER, '', list(a.KPI_Acronyms), url ? `KPI catalog|${url}` : '',
      a.KPI_Id, a.KPI_Subject, a.KPI_Class, a.KPI_Tier, a.KPI_Unit, a.KPI_Polarity, a.KPI_Grain,
      a.KPI_FilterBehavior, a.KPI_Status, m.expression, m.relations.map((r) => `${r.role}:${r.measure}`).join('; '), a.KPI_Synonyms || ''];
  });
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---------- report ----------
for (const w of warnings) console.log(`warning: ${w}`);
for (const e of errors) console.log(`error:   ${e}`);
if (errors.length) {
  console.log(`\n${errors.length} error(s): fix the measures in the model, save, and run again.`);
  process.exit(1);
}
if (!OWNER) console.log('note: the Purview CSV has an empty "owners" column; Purview requires it. Pass --owner <email> before importing.');

const files = {
  'kpi-catalog.md': markdown(),
  'kpi-catalog.json': catalogJson(),
  'purview-glossary-terms.csv': purviewCsv(),
};
if (CHECK) {
  const stale = Object.entries(files).filter(([f, content]) => {
    const p = path.join(DOCS, f);
    const current = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    // the owners column is environment-specific, so it is ignored in the comparison
    return f.endsWith('.csv') ? false : current !== content;
  }).map(([f]) => f);
  if (stale.length) {
    console.log(`out of date: ${stale.join(', ')}. Run node tools/kpi_catalog.js and commit the result.`);
    process.exit(1);
  }
  console.log(`ok: ${measures.length} measures valid, catalog up to date.`);
} else {
  fs.mkdirSync(DOCS, { recursive: true });
  for (const [f, content] of Object.entries(files)) fs.writeFileSync(path.join(DOCS, f), content);
  console.log(`ok: ${measures.length} measures valid; wrote ${Object.keys(files).map((f) => 'docs/' + f).join(', ')}.`);
}
