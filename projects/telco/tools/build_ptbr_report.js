#!/usr/bin/env node
// Builds the Brazilian Portuguese report (churn_report_pt-BR.Report) from the English one.
//
// Publish to web does not support multiple-language reports, so the portfolio embeds two
// reports on the same semantic model. The English report is the source: this script copies
// its pages and visuals and, using tools/report-text.pt-BR.json,
//   - translates page names, titles, subtitles, alt text, slicer headers and textboxes;
//   - rebinds the six category columns to their "(pt-BR)" twins in the model, including
//     sorts, filters, color selectors and the decomposition tree's expanded path;
//   - renames every field for the visual (projection displayName), so axes, legends and
//     tooltips read in Portuguese.
// It stops with a list when any English text or category value has no translation.
//
// Usage:
//   node tools/build_ptbr_report.js          write churn_report_pt-BR.Report
//   node tools/build_ptbr_report.js --check  exit 1 if the pt-BR report is out of date
//   node tools/build_ptbr_report.js --publish-copy <folder outside the repo> \
//        --workspace "<workspace name>" --model-id <semantic model GUID> [--model-name churn_report]
//     write a copy bound live to the published semantic model. Open its .pbip in Power BI
//     Desktop and publish it to the same workspace: only the report is uploaded, on the
//     existing model. The copy holds workspace identifiers, so it must stay out of Git.
//
// Rerun after every change to the English report. Edit the pt-BR text in the JSON file,
// not in Power BI Desktop: the next build overwrites the pt-BR definition folder.

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'churn_report.Report');
const DST_NAME = 'churn_report_pt-BR';
const DST = path.join(ROOT, `${DST_NAME}.Report`);
const DICT = JSON.parse(fs.readFileSync(path.join(__dirname, 'report-text.pt-BR.json'), 'utf8'));

// Properties that hold text a viewer reads; each value needs an entry in DICT.text.
const TEXT_PROPS = new Set(['text', 'titleText', 'altText', 'displayName']);
const missing = new Set();

const unquote = v => (typeof v === 'string' && /^'.*'$/s.test(v) ? v.slice(1, -1).replace(/''/g, "'") : null);
const quote = s => `'${s.replace(/'/g, "''")}'`;

function translateText(s) {
  if (!(s in DICT.text)) { missing.add(`text: ${s}`); return s; }
  return DICT.text[s];
}

function translateValue(s) {
  if (!(s in DICT.values)) { missing.add(`category value: ${s}`); return s; }
  return DICT.values[s];
}

// "dim_contract.Contract" -> "dim_contract.Contract (pt-BR)"
function swapQueryRef(ref) {
  const dot = ref.indexOf('.');
  const col = ref.slice(dot + 1);
  return dot > 0 && col in DICT.columns ? `${ref.slice(0, dot + 1)}${DICT.columns[col]}` : ref;
}

// Translate the literal text of formatting properties: { properties: { text: { expr: { Literal: { Value: "'...'" } } } } }
function translateProperties(props) {
  for (const [key, val] of Object.entries(props)) {
    const lit = val && val.expr && val.expr.Literal;
    if (TEXT_PROPS.has(key) && lit) {
      const s = unquote(lit.Value);
      if (s !== null && s !== '') lit.Value = quote(translateText(s));
    }
  }
}

// Category values compared in color selectors: { Comparison: { Left: { Column }, Right: { Literal } } }
function translateComparisons(node) {
  if (Array.isArray(node)) return node.forEach(translateComparisons);
  if (!node || typeof node !== 'object') return;
  const cmp = node.Comparison;
  if (cmp && cmp.Left && cmp.Left.Column && cmp.Left.Column.Property in DICT.columns && cmp.Right && cmp.Right.Literal) {
    const s = unquote(cmp.Right.Literal.Value);
    if (s !== null) cmp.Right.Literal.Value = quote(translateValue(s));
  }
  Object.values(node).forEach(translateComparisons);
}

// The decomposition tree stores its expanded path as literal values per level.
function translateExpansion(states) {
  for (const state of states) {
    const levelCols = (state.levels || []).map(l => (l.queryRefs && l.queryRefs[0] ? l.queryRefs[0].split('.').slice(1).join('.') : null));
    const walk = (node, depth) => {
      for (const child of node.children || []) {
        if (levelCols[depth] in DICT.columns) {
          for (const iv of child.identityValues || []) {
            const s = iv.Literal ? unquote(iv.Literal.Value) : null;
            if (s !== null) iv.Literal.Value = quote(translateValue(s));
          }
        }
        walk(child, depth + 1);
      }
    };
    if (state.root) walk(state.root, 0);
    for (const level of state.levels || []) if (level.queryRefs) level.queryRefs = level.queryRefs.map(swapQueryRef);
  }
}

// Rebind columns: every { Column: { Property } } and every queryRef / nativeQueryRef string.
function swapColumns(node, parentKey) {
  if (Array.isArray(node)) return node.forEach(n => swapColumns(n, parentKey));
  if (!node || typeof node !== 'object') return;
  if (parentKey === 'Column' && node.Property in DICT.columns) node.Property = DICT.columns[node.Property];
  if (typeof node.queryRef === 'string') node.queryRef = swapQueryRef(node.queryRef);
  if (typeof node.nativeQueryRef === 'string' && node.nativeQueryRef in DICT.columns) node.nativeQueryRef = DICT.columns[node.nativeQueryRef];
  for (const [k, v] of Object.entries(node)) swapColumns(v, k);
}

function fieldProperty(field) {
  for (const kind of ['Column', 'Measure', 'HierarchyLevel']) if (field[kind]) return field[kind].Property || field[kind].Level;
  if (field.Aggregation) return field.Aggregation.Expression.Column.Property;
  return null;
}

// Rename each field for the visual, so axes, legends, headers and tooltips read in Portuguese.
function labelProjections(query) {
  for (const role of Object.values((query && query.queryState) || {})) {
    for (const p of role.projections || []) {
      if (p.displayName !== undefined) {
        if (!(p.displayName in DICT.displayNames)) missing.add(`display name: ${p.displayName}`);
        else p.displayName = DICT.displayNames[p.displayName];
        continue;
      }
      const prop = fieldProperty(p.field || {});
      if (prop in DICT.fieldLabels) p.displayName = DICT.fieldLabels[prop];
      else missing.add(`field label: ${prop}`);
    }
  }
}

// cardVisual reference labels: repeat the custom title on an entry whose selector is the label's
// own full selector (data wildcard, metadata and id). Desktop ignores a custom title set only on
// the "default" entry, or on the id alone, and shows the measure name: the English model name.
function addReferenceLabelTitles(objects) {
  const base = (objects.referenceLabelTitle || []).find(e => e.selector && e.selector.id === 'default');
  if (!base || !objects.referenceLabel) return;
  for (const label of objects.referenceLabel) {
    const id = label.selector && label.selector.id;
    if (!id || objects.referenceLabelTitle.some(e => e.selector && e.selector.id === id)) continue;
    const { titleContentType, titleText } = base.properties;
    if (titleText) objects.referenceLabelTitle.push({ properties: { titleContentType, titleText }, selector: JSON.parse(JSON.stringify(label.selector)) });
  }
}

function translateVisual(doc) {
  const v = doc.visual || {};
  translateComparisons(doc);
  if (v.expansionStates) translateExpansion(v.expansionStates);
  swapColumns(doc, null);
  labelProjections(v.query);
  for (const group of [v.objects, v.visualContainerObjects]) {
    for (const entries of Object.values(group || {})) {
      for (const entry of entries) {
        if (entry.properties) translateProperties(entry.properties);
        for (const para of (entry.properties && entry.properties.paragraphs) || []) {
          for (const run of para.textRuns || []) if (run.value) run.value = translateText(run.value);
        }
      }
    }
  }
  if (v.visualType === 'cardVisual' && v.objects) addReferenceLabelTitles(v.objects);
  return doc;
}

function translatePage(doc) {
  if (!(doc.displayName in DICT.pages)) missing.add(`page: ${doc.displayName}`);
  else doc.displayName = DICT.pages[doc.displayName];
  return doc;
}

// Build every output file in memory: relative path -> text, keeping each source file's line endings.
function build() {
  const out = new Map();
  const walkDir = rel => {
    for (const entry of fs.readdirSync(path.join(SRC, rel), { withFileTypes: true })) {
      const r = path.join(rel, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '.pbi') walkDir(r); continue; }
      if (r === '.platform') continue;
      const raw = fs.readFileSync(path.join(SRC, r), 'utf8');
      if (!r.endsWith('.json') || !r.startsWith('definition')) { out.set(r, raw); continue; }
      const eol = raw.includes('\r\n') ? '\r\n' : '\n';
      let doc = JSON.parse(raw);
      if (entry.name === 'visual.json') doc = translateVisual(doc);
      else if (entry.name === 'page.json') doc = translatePage(doc);
      let text = JSON.stringify(doc, null, 2).replace(/\n/g, eol);
      if (/\r?\n$/.test(raw)) text += eol;
      out.set(r, text);
    }
  };
  walkDir('');

  // Keep the pt-BR report's own Fabric identity across rebuilds; a new copy gets a new GUID.
  const platformPath = path.join(DST, '.platform');
  const src = JSON.parse(fs.readFileSync(path.join(SRC, '.platform'), 'utf8'));
  const existing = fs.existsSync(platformPath) ? JSON.parse(fs.readFileSync(platformPath, 'utf8')) : null;
  src.metadata.displayName = DST_NAME;
  src.config.logicalId = existing ? existing.config.logicalId : crypto.randomUUID();
  out.set('.platform', JSON.stringify(src, null, 2));
  return out;
}

const files = build();
if (missing.size) {
  console.error(`Missing pt-BR translations in tools/report-text.pt-BR.json (${missing.size}):`);
  for (const m of [...missing].sort()) console.error(`  ${m}`);
  process.exit(1);
}

const pbipPath = path.join(ROOT, `${DST_NAME}.pbip`);
const pbip = JSON.parse(fs.readFileSync(path.join(ROOT, 'churn_report.pbip'), 'utf8'));
pbip.artifacts = [{ report: { path: `${DST_NAME}.Report` } }];
const pbipText = JSON.stringify(pbip, null, 2) + '\n';

const argValue = name => {
  const i = process.argv.indexOf(name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
};

if (process.argv.includes('--publish-copy')) {
  const outDir = argValue('--publish-copy');
  const workspace = argValue('--workspace');
  const modelId = argValue('--model-id');
  const modelName = argValue('--model-name') || 'churn_report';
  if (!outDir || !workspace || !/^[0-9a-f-]{36}$/i.test(modelId || '')) {
    console.error('Usage: --publish-copy <folder> --workspace "<workspace name>" --model-id <semantic model GUID> [--model-name churn_report]');
    process.exit(1);
  }
  const target = path.resolve(outDir);
  let repo = ROOT;
  while (!fs.existsSync(path.join(repo, '.git')) && path.dirname(repo) !== repo) repo = path.dirname(repo);
  if (fs.existsSync(path.join(repo, '.git')) && !path.relative(repo, target).startsWith('..')) {
    console.error(`Refusing to write inside the Git repository (${repo}): the copy holds workspace identifiers.`);
    process.exit(1);
  }
  const pbirPath = 'definition.pbir';
  const pbir = JSON.parse(files.get(pbirPath));
  pbir.datasetReference = {
    byConnection: {
      connectionString: `Data Source=powerbi://api.powerbi.com/v1.0/myorg/${workspace};Initial Catalog=${modelName};Integrated Security=ClaimsToken;semanticModelId=${modelId}`
    }
  };
  files.set(pbirPath, JSON.stringify(pbir, null, 2));
  const reportDir = path.join(target, `${DST_NAME}.Report`);
  fs.rmSync(path.join(reportDir, 'definition'), { recursive: true, force: true });
  for (const [rel, text] of files) {
    const p = path.join(reportDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
  }
  fs.writeFileSync(path.join(target, `${DST_NAME}.pbip`), pbipText, 'utf8');
  console.log(`Wrote a live-connected copy to ${target}. Open ${DST_NAME}.pbip in Power BI Desktop and publish it to "${workspace}".`);
  process.exit(0);
}

if (process.argv.includes('--check')) {
  const stale = [];
  for (const [rel, text] of files) {
    const p = path.join(DST, rel);
    if (rel === '.platform') { if (!fs.existsSync(p)) stale.push(rel); continue; }
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) stale.push(rel);
  }
  if (stale.length) {
    console.error(`${DST_NAME}.Report is out of date (${stale.length} files). Run: node tools/build_ptbr_report.js`);
    process.exit(1);
  }
  console.log(`${DST_NAME}.Report is up to date.`);
  process.exit(0);
}

// Replace the definition folder so pages or visuals deleted from the English report disappear too.
fs.rmSync(path.join(DST, 'definition'), { recursive: true, force: true });
for (const [rel, text] of files) {
  const p = path.join(DST, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}
if (!fs.existsSync(pbipPath)) fs.writeFileSync(pbipPath, pbipText, 'utf8');
console.log(`Wrote ${DST_NAME}.Report (${files.size} files) and ${DST_NAME}.pbip.`);
