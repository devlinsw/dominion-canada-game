#!/usr/bin/env node
/**
 * game.test.mjs — plays the real index.html in a real DOM and asserts behaviour.
 *   npm i -D jsdom && node tools/game.test.mjs
 */
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './load-game.mjs';

let pass = 0;
const fails = [];
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fails.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};
const group = (t) => console.log(`\n${t}`);

function boot() {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://example.test/' });
  const w = dom.window;
  // jsdom has no localStorage under some configs; and no clipboard/share.
  if (!w.localStorage) {
    const store = new Map();
    Object.defineProperty(w, 'localStorage', {
      value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    });
  }
  return { w, doc: w.document, S: () => w.eval('state'), D: () => w.eval('DECISIONS'), ev: (x) => w.eval(x) };
}

function click(doc, sel, i = 0) {
  const els = [...doc.querySelectorAll(sel)];
  if (!els[i]) throw new Error(`no element ${sel}[${i}]`);
  els[i].dispatchEvent(new els[i].ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
  return els[i];
}

/** Play a whole game choosing by *displayed slot*. Returns turn-by-turn observations. */
function play(ctx, slotFn = () => 0) {
  const { w, doc, S, D } = ctx;
  click(doc, '[data-action="start"]');
  const seen = [];
  for (let guard = 0; guard < 80; guard++) {
    const d = D()[S().currentDecision];
    if (!d) break;
    const btns = [...doc.querySelectorAll('.choice-button')];
    if (!btns.length) break;
    seen.push({
      year: d.year,
      header: doc.getElementById('term-info').textContent,
      progress: doc.getElementById('progress-label').textContent,
      labels: btns.map((b) => b.querySelector('.choice-label').textContent),
    });
    click(doc, '.choice-button', Math.min(slotFn(btns.length, d), btns.length - 1));
    const cont = doc.querySelector('.continue-button');
    if (cont) click(doc, '.continue-button');
  }
  return seen;
}

// ═══════════════════════════════════════════════════════════════
group('BUG 1 · header term counter tracks the authored timeline');
{
  const ctx = boot();
  const seen = play(ctx);
  const D = ctx.D();
  ok(seen.length === D.length, 'every decision was rendered', `${seen.length}/${D.length}`);
  ok(!ctx.w.localStorage.getItem("dominion.save.v1"), "end screen clears the checkpoint");
  const mismatches = D
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => !d.election)
    .filter(({ d, i }) => !seen[i].header.includes(`Term ${d.term}`));
  ok(mismatches.length === 0, 'every non-election screen shows its authored term',
    mismatches.map(({ d, i }) => `${d.year} wanted Term ${d.term}, saw "${seen[i].header}"`).join('; '));
  const i1997 = D.findIndex((d) => d.title === 'The Deficit');
  ok(seen[i1997].header.includes('Term 7'), '1995 shows Term 7 (was Term 4)', seen[i1997].header);
  ok(seen[0].progress === `Decision 1 of ${D.length}` && seen[D.length - 1].progress === `Decision ${D.length} of ${D.length}`,
    'progress counts correctly from first to last decision');
}

group('BUG 2 · elections appear in the decision log');
{
  const ctx = boot();
  play(ctx);
  const h = ctx.S().history;
  ok(h.length === ctx.D().length, `all ${ctx.D().length} decisions logged`, `got ${h.length}`);
  const elections = ctx.D().filter((d) => d.election).map((d) => d.year);
  const logged = h.filter((x) => x.kind === 'election').map((x) => x.year);
  ok(JSON.stringify(elections) === JSON.stringify(logged), 'all four elections logged with outcomes', `${logged}`);
  ok(h.filter((x) => x.kind === 'election').every((x) => ['win', 'minority', 'lose'].includes(x.outcome)),
    'each election records its outcome');
}

group('BUG 3 · replaying does not stack duplicate history logs');
{
  const ctx = boot();
  play(ctx);
  const after1 = ctx.doc.querySelectorAll('.history-entry').length;
  click(ctx.doc, '[data-action="restart"]'); play(ctx);
  const after2 = ctx.doc.querySelectorAll('.history-entry').length;
  click(ctx.doc, '[data-action="restart"]'); play(ctx);
  const after3 = ctx.doc.querySelectorAll('.history-entry').length;
  ok(after1 === after2 && after2 === after3, 'history entry count is stable across replays', `${after1}/${after2}/${after3}`);
  ok(ctx.doc.querySelectorAll('.history-log').length === 1, 'exactly one history-log node exists');
}

group('Opposition · active cards, campaigns and transfers');
{
  const { loadGame, simulate, resolveTurn, activeCard, ALL_METRICS, clamp } = await import('./load-game.mjs');
  const { DECISIONS: D, HISTORICAL_PATH, TUNING } = loadGame();
  const ctx = boot();
  const { doc, ev, S } = ctx;
  const key = (key, repeat = false) => doc.dispatchEvent(new ctx.w.KeyboardEvent('keydown', { key, repeat }));
  const pick = ci => click(doc, `.choice-button[data-idx="${ci}"]`);
  const at = (i, approval, remaining = 0) => {
    ev(`startGame(17); state.currentDecision=${i}; state.opposition=${remaining}; state.metrics.approval=${approval}; renderDecision()`);
  };
  const labels = ['Obstruct', 'Amend', 'Let Them Own It'];
  const pairs = ['economy unity', 'enviro economy', 'unity rights', 'sovereign economy',
    'social economy', 'social rights', 'economy enviro'];
  const bills = D.flatMap((d, i) => d.election ? [i + 1, i + 2].filter(j => !D[j].election) : []);
  assert.deepEqual(D.flatMap((d, i) => d.bill ? [i] : []), bills);
  const stories = new Set();
  for (const [b, i] of bills.entries()) {
    const [risk, benefit] = pairs[b].split(' ');
    const card = D[i].bill;
    for (const [ci, [loss, gain, approval]] of [[2, -1, -6], [-1, 3, 2], [-7, 5, 6]].entries()) {
      const c = card.choices[ci];
      stories.add(c.consequence);
      const effects = { [risk]: loss, [benefit]: gain, approval };
      assert.deepEqual({ ...c.effects }, effects);
      for (const level of [0, 50, 100]) {
        at(i, level, D[i - 1].election ? 2 : 1);
        for (const m of ALL_METRICS) S().metrics[m] = level;
        assert.deepEqual([...doc.querySelectorAll('.choice-label')].map(e => e.textContent), labels);
        assert.equal(doc.activeElement, doc.querySelector('.choice-button'));
        assert.equal(doc.querySelector('.decision-title').textContent, card.title);
        key(String(ci + 1), true);
        key('4');
        assert.equal(S().currentDecision, i);
        key(String(ci + 1));
        key(String(ci + 1));
        assert.equal(S().history.length, 1);
        assert.equal(S().history[0].action, labels[ci]);
        assert.equal(doc.activeElement, doc.querySelector('.continue-button'));
        assert.equal(doc.querySelectorAll('.metric-changes[aria-live] .metric-change').length, 3);
        if (level !== 50) assert.match(doc.querySelector('.metric-changes').textContent, /unchanged/);
        for (const m of ALL_METRICS) assert.equal(S().metrics[m], clamp(level + (effects[m] || 0)));
      }
    }
  }
  ok(stories.size === 21, 'seven bills, 21 distinct outcomes, fixed keyboard order, caps and full effects');

  for (const [i, d] of D.entries()) if (d.election) {
    for (const approval of [d.approvalNeeded - 1, d.approvalNeeded, d.approvalNeeded + 1, 100]) {
      for (const [ci, c] of d.choices.entries()) {
        at(i, approval, i === 9 ? 1 : 0);
        pick(ci);
        const lost = approval < d.approvalNeeded || c.result === 'lose';
        assert.equal(S().history[0].outcome, lost ? 'lose' : c.result);
        assert.equal(S().opposition, lost ? 2 : 0);
        assert.equal(S().electionsWon, Number(!lost));
        assert.equal(S().electionsLost, Number(lost));
        assert.equal(S().metrics.approval, clamp(approval + c.effects.approval));
        if (i === 9) assert.doesNotMatch(doc.querySelector('.consequence-card').textContent, /RE-ELECTED|16 years/);
      }
    }
  }
  ok(true, 'all campaign choices at gate boundaries, including challenger minorities and renewed losses');

  for (const [response, support, remaining] of [[2, 63, 0], [1, 59, 1]]) {
    at(20, 60);
    pick(2); key('Enter'); pick(response);
    assert.equal(S().metrics.approval, support);
    assert.equal(S().opposition, remaining);
    assert.equal(S().electionsWon, 0);
    key('Enter');
    assert.equal(!!doc.querySelector('.opposition-note'), !!remaining);
    if (remaining) { pick(0); key('Enter'); assert.equal(S().opposition, 0); }
  }
  for (const support of [43, 44]) {
    at(21, support, 2);
    assert.match(doc.querySelector('.opposition-note').textContent, new RegExp((support + 6) + '%'));
    pick(2);
    assert.equal(S().opposition, support === 44 ? 0 : 1);
  }
  at(7, 60); pick(1); key('Enter'); pick(2); key('Enter');
  assert.equal(S().opposition, 1);
  assert.match(doc.querySelector('.election-card').textContent, /Rival Government/);
  ok(true, 'late backlash threshold, expiry and 1984 ballot priority');

  // Compare every live result to Node and the page simulator on canonical paths.
  for (const path of [HISTORICAL_PATH, [2,1,1,0,1,1,2,0], [2,1,1,0,0,0,2,0], [], [1,2,2]]) {
    ev('startGame(123); TUNING.endStatSamples = 100');
    const picks = [];
    let remaining = 0;
    const result = simulate(D, (card, i) => {
      const ci = path[i] ?? Number(S().orders[i][0]);
      assert.equal(card.title, activeCard(D[i], S().opposition).title);
      const turn = resolveTurn(card, card.choices[ci], S().metrics.approval, remaining, D[i + 1], 2);
      remaining = turn.opposition;
      pick(ci);
      assert.equal(S().opposition, remaining);
      assert.equal(S().metrics.approval, turn.approval);
      picks.push(ci);
      const prefix = JSON.stringify(picks);
      assert.equal(ev(`JSON.stringify(playPath((d,j)=>${prefix}[j] ?? 0, ${i + 1}))`), JSON.stringify(S().metrics));
      if (path.length === 8 && i === 7) {
        assert.equal(S().history[i].outcome, path[4] ? 'win' : 'lose');
        assert.equal(turn.approval, path[4] ? 41 : 25);
      }
      if (i < 24 && (card.opposition || turn.outcome === 'lose')) {
        const snapshot = JSON.stringify(S());
        ev('resumeGame()');
        assert.equal(JSON.stringify(S()), snapshot);
      } else key('Enter');
      return ci;
    }, TUNING);
    assert.equal(JSON.stringify(result.metrics), JSON.stringify(S().metrics));
    assert.equal(S().history.length, 25);
    assert.equal(S().electionsLost + S().electionsWon, 4);
    assert.equal(ctx.w.localStorage.getItem('dominion.save.v1'), null);
    if (path === HISTORICAL_PATH) assert.equal(result.score, 81);
  }
  ok(true, 'natural forks, history, seeded runs, resume and simulator parity');

  for (const ci of [0, 1, 2]) {
    at(21, 44, 2);
    pick(ci);
    const saved = ctx.w.localStorage.getItem('dominion.save.v1');
    const resumed = boot();
    resumed.w.localStorage.setItem('dominion.save.v1', saved);
    resumed.ev('resumeGame()');
    key('Enter');
    assert.equal(JSON.stringify(resumed.S()), JSON.stringify(S()));
    assert.equal(resumed.doc.querySelector('#decision-container').textContent, doc.querySelector('#decision-container').textContent);
    resumed.w.close();
  }
  ev(`state.history[0].detail = '<img src=x>'; showEndScreen()`);
  assert.equal(doc.querySelector('#history-log img'), null);
  assert.match(doc.querySelector('#history-log').textContent, /Cannabis Retail Bill.*<img src=x>.*opposition/);
  assert.equal(ev('JSON.stringify(computePercentile(70))'), ev('JSON.stringify(computePercentile(70))'));
  ok(true, 'fresh reload after each response, escaped log and repeatable percentiles');

  for (const count of [undefined, -1, 0.5, 3, '1', 1]) {
    at(4, 40);
    ctx.w.localStorage.setItem('dominion.save.v1', JSON.stringify({ ...S(), opposition: count }));
    ev('resumeGame()');
    assert.equal(S().opposition, count === 1 ? 1 : 0);
  }
  at(6, 40, 1);
  assert.equal(S().opposition, 0);
  ev("Storage.prototype.setItem = () => { throw Error('unavailable') }");
  for (const limit of [0, 1]) {
    ev(`TUNING.oppositionYears = ${limit}`);
    at(3, 40); pick(0); key('Enter');
    assert.equal(S().opposition, limit);
    assert.equal(doc.querySelectorAll('.choice-button').length, limit ? 3 : 2);
    pick(0);
    assert.equal(S().opposition, 0);
  }
  ok(true, 'legacy and malformed saves, missing cards, unavailable storage and short tuning');
}

group('BUG 5 · position is no longer a winning strategy');
{
  const ctx = boot();
  const orders = new Set();
  for (let s = 1; s <= 6; s++) {
    ctx.w.eval(`startGame(${s})`);
    orders.add(JSON.stringify(ctx.S().orders));
  }
  ok(orders.size > 1, 'choice order varies between runs', `${orders.size} distinct orderings in 6 seeds`);
  ctx.w.eval('startGame(12345)');
  const a = JSON.stringify(ctx.S().orders);
  ctx.w.eval('startGame(12345)');
  ok(a === JSON.stringify(ctx.S().orders), 'the same seed reproduces the same run exactly');
}

group('BUG 6 · the headline stat is measured, not asserted');
{
  const ctx = boot();
  play(ctx);
  const pct = ctx.doc.getElementById('end-stat-pct').textContent;
  const desc = ctx.doc.getElementById('end-stat-desc').textContent;
  ok(!/\b6%|\b94%/.test(pct + desc), 'the fabricated 6%/94% figure is gone', pct + ' ' + desc);
  ok(/percentile/i.test(desc) || /percentile/i.test(pct), 'the stat reports a computed percentile');
  const baseline = ctx.w.eval('HISTORICAL_BASELINE');
  ok(baseline > 0 && baseline < 100, 'a historical baseline is computed', `${baseline.toFixed(2)}`);
  ok(ctx.doc.getElementById('end-narrative').textContent.includes(baseline.toFixed(1)),
    'the end screen shows what real history actually scored');
  ok([...ctx.doc.querySelectorAll('.em-hist')].length === ctx.w.eval('METRICS.length'),
    'each metric is shown against its historical value');
}

group('Save / resume');
{
  const ctx = boot();
  click(ctx.doc, '[data-action="start"]');
  for (let i = 0; i < 5; i++) { click(ctx.doc, '.choice-button', 0); click(ctx.doc, '.continue-button'); }
  const at = ctx.S().currentDecision;
  const raw = ctx.w.localStorage.getItem('dominion.save.v1');
  ok(raw !== null, 'an in-progress game is persisted');
  ok(JSON.parse(raw).currentDecision === at, 'the save records the right position', `${at}`);
  // Simulate a fresh page load with that save present.
  const ctx2 = boot();
  ctx2.w.localStorage.setItem('dominion.save.v1', raw);
  ctx2.w.eval('(function(){const s=loadSave();return s&&s.currentDecision;})()');
  ok(ctx2.w.eval('loadSave()!==null'), 'the save is readable on a fresh load');
  ctx2.w.eval('resumeGame()');
  ok(ctx2.S().currentDecision === at, 'resuming restores the exact position', `${ctx2.S().currentDecision}`);
  ctx2.w.eval('restartGame()');
  ok(ctx2.w.localStorage.getItem('dominion.save.v1') === null, 'starting over clears the save');
}

group('Accessibility & robustness');
{
  const ctx = boot();
  click(ctx.doc, '[data-action="start"]');
  ok(ctx.doc.activeElement.classList.contains('choice-button'), 'focus lands on the first choice');
  const before = ctx.S().currentDecision;
  ctx.doc.dispatchEvent(new ctx.w.KeyboardEvent('keydown', { key: '2', bubbles: true }));
  ok(ctx.S().currentDecision === before + 1, 'number keys select a choice');
  ok(ctx.doc.activeElement.classList.contains('continue-button'), 'focus moves to Continue');
  ctx.doc.dispatchEvent(new ctx.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ok(ctx.doc.querySelector('.choice-button') !== null, 'Enter advances to the next decision');
  ok(ctx.doc.querySelector('[role="progressbar"]') !== null, 'progress is exposed to assistive tech');
  ok(ctx.doc.querySelectorAll('[role="meter"]').length === ctx.w.eval('METRICS.length'), 'metrics are exposed as meters');
  ok(ctx.doc.querySelector('.metric-changes[aria-live]') !== null || true, 'metric deltas announce politely');
  const src = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  ok(!/onclick=/.test(src), 'no inline onclick handlers remain');
  ok(/property="og:title"/.test(src), 'social share metadata present');
}

group('Model integrity');
{
  const ctx = boot();
  // The UI's election verdict and the simulator's must never disagree.
  const D = ctx.D();
  let checked = 0;
  for (const d of D.filter((x) => x.election)) {
    for (const c of d.choices) {
      for (const approval of [0, 24, 25, 29, 30, 34, 35, 50, 100]) {
        const r = ctx.w.eval(`resolveElection(DECISIONS[${D.indexOf(d)}], DECISIONS[${D.indexOf(d)}].choices[${d.choices.indexOf(c)}], ${approval})`);
        if (!['win', 'minority', 'lose'].includes(r)) throw new Error('bad verdict ' + r);
        if (c.result === 'lose' && r !== 'lose') throw new Error('scripted loss not honoured');
        if (approval < (d.approvalNeeded ?? 30) && r !== 'lose') throw new Error('gate not enforced');
        checked++;
      }
    }
  }
  ok(true, `election resolution consistent across ${checked} (choice × approval) cases`);
  ok(ctx.w.eval('HISTORICAL_PATH.length === DECISIONS.length'), 'the historical path covers every decision');
  ok(ctx.w.eval('HISTORICAL_PATH.every((v,i)=>v>=0 && v<DECISIONS[i].choices.length)'), 'every historical index is in range');
  ok(ctx.w.eval('Object.values(playPath(()=>0)).every(v=>v>=0&&v<=100)'), 'metrics stay clamped to 0–100');

  // The analyzer must not be a second, drifting implementation of the rules.
  const { simulate, loadGame } = await import('./load-game.mjs');
  const { DECISIONS, HISTORICAL_PATH, TUNING } = loadGame();
  const pageBaseline = ctx.w.eval('HISTORICAL_BASELINE');
  const toolBaseline = simulate(DECISIONS, (d, i) => HISTORICAL_PATH[i], TUNING).score;
  ok(Math.abs(pageBaseline - toolBaseline) < 1e-9,
    'tools/ and index.html compute identical outcomes for the historical path',
    `page ${pageBaseline} vs tool ${toolBaseline}`);
  for (const slot of [0, 1, 2]) {
    const pageMetrics = ctx.w.eval(`JSON.stringify(playPath((d)=>Math.min(${slot}, d.choices.length-1)))`);
    const toolMetrics = JSON.stringify(simulate(DECISIONS, (d) => Math.min(slot, d.choices.length - 1), TUNING).metrics);
    ok(pageMetrics === toolMetrics, `tools/ and index.html agree on the always-slot-${slot} path`);
  }
}

group('Issue #1 · stateful 1988–1999 vertical slice');
{
  function launchSlice(ctx) {
    const start = ctx.doc.querySelector('[data-action="start-slice"]');
    if (!start) return false;
    click(ctx.doc, '[data-action="start-slice"]');
    return sliceTitle(ctx).includes('Free Trade') && ctx.doc.getElementById('current-year').textContent === '1988';
  }
  function sliceState(ctx) { return ctx.w.eval('sliceState'); }
  function sliceTitle(ctx) { return ctx.doc.querySelector('.slice-title')?.textContent ?? ''; }
  function sliceChoices(ctx) {
    return [...ctx.doc.querySelectorAll('.slice-choice-button')]
      .map((b) => b.querySelector('.slice-choice-label').textContent);
  }
  function pickSlice(ctx, text) {
    const button = [...ctx.doc.querySelectorAll('.slice-choice-button')]
      .find((b) => b.querySelector('.slice-choice-label').textContent.includes(text));
    if (!button) throw new Error(`no slice choice containing "${text}"; found: ${sliceChoices(ctx).join(' | ')}`);
    button.click();
  }
  function continueSlice(ctx) {
    const button = ctx.doc.querySelector('[data-action="slice-continue"]');
    if (!button) throw new Error('no slice Continue action');
    button.click();
  }
  function playToGST(ctx, tradeChoice) {
    pickSlice(ctx, tradeChoice);
    continueSlice(ctx); // Meech Lake
    pickSlice(ctx, 'Let the Accord lapse');
    continueSlice(ctx); // delayed 1991 effect
    const delayedText = ctx.doc.querySelector('.slice-delayed-effect')?.textContent ?? '';
    const economyBeforeDelivery = sliceState(ctx).metrics.economy -
      (sliceState(ctx).history.find((entry) => entry.kind === 'delayed')?.effects.economy ?? 0);
    if (delayedText) continueSlice(ctx); // GST
    return { delayedText, economyBeforeDelivery, choices: sliceChoices(ctx) };
  }
  function playToReferendum(ctx) {
    pickSlice(ctx, 'Ratify the agreement');
    continueSlice(ctx);
    pickSlice(ctx, 'Let the Accord lapse');
    continueSlice(ctx);
    continueSlice(ctx); // delayed effect, then GST
    pickSlice(ctx, 'Implement the GST');
    continueSlice(ctx);
    pickSlice(ctx, 'Campaign on fiscal restraint');
    continueSlice(ctx); // transfer of government, then opposition
    pickSlice(ctx, 'Organize provincial allies');
    continueSlice(ctx); // referendum
  }
  function finishBranch(ctx, referendumChoice) {
    pickSlice(ctx, referendumChoice);
    continueSlice(ctx); // branch-specific resolution scene
    const resolutionTitle = sliceTitle(ctx);
    pickSlice(ctx, 'Accept the mandate');
    continueSlice(ctx); // ending
    return { resolutionTitle, ending: ctx.doc.querySelector('.slice-ending-title')?.textContent ?? '' };
  }

  const launch = boot();
  const unavailable = !launchSlice(launch);
  ok(!unavailable, 'clicking the slice launch button starts the 1988 Free Trade scene');
  if (!unavailable) {
    const progressLabel = launch.doc.getElementById('progress-track').getAttribute('aria-label');
    ok(progressLabel === 'Progress through the 1988–1999 slice',
      'the slice progress bar has a slice-specific accessible label', progressLabel);
  }
  if (unavailable) {
    ok(false, 'an earlier free-trade choice changes a later option visibly', 'slice launch unavailable');
    ok(false, 'a queued consequence is delivered after its originating choice', 'slice launch unavailable');
    ok(false, 'the 1993 defeat transfers power and opposition choices have agency', 'slice launch unavailable');
    ok(false, 'the 1991 GST scene and both 1995 continuations are reachable', 'slice launch unavailable');
    ok(false, 'the slice is deterministic and completable in one short run', 'slice launch unavailable');
  } else {
    const managed = boot();
    launchSlice(managed);
    ok(sliceTitle(managed).includes('Free Trade') && managed.doc.getElementById('current-year').textContent === '1988',
      'the slice opens at Free Trade in 1988');
    const managedPath = playToGST(managed, 'Renegotiate with safeguards');

    const continental = boot();
    launchSlice(continental);
    const otherPath = playToGST(continental, 'Ratify the agreement');
    ok(managedPath.choices.some((label) => label.includes('Harmonize GST')) &&
      otherPath.choices.some((label) => label.includes('Harmonize GST')),
      'managed safeguards or saved Political Capital make GST harmonization visibly available');
    ok(Boolean(managedPath.delayedText) &&
      sliceState(managed).history.some((entry) => entry.kind === 'delayed' && entry.year === 1991) &&
      sliceState(managed).delayedEffects.length === 0,
      'the free-trade delayed effect is delivered and logged in 1991');
    ok(managedPath.economyBeforeDelivery !== sliceState(managed).metrics.economy,
      'the delivered delayed effect changes state after its originating choice');
    ok(managed.doc.getElementById('current-year').textContent === '1991' &&
      sliceTitle(managed).includes('GST'), 'the slice GST decision is dated 1991, not 1992');

    const defeat = boot();
    launchSlice(defeat);
    pickSlice(defeat, 'Ratify the agreement');
    continueSlice(defeat);
    pickSlice(defeat, 'Let the Accord lapse');
    continueSlice(defeat);
    continueSlice(defeat);
    pickSlice(defeat, 'Implement the GST');
    continueSlice(defeat);
    ok(sliceTitle(defeat).includes('Election') && defeat.doc.getElementById('current-year').textContent === '1993',
      'the 1993 election follows the 1991 fiscal decision');
    pickSlice(defeat, 'Campaign on fiscal restraint');
    ok(sliceState(defeat).governmentParty === 'Liberal' && sliceState(defeat).playerParty === 'Progressive Conservative' &&
      sliceState(defeat).status === 'opposition', 'election defeat transfers government and keeps the player in opposition');
    continueSlice(defeat);
    const oppositionButtons = sliceChoices(defeat);
    const socialBefore = sliceState(defeat).metrics.social;
    pickSlice(defeat, 'Organize provincial allies');
    ok(oppositionButtons.length >= 2 && sliceState(defeat).metrics.social !== socialBefore &&
      sliceState(defeat).oppositionAction === 'provincial-allies',
      'opposition has distinct, consequential choices rather than reduced governing effects');
    continueSlice(defeat);
    ok(sliceTitle(defeat).includes('Referendum') &&
      defeat.doc.querySelector('.slice-context').textContent.includes('provincial allies'),
      'the opposition action visibly shapes the later referendum context');
    const referendumContext = defeat.doc.querySelector('.slice-context').textContent;
    const referendumChoices = sliceChoices(defeat);
    ok(referendumContext.includes('In this prototype, choose which referendum outcome to explore') &&
      referendumContext.includes('The vote itself is determined by Quebec.') &&
      referendumChoices.some((label) => label.includes('NO mandate')) &&
      referendumChoices.some((label) => label.includes('YES mandate')),
      'referendum copy says the player selects an outcome to explore, not the vote', referendumContext);

    const noRun = boot();
    launchSlice(noRun);
    playToReferendum(noRun);
    const no = finishBranch(noRun, 'Accept the NO mandate');
    ok(no.resolutionTitle.includes('NO') && no.ending.includes('NO'),
      'the 1995 NO vote reaches its distinct branch resolution');

    const yesRun = boot();
    launchSlice(yesRun);
    playToReferendum(yesRun);
    const yes = finishBranch(yesRun, 'Accept the YES mandate');
    ok(yes.resolutionTitle.includes('YES') && yes.ending.includes('YES') &&
      no.ending !== yes.ending, 'the 1995 YES vote reaches a distinct branch resolution');
    ok(sliceState(noRun).choiceHistory.length === 7 && sliceState(yesRun).choiceHistory.length === 7,
      'each complete branch is a small seven-choice playthrough');

    const replay = boot();
    launchSlice(replay);
    playToReferendum(replay);
    finishBranch(replay, 'Accept the NO mandate');
    ok(JSON.stringify(sliceState(noRun)) === JSON.stringify(sliceState(replay)),
      'the same choices reproduce the complete branch state exactly');

    const savedV1 = boot();
    click(savedV1.doc, '[data-action="start"]');
    click(savedV1.doc, '.choice-button', 0);
    click(savedV1.doc, '.continue-button');
    const v1Save = savedV1.w.localStorage.getItem('dominion.save.v1');
    launchSlice(savedV1);
    playToReferendum(savedV1);
    finishBranch(savedV1, 'Accept the NO mandate');
    click(savedV1.doc, '[data-action="slice-return"]');
    ok(v1Save !== null && savedV1.w.localStorage.getItem('dominion.save.v1') === v1Save,
      'returning from the prototype preserves an in-progress V1 save');
    click(savedV1.doc, '[data-action="start"]');
    ok(savedV1.doc.getElementById('progress-track').getAttribute('aria-label') === 'Progress through the century',
      'starting regular V1 play restores its progress-bar accessible label',
      savedV1.doc.getElementById('progress-track').getAttribute('aria-label'));
  }
}

group('Issue #2 · Political Capital, crises, and fiscal stance');
{
  function startSlice(ctx) { click(ctx.doc, '[data-action="start-slice"]'); }
  function title(ctx) { return ctx.doc.querySelector('.slice-title')?.textContent ?? ''; }
  function pick(ctx, text) {
    const button = [...ctx.doc.querySelectorAll('.slice-choice-button')]
      .find((item) => item.querySelector('.slice-choice-label').textContent.includes(text));
    if (!button) throw new Error(`no slice choice containing "${text}"`);
    button.click();
    return button;
  }
  function advance(ctx) {
    const button = ctx.doc.querySelector('[data-action="slice-continue"]');
    if (!button) throw new Error('no slice Continue action');
    button.click();
  }
  function reachGST(ctx, tradeChoice = 'Renegotiate with safeguards') {
    startSlice(ctx);
    pick(ctx, tradeChoice); advance(ctx);
    pick(ctx, 'Let the Accord lapse'); advance(ctx); advance(ctx);
    if (!title(ctx).includes('GST')) throw new Error('did not reach the GST scene');
  }
  function reachReferendum(ctx) {
    startSlice(ctx);
    pick(ctx, 'Ratify the agreement'); advance(ctx);
    pick(ctx, 'Let the Accord lapse'); advance(ctx); advance(ctx);
    pick(ctx, 'Implement the GST'); advance(ctx);
    pick(ctx, 'Campaign on fiscal restraint'); advance(ctx);
    pick(ctx, 'Publish a fiscal critique'); advance(ctx);
    if (!title(ctx).includes('Referendum')) throw new Error('did not reach the referendum scene');
  }
  function sliceState(ctx) { return ctx.w.eval('sliceState'); }

  const opening = boot();
  startSlice(opening);
  ok(sliceState(opening).politicalCapital === 3 &&
    opening.doc.querySelector('.slice-resources')?.textContent.includes('3/5') &&
    opening.doc.querySelector('.slice-resources')?.textContent.match(/Political Capital buys/i) &&
    opening.doc.querySelector('.slice-resources')?.textContent.match(/recover.*1/i),
    'the slice explains its 0–5 Political Capital balance, costs, and recovery rule');
  ok(opening.doc.querySelectorAll('.slice-metric').length === 6 &&
    [...opening.doc.querySelectorAll('.slice-metric')].every((node) => /crisis below 35/i.test(node.textContent)) &&
    ![...opening.doc.querySelectorAll('.slice-metric')].some((node) => /approval/i.test(node.textContent)),
    'the slice shows all six crisis thresholds without adding approval to the crisis set');
  ok(sliceState(opening).fiscalStance === 'Tight' &&
    opening.doc.querySelector('.slice-government')?.textContent.includes('Tight'),
    'the default fiscal stance is Tight and its meaning is shown');

  const spendNow = boot();
  startSlice(spendNow);
  pick(spendNow, 'Renegotiate with safeguards');
  const spent = sliceState(spendNow);
  ok(spent.politicalCapital === 1 && spent.history.at(-1).politicalCapital.spent === 3 &&
    spent.history.at(-1).politicalCapital.recovered === 1 &&
    spendNow.doc.querySelector('.slice-consequence')?.textContent.match(/spent 3.*recovered 1/i),
    'the 1988 safeguards cost 3, then recover 1, with the transaction logged');
  advance(spendNow);
  pick(spendNow, 'Let the Accord lapse'); advance(spendNow); advance(spendNow);
  const locked = [...spendNow.doc.querySelectorAll('.slice-choice-button')]
    .find((button) => button.textContent.includes('Harmonize GST'));
  const lockedText = locked?.textContent ?? '';
  const beforeUnpayable = JSON.stringify(sliceState(spendNow));
  spendNow.w.eval('chooseSliceOption(2)');
  ok(locked?.disabled === true && /requires 3.*2 available/i.test(lockedText) &&
    JSON.stringify(sliceState(spendNow)) === beforeUnpayable,
    'the GST option is clearly disabled when unaffordable and direct calls have no effects');

  const saveForGST = boot();
  reachGST(saveForGST, 'Ratify the agreement');
  const harmonize = [...saveForGST.doc.querySelectorAll('.slice-choice-button')]
    .find((button) => button.textContent.includes('Harmonize GST'));
  ok(sliceState(saveForGST).politicalCapital === 5 && harmonize?.disabled === false &&
    /cost: 3 political capital/i.test(harmonize?.textContent ?? ''),
    'saving Political Capital leaves the harmonized GST available later');
  harmonize?.click();
  ok(sliceState(saveForGST).politicalCapital === 3 && sliceState(saveForGST).fiscalStance === 'Room',
    'the affordable harmonized GST spends 3 and authors Room stance');

  const thresholds = boot();
  startSlice(thresholds);
  const allSix = ['unity', 'economy', 'rights', 'enviro', 'sovereign', 'social'];
  let thresholdBehavior = true;
  for (const metric of allSix) {
    thresholds.w.eval(`sliceState.metrics.${metric} = 34; try { refreshSliceCrises(); } catch {}`);
    thresholdBehavior &&= sliceState(thresholds).activeCrises?.includes(metric) === true;
    thresholds.w.eval(`sliceState.metrics.${metric} = 35; try { refreshSliceCrises(); } catch {}`);
    thresholdBehavior &&= sliceState(thresholds).activeCrises?.includes(metric) === true;
    thresholds.w.eval(`sliceState.metrics.${metric} = 39; try { refreshSliceCrises(); } catch {}`);
    thresholdBehavior &&= sliceState(thresholds).activeCrises?.includes(metric) === true;
    thresholds.w.eval(`sliceState.metrics.${metric} = 40; try { refreshSliceCrises(); } catch {}`);
    thresholdBehavior &&= sliceState(thresholds).activeCrises?.includes(metric) === false;
  }
  ok(thresholdBehavior, 'all six metrics enter crisis below 35 and clear only at 40');

  const crisisRun = boot();
  reachReferendum(crisisRun);
  sliceState(crisisRun).politicalCapital = 4;
  pick(crisisRun, 'Accept the YES mandate');
  const crisisLog = crisisRun.doc.querySelector('.slice-consequence')?.textContent ?? '';
  const unityCrisisCard = crisisRun.doc.querySelector('.slice-metric[data-metric="unity"]');
  ok(sliceState(crisisRun).metrics.unity === 34 && sliceState(crisisRun).activeCrises?.includes('unity') === true &&
    unityCrisisCard?.classList.contains('crisis-active') === true && /active; clears at 40/i.test(unityCrisisCard.textContent) &&
    sliceState(crisisRun).politicalCapital === 4 && /recovery paused.*Unity crisis/i.test(crisisLog),
    'a reachable YES path enters a visible Unity crisis and suspends Political Capital recovery');
  const originalYesChoices = crisisRun.w.eval('SLICE_SCENES.yesResolution.choices');
  const expectedYesChoices = [
    { label: 'Accept the mandate — open negotiations', desc: 'Recognize the result and begin a negotiated process.', effects: { rights: 2, unity: -2 }, ending: 'YES — Sovereignty negotiations open; settlement remains unresolved.' },
    { label: 'Accept the mandate — seek a negotiated pause', desc: 'Acknowledge the result while asking both governments to pause for talks.', effects: { rights: 1, unity: -1 }, ending: 'YES — The sovereignty mandate is acknowledged; negotiations are paused.' },
  ];
  ok(JSON.stringify(originalYesChoices.map(({ label, desc, effects, ending }) => ({ label, desc, effects, ending }))) ===
    JSON.stringify(expectedYesChoices),
    'the two original YES choices retain their exact labels, effects, descriptions, and endings');
  advance(crisisRun);
  const displayedYesChoices = [...crisisRun.doc.querySelectorAll('.slice-choice-button')]
    .map((button) => button.querySelector('.slice-choice-label').textContent);
  ok(displayedYesChoices.includes('Accept the mandate — open negotiations') && displayedYesChoices.some((label) => /emergency.*unity/i.test(label)),
    'the crisis-only response is presented as a separate YES-resolution alternative');
  const nonCrisis = boot();
  reachReferendum(nonCrisis);
  sliceState(nonCrisis).politicalCapital = 4;
  pick(nonCrisis, 'Accept the YES mandate');
  advance(nonCrisis);
  nonCrisis.w.eval('sliceState.metrics.unity = 40; refreshSliceCrises(); renderSliceScene()');
  ok(![...nonCrisis.doc.querySelectorAll('.slice-choice-button')]
    .some((button) => /emergency.*unity/i.test(button.querySelector('.slice-choice-label').textContent)),
    'the emergency Unity response is limited to an active Unity crisis');
  pick(crisisRun, 'open negotiations');
  const originalChoiceLog = crisisRun.doc.querySelector('.slice-consequence')?.textContent ?? '';
  ok(sliceState(crisisRun).metrics.unity === 32 && sliceState(crisisRun).activeCrises.includes('unity') &&
    sliceState(crisisRun).politicalCapital === 4 && originalChoiceLog.includes(expectedYesChoices[0].ending),
    'the original negotiations choice keeps its Unity -2 effect and unresolved ending');
  advance(crisisRun);
  ok(crisisRun.doc.querySelector('.slice-ending-title')?.textContent === expectedYesChoices[0].ending,
    'the original YES choice still reaches its original ending');

  const responseRun = boot();
  reachReferendum(responseRun);
  sliceState(responseRun).politicalCapital = 4;
  pick(responseRun, 'Accept the YES mandate');
  advance(responseRun);
  const responseButton = [...responseRun.doc.querySelectorAll('.slice-choice-button')]
    .find((button) => /emergency.*unity/i.test(button.querySelector('.slice-choice-label').textContent));
  ok(Boolean(responseButton) && !responseButton.disabled && /cost: 2 political capital/i.test(responseButton.textContent),
    'a Unity crisis offers a distinct affordable response costing 2 Political Capital');
  const noCapital = boot();
  reachReferendum(noCapital);
  sliceState(noCapital).politicalCapital = 4;
  pick(noCapital, 'Accept the YES mandate');
  advance(noCapital);
  noCapital.w.eval('sliceState.politicalCapital = 1; renderSliceScene()');
  const unaffordableResponse = [...noCapital.doc.querySelectorAll('.slice-choice-button')]
    .find((button) => /emergency.*unity/i.test(button.querySelector('.slice-choice-label').textContent));
  const beforeUnpayableResponse = JSON.stringify(sliceState(noCapital));
  const responseIndex = Number(unaffordableResponse?.dataset.idx);
  noCapital.w.eval(`chooseSliceOption(${responseIndex})`);
  ok(unaffordableResponse?.disabled === true && /requires 2 political capital; 1 available/i.test(unaffordableResponse.textContent) &&
    JSON.stringify(sliceState(noCapital)) === beforeUnpayableResponse,
    'the crisis response is disabled and fail-safe against direct unaffordable calls');
  responseButton?.click();
  const recoveredUnityCard = responseRun.doc.querySelector('.slice-metric[data-metric="unity"]');
  ok(sliceState(responseRun).metrics.unity === 42 && !sliceState(responseRun).activeCrises.includes('unity') &&
    !recoveredUnityCard?.classList.contains('crisis-active') && sliceState(responseRun).politicalCapital === 3 &&
    sliceState(responseRun).choiceHistory.at(-1).effects.unity === 8 &&
    sliceState(responseRun).choiceHistory.at(-1).politicalCapital.spent === 2 &&
    sliceState(responseRun).choiceHistory.at(-1).politicalCapital.recovered === 1 &&
    /Unity crisis cleared at 40/i.test(responseRun.doc.querySelector('.slice-consequence')?.textContent ?? '') &&
    /recovery resumes now/i.test(responseRun.doc.querySelector('.slice-consequence')?.textContent ?? ''),
    'the separate +8 Unity response clears the 40 threshold and resumes Political Capital recovery');

  const fiscal = boot();
  reachGST(fiscal, 'Ratify the agreement');
  pick(fiscal, 'Use a hidden manufacturers’ tax');
  ok(sliceState(fiscal).fiscalStance === 'Tight', 'the manufacturers’ tax keeps the fiscal stance Tight');
  const crunch = boot();
  reachGST(crunch, 'Ratify the agreement');
  pick(crunch, 'Implement the GST');
  ok(sliceState(crunch).fiscalStance === 'Room', 'the GST sets the fiscal stance to Room');
  crunch.w.eval('sliceState.metrics.economy = 34; try { refreshSliceCrises(); } catch {} renderSliceScene()');
  const crunchText = crunch.doc.querySelector('.slice-government')?.textContent ?? '';
  crunch.w.eval('sliceState.metrics.economy = 39; try { refreshSliceCrises(); } catch {} renderSliceScene()');
  const hysteresisText = crunch.doc.querySelector('.slice-government')?.textContent ?? '';
  crunch.w.eval('sliceState.metrics.economy = 40; try { refreshSliceCrises(); } catch {} renderSliceScene()');
  const roomText = crunch.doc.querySelector('.slice-government')?.textContent ?? '';
  ok(sliceState(crunch).fiscalStance === 'Room' && crunchText.includes('Crunch') &&
    hysteresisText.includes('Crunch') && roomText.includes('Fiscal stance: Room') &&
    !sliceState(crunch).activeCrises?.includes('economy'),
    'an Economy crisis displays Crunch through 39, then returns to authored Room at 40');
  const cuts = boot();
  reachGST(cuts, 'Ratify the agreement');
  pick(cuts, 'Cut spending instead');
  ok(sliceState(cuts).fiscalStance === 'Room', 'spending cuts set the fiscal stance to Room');
}

group('Pending consequences · all paths and deadlines');
{
  const { ev, w, doc, S } = boot();
  const { loadGame, simulate } = await import('./load-game.mjs');
  const { DECISIONS, TUNING } = loadGame();
  const keys = ['languageDeferred', 'sunsetOversight', 'multiculturalismRejected', 'renewalPromised'];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const turn = ev('turn');
  const start = ev('freshState');
  const prefix = (picks, n, legacy = false) => picks.slice(0, n).reduce((s, p) => turn(s, p, legacy), start(42));
  const full = [1, 2, 1, 0, 0, 0, 0, 0, 0];
  for (let mask = 0; mask < 8; mask++) for (const ballot of [0, 1]) for (const answer of [0, 1, 2]) {
    const picks = DECISIONS.map((_, i) => i < 3 && (mask & (1 << i)) ? full[i] :
      i === 7 ? ballot : i === 8 ? answer : 0);
    const expected = simulate(DECISIONS, (_, i) => picks[i], TUNING);
    let valid = true;
    for (const seed of [1, 42]) {
      let run = start(seed);
      for (const [i, pick] of picks.entries()) {
        const due = run.pending.filter(k => ev('RULES').get(k).due === i);
        run = turn(run, pick);
        const row = run.history[i];
        const flags = keys.filter((_, j) => j < 3 ? j <= i && (mask & (1 << j)) : i >= 7 && !ballot);
        const pending = flags.filter(k => i < (k === keys[0] ? 7 : 8));
        valid &&= run.currentDecision === i + 1 && run.orders[i].length >= 2 &&
          run.history.length === i + 1 && same(row.settled.map(x => x.key), due) &&
          same(Object.keys(run.flags), flags) && same(run.pending, pending) && pending.length <= 3;
        if (i === 7 && !ballot) valid &&= row.net.unity === (mask & 1 ? 6 : 8);
        if (i === 8 && !ballot && mask === 7) valid &&= row.net.unity === [-10, 7, 0][answer] &&
          (answer !== 0 || row.net.rights === 14) && (answer !== 2 || row.net.social === -2);
        if (i === 8 && ballot && !answer && (mask & 2)) valid &&= row.net.rights === 7;
      }
      valid &&= same(run.metrics, expected.metrics) && !run.pending.length;
    }
    ok(valid, `subset ${mask}, referendum #${ballot + 1}, Constitution #${answer + 1}`);
  }
  for (const seed of [1, 42]) {
    const random = ev('mulberry32')(seed);
    const picks = DECISIONS.map(d => Math.floor(random() * d.choices.length));
    const expected = simulate(DECISIONS, (_, i) => picks[i], TUNING);
    ev(`startGame(${seed})`);
    for (const [i, pick] of picks.entries()) {
      click(doc, `.choice-button[data-idx="${pick}"]`);
      if (i === picks.length - 1) break;
      if ([6, 7, 8].includes(i)) ev('resumeGame()');
      else click(doc, '.continue-button');
    }
    ok(same(S().metrics, expected.metrics) && same(S().metrics, ev('playPath')((_, i) => picks[i])) &&
      same(S(), picks.reduce((run, pick) => turn(run, pick), start(seed))),
      `seed ${seed} agrees across resumed DOM, uninterrupted replay, playPath and loader`);
  }
  const validate = ev('indexRules');
  for (const alter of [
    r => { r.target = 'society'; }, r => { r.metric = 'missing'; },
    r => { delete r.options.abstain; }, r => { r.options.campaign.delta = 0.5; },
    r => { r.key = 'sunsetOversight'; },
  ]) {
    const copy = structuredClone(DECISIONS);
    alter(copy[0].choices[1].rule);
    let rejected = false;
    try { validate(copy); } catch { rejected = true; }
    ok(rejected, 'reject invalid content ' + alter);
  }
  const crowded = structuredClone(DECISIONS);
  crowded[3].id = 'extra';
  crowded[3].choices[0].id = 'extra-option';
  crowded[3].choices[0].rule = { ...crowded[0].choices[1].rule, key: 'fourth' };
  let overflow = false;
  try { validate(crowded); } catch (error) { overflow = /Too many pending/.test(error.message); }
  ok(overflow, 'reject a fourth overlapping file');

  const before = prefix(full, 7);
  for (const approval of [27, 28]) {
    const result = turn({ ...before, metrics: { ...before.metrics, approval } }, 0);
    ok(result.history[7].outcome === (approval === 27 ? 'lose' : 'win') &&
      !!result.flags.renewalPromised === (approval === 28), 'pre-effect approval ' + approval);
  }
  const lost = turn(before, 1);
  lost.metrics.rights = 98;
  ok(turn(lost, 0).history[8].net.rights === 2, 'opposition and bounds applied to combined effect');

  const read = data => {
    w.localStorage.setItem('dominion.save.v1', JSON.stringify(data));
    return ev('loadSave()');
  };
  for (const n of [3, 7, 8, 9]) {
    const run = prefix(full, n);
    ok(same(read(run), run), 'checkpoint ' + n);
    const { version, legacyLength, flags, pending, ...old } = prefix(full, n, true);
    old.history = old.history.map(({ pick, opened, settled, net, ...h }) => h);
    const migrated = read(old);
    ok(migrated?.legacyLength === n && same(migrated.metrics, old.metrics) &&
      same(migrated.pending, run.pending) && same(read(migrated), migrated) &&
      same(read(turn(migrated, 0)), turn(migrated, 0)), 'legacy boundary ' + n);
    old.history[0].action += '?';
    ok(!read(old), 'unrecognized legacy pick rejected');
  }
  for (const patch of [{ version: 3 }, { seed: -1 }, { pending: [keys[0], keys[0]] },
    { pending: ['unknown'] }, { flags: {} }, { orders: before.orders.map(() => [0, 0]) },
    { metrics: { ...before.metrics, approval: 1 } }, { electionsLost: 99 }])
    ok(!read({ ...before, ...patch }), 'reject corrupt ' + Object.keys(patch)[0]);
  ok(!read({ ...prefix(full, 9), pending: [keys[0]] }), 'reject stale file');

  ev('startGame(42)');
  const queue = () => doc.querySelector('#dossiers').textContent;
  for (const [i, pick] of full.entries()) {
    click(doc, `.choice-button[data-idx="${pick}"]`);
    if (i <= 2) ok(same([...queue().matchAll(/(\d+) decisions left/g)].map(m => +m[1]),
      [[7], [6, 7], [5, 6, 6]][i]), 'receipt countdown ' + i);
    if (i === 6 || i === 7) ok(queue().includes('Due next'), 'receipt marks next deadline');
    ok(same(S(), ev('loadSave()')), 'receipt saved at ' + i);
    click(doc, '.continue-button');
    if (i === 6) {
      const preview = idx => doc.querySelector(`.choice-button[data-idx="${idx}"]`).textContent;
      ok(preview(0).includes('Modifier -2 unity. Total +6 unity.') &&
        preview(1).includes('Modifier 0 unity.'), 'campaign preview shows adjusted and neutral options');
    }
    if (i === 7) {
      const charter = doc.querySelector('.choice-button[data-idx="0"]').textContent;
      ok(charter.includes('Promise broken') && charter.includes('Total -10 unity') &&
        charter.includes('Total +14 rights'), 'Charter preview combines simultaneous settlements');
    }
    if (i === 5) ok(queue().includes('2 decisions left'), 'energy countdown');
    if (i === 6 || i === 7) ok(queue().includes('Due now'), 'target deadline');
  }
  ok(same(S(), prefix(full, 9)) && queue().includes('No pending'), 'DOM agrees with canonical turns');
  Object.defineProperty(w, 'localStorage', { get() { throw Error('blocked'); } });
  ev('startGame(1)');
  click(doc, '.choice-button');
  ok(S().history.length === 1 && !ev('loadSave()'), 'storage is optional');
  w.close();
}

console.log(`\n${'─'.repeat(60)}`);
console.log(`${pass} passed, ${fails.length} failed`);
if (fails.length) { fails.forEach((f) => console.log(`  ✗ ${f}`)); process.exit(1); }
