/**
 * load-game.mjs — the single source of truth loader.
 *
 * The game data lives in exactly one place: the DECISIONS array inside index.html.
 * Every other artifact (game_data.json, DECISION_TREE.md, the balance report) is
 * DERIVED from it. Nothing is hand-maintained twice.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(__dirname, '..');

/** Extract a top-level `const NAME = [...]` / `{...}` literal from a JS/HTML file and evaluate it. */
function extractLiteral(src, name) {
  const decl = `const ${name} = `;
  const start = src.indexOf(decl);
  if (start === -1) throw new Error(`Could not find "${decl}" in index.html`);
  const openIdx = start + decl.length;
  const open = src[openIdx];
  const close = open === '[' ? ']' : '}';

  // Brace-match, skipping strings, template literals and comments.
  let depth = 0, i = openIdx, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i === -1) break; continue; }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) { i++; break; } }
  }
  const literal = src.slice(openIdx, i);
  return vm.runInNewContext(`(${literal})`);
}

const DEFAULT_TUNING = { oppositionYears: 2 };

export function loadGame(htmlPath = path.join(REPO, 'index.html')) {
  const src = fs.readFileSync(htmlPath, 'utf8');
  const DECISIONS = extractLiteral(src, 'DECISIONS');
  const METRICS = extractLiteral(src, 'METRICS');
  let HISTORICAL_PATH = null, TUNING = DEFAULT_TUNING;
  try { HISTORICAL_PATH = extractLiteral(src, 'HISTORICAL_PATH'); } catch { /* pre-patch file */ }
  try { TUNING = { ...DEFAULT_TUNING, ...extractLiteral(src, 'TUNING') }; } catch { /* pre-patch file */ }
  const core = src.slice(src.indexOf('const START_METRICS ='), src.indexOf('const HISTORICAL_METRICS ='));
  const create = vm.runInNewContext(`(DECISIONS, TUNING, SCORE_METRICS) => {
    ${core}
    return { playPath, finalScore };
  }`);
  engines.set(DECISIONS, { create, tuning: TUNING, engine: create(DECISIONS, TUNING, SCORE_METRICS) });
  return { src, DECISIONS, METRICS, HISTORICAL_PATH, TUNING };
}

export const SCORE_METRICS = ['unity', 'economy', 'rights', 'enviro', 'sovereign', 'social'];
export const ALL_METRICS = [...SCORE_METRICS, 'approval'];
export const clamp = (v) => Math.max(0, Math.min(100, v));

// Compile the browser's pure turn functions once without running the UI.
const source = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const rules = source.slice(source.indexOf('function activeCard('), source.indexOf('function applyEffects(')) +
  source.slice(source.indexOf('function resolveElection('), source.indexOf('const HISTORICAL_METRICS'));
export const { activeCard, resolveTurn, resolveElection } = vm.compileFunction(
  rules + '\nreturn { activeCard, resolveTurn, resolveElection };', ['clamp'])(clamp);

// Only support and remaining bills affect which paths reach a ballot.
export function* reachableBallots(decisions, tuning) {
  let states = new Map([[50, { approval: 50, opposition: 0 }]]);
  for (const [i, d] of decisions.entries()) {
    if (d.election) yield { d, reach: new Set([...states.values()].map(s => s.approval)) };
    const next = new Map();
    for (const { approval, opposition } of states.values()) {
      const card = activeCard(d, opposition);
      for (const c of card.choices) {
        const result = resolveTurn(card, c, approval, opposition, decisions[i + 1], tuning.oppositionYears);
        next.set(result.opposition * 101 + result.approval, result);
      }
    }
    states = next;
  }
}

export function simulate(DECISIONS, chooser, TUNING = DEFAULT_TUNING) {
  const m = Object.fromEntries(ALL_METRICS.map((k) => [k, 50]));
  const picks = [];
  let opposition = 0;
  DECISIONS.forEach((d, i) => {
    const card = activeCard(d, opposition);
    const ci = chooser(card, i);
    picks.push(ci);
    const c = card.choices[ci];
    opposition = resolveTurn(card, c, m.approval, opposition, DECISIONS[i + 1], TUNING.oppositionYears).opposition;
    for (const [k, v] of Object.entries(c.effects || {})) if (k in m) m[k] = clamp(m[k] + v);
  });
  return { metrics, picks, score: engine.finalScore(metrics) };
}
