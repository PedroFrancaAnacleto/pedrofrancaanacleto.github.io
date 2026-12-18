#!/usr/bin/env node
// Star schema diagram for the telco semantic model.
//
// Reads the tables, columns and relationships from the saved TMDL and writes
// docs/star-schema.drawio.svg: an SVG image that also carries its draw.io model, so it renders
// on GitHub and in the portfolio and opens as an editable diagram in draw.io.
//
// Shown: every key (hidden from report users) and every visible column, in model order, with its
// data type; calculated columns in italics; cardinality and filter direction of each relationship.
// Left out: hidden helper columns (sort orders, load metadata) and the measures, which are listed
// in docs/kpi-catalog.md.
//
// Usage:
//   node tools/star_schema.js          write docs/star-schema.drawio.svg
//   node tools/star_schema.js --check  exit 1 if the diagram is out of date with the model
//
// Rerun after model changes. Edits made in draw.io are overwritten by the next run.

'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MODEL = path.join(ROOT, 'churn_report.SemanticModel', 'definition');
const OUT = path.join(ROOT, 'docs', 'star-schema.drawio.svg');

// What the model files do not say: placement, and each table's grain (from nb_gold_telco).
const LAYOUT = {
  left: ['dim_customer', 'dim_location'],
  right: ['dim_contract', 'dim_services', 'dim_churn'],
  fact: 'fact_customer',
  // x of the vertical segment of each relationship line, chosen so no two lines cross
  lane: { dim_customer: 470, dim_location: 430, dim_churn: 960, dim_services: 1020, dim_contract: 1080 }
};
const GRAIN = {
  fact_customer: 'Fact: one row per customer (Q3 snapshot)',
  dim_customer: 'One row per customer',
  dim_location: 'One row per distinct location',
  dim_contract: 'One row per contract, payment and offer combination',
  dim_services: 'One row per combination of services',
  dim_churn: 'One row per status, category and reason'
};
const TYPE = { int64: 'whole', double: 'decimal', decimal: 'decimal', string: 'text', dateTime: 'date', boolean: 'true/false' };

// ---- read the model -------------------------------------------------------------------------

function readTables() {
  const tables = {};
  for (const file of fs.readdirSync(path.join(MODEL, 'tables')).filter(f => f.endsWith('.tmdl')).sort()) {
    const lines = fs.readFileSync(path.join(MODEL, 'tables', file), 'utf8').split(/\r?\n/);
    let table = null;
    let cur = null;
    for (const line of lines) {
      let m = line.match(/^table (.+)$/);
      if (m) { table = { name: m[1].replace(/^'|'$/g, ''), columns: [], measures: 0 }; tables[table.name] = table; continue; }
      m = line.match(/^\tcolumn ('[^']+'|\S+)( =)?/);
      if (m) {
        cur = { name: m[1].replace(/^'|'$/g, ''), calculated: Boolean(m[2]), hidden: false, type: '' };
        table.columns.push(cur);
        continue;
      }
      if (/^\tmeasure /.test(line)) { table.measures++; cur = null; continue; }
      if (/^\t(partition|annotation|hierarchy)\b/.test(line)) { cur = null; continue; }
      if (!cur) continue;
      if (/^\t\tisHidden\s*$/.test(line)) cur.hidden = true;
      m = line.match(/^\t\tdataType: (\S+)/);
      if (m) cur.type = m[1];
    }
  }
  return tables;
}

function readRelationships() {
  const text = fs.readFileSync(path.join(MODEL, 'relationships.tmdl'), 'utf8');
  return text.split(/\r?\n(?=relationship )/).filter(b => b.startsWith('relationship ')).map(block => {
    const get = (k, d) => { const m = block.match(new RegExp(`\\t${k}: (.+)`)); return m ? m[1].trim() : d; };
    const split = ref => { const i = ref.indexOf('.'); return { table: ref.slice(0, i), column: ref.slice(i + 1).replace(/^'|'$/g, '') }; };
    return {
      from: split(get('fromColumn')), to: split(get('toColumn')),
      fromCardinality: get('fromCardinality', 'many'), toCardinality: get('toCardinality', 'one'),
      both: get('crossFilteringBehavior', 'oneDirection') === 'bothDirections'
    };
  });
}

// ---- geometry -------------------------------------------------------------------------------

const W = 1480, TOP = 100, HEAD = 46, ROW = 22, GAP = 30;
const DIM_W = 300, FACT_W = 360, LEFT_X = 60, FACT_X = 560, RIGHT_X = 1120;
const FONT = 'Segoe UI, Helvetica, Arial, sans-serif';
const COLORS = {
  fact: { fill: '#FEF3C7', stroke: '#CA8A04' },
  dim: { fill: '#F1F5F9', stroke: '#94A3B8' },
  ink: '#0F172A', soft: '#475569', rule: '#E2E8F0', badge: '#E5E7EB', line: '#475569'
};

function rowsOf(table, isFact) {
  const rows = [];
  for (const c of table.columns) {
    const isKey = /_key$/.test(c.name);
    if (c.hidden && !isKey) continue;
    rows.push({ name: c.name, type: TYPE[c.type] || c.type, key: isKey ? (isFact ? 'FK' : 'PK') : '', calculated: c.calculated });
  }
  rows.sort((a, b) => (b.key ? 1 : 0) - (a.key ? 1 : 0));
  if (isFact && table.measures) rows.push({ name: `${table.measures} measures: see the KPI dictionary`, type: '', key: '', note: true });
  return rows;
}

function place(tables) {
  const boxes = {};
  const stack = (names, x, w) => {
    let y = TOP;
    for (const name of names) {
      const rows = rowsOf(tables[name], false);
      boxes[name] = { name, x, y, w, h: HEAD + rows.length * ROW, rows, kind: 'dim' };
      y += boxes[name].h + GAP;
    }
    return y - GAP;
  };
  const leftBottom = stack(LAYOUT.left, LEFT_X, DIM_W);
  const rightBottom = stack(LAYOUT.right, RIGHT_X, DIM_W);
  const factRows = rowsOf(tables[LAYOUT.fact], true);
  boxes[LAYOUT.fact] = { name: LAYOUT.fact, x: FACT_X, y: TOP, w: FACT_W, h: HEAD + factRows.length * ROW, rows: factRows, kind: 'fact' };
  const legendY = boxes[LAYOUT.fact].y + boxes[LAYOUT.fact].h + 40;
  return { boxes, legendY, height: Math.max(leftBottom, rightBottom, legendY + 150) + 30 };
}

const rowY = (box, i) => box.y + HEAD + i * ROW + ROW / 2;

// ---- SVG ------------------------------------------------------------------------------------

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r = n => Math.round(n * 10) / 10;

function text(x, y, s, { size = 12, weight = 400, fill = COLORS.ink, anchor = 'start', italic = false } = {}) {
  return `<text x="${r(x)}" y="${r(y)}" font-family="${FONT}" font-size="${size}"${weight !== 400 ? ` font-weight="${weight}"` : ''}${italic ? ' font-style="italic"' : ''}${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''} fill="${fill}">${esc(s)}</text>`;
}

function boxSvg(b) {
  const c = COLORS[b.kind];
  const out = [
    `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" fill="#FFFFFF" stroke="${c.stroke}" stroke-width="1.5"/>`,
    `<path d="M${b.x + 8},${b.y} H${b.x + b.w - 8} A8,8 0 0 1 ${b.x + b.w},${b.y + 8} V${b.y + HEAD} H${b.x} V${b.y + 8} A8,8 0 0 1 ${b.x + 8},${b.y} Z" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.5"/>`,
    text(b.x + 12, b.y + 20, b.name, { size: 14, weight: 600 }),
    text(b.x + 12, b.y + 37, GRAIN[b.name] || '', { size: 11, fill: COLORS.soft })
  ];
  b.rows.forEach((row, i) => {
    const y = rowY(b, i);
    if (i > 0) out.push(`<line x1="${b.x + 1}" y1="${y - ROW / 2}" x2="${b.x + b.w - 1}" y2="${y - ROW / 2}" stroke="${COLORS.rule}" stroke-width="1"/>`);
    let x = b.x + 12;
    if (row.key) {
      out.push(`<rect x="${x}" y="${y - 7.5}" width="24" height="15" rx="3" fill="${COLORS.badge}"/>`);
      out.push(text(x + 12, y + 4, row.key, { size: 10, weight: 600, fill: COLORS.soft, anchor: 'middle' }));
      x += 32;
    }
    out.push(text(x, y + 4, row.name, { size: 12, italic: row.calculated || row.note, fill: row.note ? COLORS.soft : COLORS.ink }));
    if (row.type) out.push(text(b.x + b.w - 12, y + 4, row.type, { size: 11, fill: COLORS.soft, anchor: 'end' }));
  });
  return out.join('\n');
}

// End of a relationship line at an entity edge (x, y); d = direction the line travels into the entity.
const crowFoot = (x, y, d) => `<path d="M${x - 14 * d},${y} L${x},${y - 7} M${x - 14 * d},${y} L${x},${y} M${x - 14 * d},${y} L${x},${y + 7}" fill="none" stroke="${COLORS.line}" stroke-width="1.5"/>`;
const oneBar = (x, y, d) => `<path d="M${x - 8 * d},${y - 7} V${y + 7} M${x - 12 * d},${y - 7} V${y + 7}" fill="none" stroke="${COLORS.line}" stroke-width="1.5"/>`;
const arrow = (x, y, d) => `<path d="M${x - 5 * d},${y - 4.5} L${x + 4 * d},${y} L${x - 5 * d},${y + 4.5} Z" fill="${COLORS.line}"/>`;

function edges(rels, boxes) {
  return rels.map(rel => {
    const factSide = rel.from.table === LAYOUT.fact ? rel.from : rel.to;
    const dimSide = factSide === rel.from ? rel.to : rel.from;
    const factCard = factSide === rel.from ? rel.fromCardinality : rel.toCardinality;
    const fact = boxes[factSide.table];
    const dim = boxes[dimSide.table];
    const fy = rowY(fact, fact.rows.findIndex(x => x.name === factSide.column));
    const dy = rowY(dim, dim.rows.findIndex(x => x.name === dimSide.column));
    const onLeft = dim.x < fact.x;
    const fx = onLeft ? fact.x : fact.x + fact.w;
    const dx = onLeft ? dim.x + dim.w : dim.x;
    const lane = LAYOUT.lane[dim.name];
    const pts = fy === dy ? [[fx, fy], [dx, dy]] : [[fx, fy], [lane, fy], [lane, dy], [dx, dy]];
    const dFact = onLeft ? 1 : -1;            // direction into the fact
    const dDim = -dFact;                       // direction into the dimension
    const midX = (pts[pts.length - 2][0] + dx) / 2;
    const towardFact = onLeft ? 1 : -1;
    const svg = [
      `<path d="M${pts.map(p => `${r(p[0])},${r(p[1])}`).join(' L')}" fill="none" stroke="${COLORS.line}" stroke-width="1.5"/>`,
      factCard === 'many' ? crowFoot(fx, fy, dFact) : oneBar(fx, fy, dFact),
      oneBar(dx, dy, dDim),
      text(fx - 22 * dFact, fy - 6, factCard === 'many' ? '*' : '1', { size: 12, weight: 600, fill: COLORS.soft, anchor: 'middle' }),
      text(dx - 22 * dDim, dy - 6, '1', { size: 12, weight: 600, fill: COLORS.soft, anchor: 'middle' }),
      rel.both ? arrow(midX + 6 * towardFact, dy, towardFact) + arrow(midX - 6 * towardFact, dy, -towardFact) : arrow(midX, dy, towardFact)
    ];
    return { svg: svg.join('\n'), rel, factSide, dimSide, pts, factCard };
  });
}

function legendSvg(y) {
  const x = FACT_X, out = [];
  out.push(`<rect x="${x}" y="${y}" width="${FACT_W}" height="138" rx="8" fill="#FFFFFF" stroke="${COLORS.rule}" stroke-width="1"/>`);
  out.push(text(x + 14, y + 22, 'How to read', { size: 12, weight: 600 }));
  out.push(`<rect x="${x + 14}" y="${y + 34}" width="24" height="15" rx="3" fill="${COLORS.badge}"/>`);
  out.push(text(x + 26, y + 45, 'PK', { size: 10, weight: 600, fill: COLORS.soft, anchor: 'middle' }));
  out.push(text(x + 46, y + 46, 'Keys: xxHash64 of the dimension\'s attributes', { size: 11, fill: COLORS.soft }));
  out.push(text(x + 14, y + 68, 'Italics', { size: 11, italic: true }));
  out.push(text(x + 58, y + 68, 'Calculated column (DAX)', { size: 11, fill: COLORS.soft }));
  // samples drawn as dimension (left end) to fact (right end)
  const ly = y + 90;
  out.push(`<line x1="${x + 14}" y1="${ly}" x2="${x + 78}" y2="${ly}" stroke="${COLORS.line}" stroke-width="1.5"/>`, oneBar(x + 14, ly, -1), crowFoot(x + 78, ly, 1), arrow(x + 44, ly, 1));
  out.push(text(x + 92, ly + 4, 'Many to one; filters flow to the fact', { size: 11, fill: COLORS.soft }));
  const ly2 = y + 116;
  out.push(`<line x1="${x + 14}" y1="${ly2}" x2="${x + 78}" y2="${ly2}" stroke="${COLORS.line}" stroke-width="1.5"/>`, oneBar(x + 14, ly2, -1), oneBar(x + 78, ly2, 1), arrow(x + 52, ly2, 1), arrow(x + 40, ly2, -1));
  out.push(text(x + 92, ly2 + 4, 'One to one; filters flow both ways', { size: 11, fill: COLORS.soft }));
  return out.join('\n');
}

// ---- draw.io model (same geometry, so the file opens as an editable diagram) ------------------

function drawioModel(boxes, lines, height) {
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  const cell = (id, value, style, geo, extra = '') =>
    cells.push(`<mxCell id="${id}" value="${esc(value)}" style="${style}" ${extra}><mxGeometry ${geo} as="geometry"/></mxCell>`);
  cell('title', TITLE, `text;html=1;fontSize=18;fontStyle=1;fontColor=${COLORS.ink};align=left;verticalAlign=top;`, `x="40" y="24" width="900" height="26"`, 'vertex="1" parent="1"');
  cell('subtitle', SUBTITLE, `text;html=1;fontSize=12;fontColor=${COLORS.soft};align=left;verticalAlign=top;`, `x="40" y="52" width="1100" height="20"`, 'vertex="1" parent="1"');
  for (const b of Object.values(boxes)) {
    const c = COLORS[b.kind];
    cell(b.name, `${b.name}<br><span style="font-size:11px;font-weight:normal;color:${COLORS.soft}">${GRAIN[b.name] || ''}</span>`,
      `swimlane;html=1;startSize=${HEAD};fontSize=14;fontStyle=1;fontColor=${COLORS.ink};align=left;spacingLeft=12;verticalAlign=top;spacingTop=4;fillColor=${c.fill};strokeColor=${c.stroke};swimlaneFillColor=#FFFFFF;rounded=1;arcSize=3;collapsible=0;childLayout=stackLayout;horizontalStack=0;resizeParent=1;`,
      `x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"`, 'vertex="1" parent="1"');
    b.rows.forEach((row, i) => {
      const label = `${row.key ? `${row.key}  ` : ''}${row.name}${row.type ? `  (${row.type})` : ''}`;
      cell(`${b.name}__${i}`, label,
        `text;html=1;fontSize=12;align=left;verticalAlign=middle;spacingLeft=12;spacingRight=12;strokeColor=none;fillColor=none;fontColor=${row.note ? COLORS.soft : COLORS.ink};${row.calculated || row.note ? 'fontStyle=2;' : ''}`,
        `y="${HEAD + i * ROW}" width="${b.w}" height="${ROW}"`, `vertex="1" parent="${b.name}"`);
    });
  }
  lines.forEach((l, i) => {
    const fact = boxes[l.factSide.table], dim = boxes[l.dimSide.table];
    const src = `${fact.name}__${fact.rows.findIndex(x => x.name === l.factSide.column)}`;
    const tgt = `${dim.name}__${dim.rows.findIndex(x => x.name === l.dimSide.column)}`;
    const waypoints = l.pts.slice(1, -1).map(p => `<mxPoint x="${p[0]}" y="${p[1]}"/>`).join('');
    cells.push(`<mxCell id="rel${i}" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;strokeColor=${COLORS.line};strokeWidth=1.5;startArrow=${l.factCard === 'many' ? 'ERmany' : 'ERmandOne'};endArrow=ERmandOne;startFill=0;endFill=0;" edge="1" parent="1" source="${src}" target="${tgt}"><mxGeometry relative="1" as="geometry">${waypoints ? `<Array as="points">${waypoints}</Array>` : ''}</mxGeometry></mxCell>`);
  });
  return `<mxfile host="Electron" type="device"><diagram id="telco-star-schema" name="Star schema"><mxGraphModel dx="${W}" dy="${height}" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${W}" pageHeight="${height}" math="0" shadow="0"><root>${cells.join('')}</root></mxGraphModel></diagram></mxfile>`;
}

// ---- build ----------------------------------------------------------------------------------

const TITLE = 'Star schema: churn_report semantic model';
const SUBTITLE = 'Import mode from the lh_telco gold layer. One fact table and five dimensions; hidden helper columns and the measures are not shown.';

function build() {
  const tables = readTables();
  const rels = readRelationships();
  const { boxes, legendY, height } = place(tables);
  const lines = edges(rels, boxes);
  const svgBody = [
    `<rect x="0" y="0" width="${W}" height="${height}" fill="#FFFFFF"/>`,
    text(40, 42, TITLE, { size: 18, weight: 600 }),
    text(40, 66, SUBTITLE, { size: 12, fill: COLORS.soft }),
    ...lines.map(l => l.svg),
    ...Object.values(boxes).map(boxSvg),
    legendSvg(legendY)
  ].join('\n');
  const model = drawioModel(boxes, lines, height);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" content="${esc(model)}">\n<title>${esc(TITLE)}</title>\n${svgBody}\n</svg>\n`;
}

const svg = build();
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== svg) { console.error('docs/star-schema.drawio.svg is out of date. Run: node tools/star_schema.js'); process.exit(1); }
  console.log('ok: star schema diagram up to date.');
} else {
  fs.writeFileSync(OUT, svg, 'utf8');
  console.log('Wrote docs/star-schema.drawio.svg');
}
