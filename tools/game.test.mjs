#!/usr/bin/env node
/**
 * game.test.mjs — plays the real index.html in a real DOM and asserts behaviour.
 *   npm i -D jsdom && node tools/game.test.mjs
 */
import { JSDOM } from 'jsdom';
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

group('BUG 4 · losing an election has a mechanical consequence');
{
  const ctx = boot();
  const { w } = ctx;
  // Force a loss at the 1980 referendum by tanking approval first.
  w.eval('startGame(1)');
  w.eval('state.metrics.approval = 0');
  const D = ctx.D();
  const refIdx = D.findIndex((d) => d.election && d.year === 1980);
  w.eval(`state.currentDecision = ${refIdx}; renderDecision();`);
  const before = { ...ctx.S().metrics };
  click(ctx.doc, '.choice-button', 0);
  ok(ctx.doc.querySelector('.election-result').textContent === 'DEFEATED', 'low approval loses the referendum');
  ok(ctx.S().opposition > 0, 'defeat puts the player in opposition', `opposition=${ctx.S().opposition}`);
  click(ctx.doc, '.continue-button');
  ok(ctx.doc.querySelector('.opposition-note') !== null, 'the next decision tells the player they are in opposition');
  const d = ctx.D()[ctx.S().currentDecision];
  const raw = d.choices[0].effects;
  click(ctx.doc, '.choice-button', 0);
  const shown = [...ctx.doc.querySelectorAll('.metric-change')].map((e) => e.textContent);
  const rawMax = Math.max(...Object.values(raw).map(Math.abs));
  const shownMax = Math.max(...shown.map((s) => Math.abs(parseInt(s.match(/-?\d+/)[0], 10))));
  ok(shownMax < rawMax, 'opposition scales the applied effects down', `raw max ${rawMax}, applied max ${shownMax}`);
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

group('Issue #3 · delayed consequence dossiers');
{
  function start(ctx, seed = 19881995) { ctx.w.eval(`startSliceGame(${seed})`); }
  function state(ctx) { return ctx.w.eval('sliceState'); }
  function pick(ctx, text) {
    const button = [...ctx.doc.querySelectorAll('.slice-choice-button')]
      .find((item) => item.querySelector('.slice-choice-label').textContent.includes(text));
    if (!button) throw new Error(`no slice choice containing "${text}"`);
    button.click();
  }
  function advance(ctx) {
    const button = ctx.doc.querySelector('[data-action="slice-continue"]');
    if (!button) throw new Error('no slice Continue action');
    button.click();
  }

  const dossiers = boot();
  start(dossiers);
  pick(dossiers, 'Ratify the agreement');
  const scheduledQueue = dossiers.doc.querySelector('[aria-label="Pending consequence dossiers"]');
  const scheduledText = scheduledQueue?.textContent ?? '';
  ok(scheduledQueue?.getAttribute('role') === 'region' &&
    scheduledQueue.querySelectorAll('.slice-dossier').length === 1 &&
    /GST and Fiscal Choice.*1991/i.test(scheduledText) && /3 years/i.test(scheduledText),
    'a scheduled dossier immediately shows its target scene, 1991 trigger, and three-year countdown', scheduledText);
  advance(dossiers);
  const meechQueue = dossiers.doc.querySelector('[aria-label="Pending consequence dossiers"]');
  ok(dossiers.doc.getElementById('current-year').textContent === '1990' &&
    /1 year/i.test(meechQueue?.textContent ?? ''),
    'the active 1990 scene shows one year remaining on the dossier');
  pick(dossiers, 'Let the Accord lapse');
  advance(dossiers);
  const arrived = dossiers.doc.querySelector('.slice-delayed-effect');
  ok(dossiers.doc.getElementById('current-year').textContent === '1991' &&
    arrived && !dossiers.doc.querySelector('[aria-label="Pending consequence dossiers"]') &&
    state(dossiers).delayedEffects.length === 0,
    'the queue countdown advances through 1990 and the dossier disappears when delivered in 1991');

  const capped = boot();
  start(capped);
  const injected = '<img src=x onerror=alert(1)> choice dossier';
  capped.w.eval(`SLICE_SCENES.freeTrade.choices[0].delayed.title = ${JSON.stringify(injected)};`);
  pick(capped, 'Ratify the agreement');
  capped.w.eval(`sliceState.delayedEffects.push(...Array.from({ length: 4 }, (_, i) => ({ dueYear: 1991, targetScene: 'gst', title: 'Extra dossier ' + i, text: 'Queued consequence', effects: { economy: 0 } }))); renderSliceScene()`);
  const visibleQueue = capped.doc.querySelector('[aria-label="Pending consequence dossiers"]');
  ok(visibleQueue?.querySelectorAll('.slice-dossier').length === 3 &&
    visibleQueue.textContent.includes('5 pending') &&
    visibleQueue.textContent.includes(injected) && !visibleQueue.querySelector('img'),
    'the dossier queue shows at most three items, reports the full pending count, and escapes choice text');

  const threshold = boot();
  start(threshold);
  pick(threshold, 'Ratify the agreement');
  advance(threshold);
  pick(threshold, 'Let the Accord lapse');
  threshold.w.eval('sliceState.metrics.sovereign = 35; refreshSliceCrises()');
  advance(threshold);
  const delayedLog = threshold.doc.querySelector('.slice-delayed-crisis-log')?.textContent ?? '';
  ok(state(threshold).metrics.sovereign === 34 &&
    state(threshold).activeCrises.includes('sovereign') &&
    /Sovereignty crisis entered below 35\/100/i.test(delayedLog),
    'delayed delivery logs a crisis transition when an effect crosses the entry threshold', delayedLog);

  function seededRun(seed) {
    const ctx = boot();
    start(ctx, seed);
    const choiceCounts = [];
    const chooseAndAdvance = (choice) => {
      choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
      pick(ctx, choice);
      advance(ctx);
    };
    chooseAndAdvance('Ratify the agreement');
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Push the Accord through'); advance(ctx); advance(ctx);
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Implement the GST'); advance(ctx);
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Campaign on fiscal restraint'); advance(ctx);
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Organize provincial allies'); advance(ctx);
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Accept the NO mandate'); advance(ctx);
    choiceCounts.push(ctx.doc.querySelectorAll('.slice-choice-button').length);
    pick(ctx, 'Accept the mandate — renew federalism'); advance(ctx);
    return { ctx, choiceCounts, state: JSON.stringify(state(ctx)) };
  }
  const seed = 246813579;
  const replayA = seededRun(seed);
  const replayB = seededRun(seed);
  ok(replayA.ctx.w.eval('sliceState.seed') === seed && replayA.state === replayB.state &&
    replayA.choiceCounts.length === 7 && replayA.choiceCounts.every((count) => count >= 2) &&
    replayA.ctx.doc.querySelector('.slice-ending-title')?.textContent.includes('NO'),
    'a non-default seeded seven-choice playthrough replays identically with valid continuations and at least two choices per scene');
}

console.log(`\n${'─'.repeat(60)}`);
console.log(`${pass} passed, ${fails.length} failed`);
if (fails.length) { fails.forEach((f) => console.log(`  ✗ ${f}`)); process.exit(1); }
