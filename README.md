# 🍁 Dominion

**Replay Canada, 1968–2030.**

You are elected Prime Minister in April 1968. You face 23 real decisions — the
Official Languages Act, the October Crisis, the NEP, patriation, free trade, two
Quebec referendums, Kyoto, the oil sands, CERB, the Trump tariffs — and four
elections. Then you find out what your Canada looks like in 2030.

Everyone thinks they would have done better. The game measures whether you did:
the real timeline is played through the same rules and scored, so "you beat
history" means something specific.

Open `index.html`. No build step, no dependencies, one file.

---

## Repository layout

| File | Role |
|---|---|
| `index.html` | **The game, and the single source of truth for its data.** |
| `AUDIT.md` | Design and engineering analysis — findings, evidence, recommendations. |
| `DECISION_TREE.md` | *Generated.* Full decision map, metric tables, Mermaid graph. |
| `game_data.json` | *Generated.* Machine-readable export of the decision tree. |
| `tools/` | Analysis and test harness. |

`DECISION_TREE.md` and `game_data.json` are **generated** — don't edit them by
hand. Change `index.html`, then run `npm run docs`.

---

## Development

```bash
npm install       # jsdom, for the DOM tests
npm test          # DOM integration and deterministic path tests
npm run balance   # static analysis and sampled balance report
npm run check     # everything, exits nonzero on regression — use this in CI
npm run docs      # regenerate the derived files
npm run suggest   # minimal edits for outstanding balance findings
npm run serve     # http://localhost:8080
```

### Stateful prototype slice

The start screen also offers **Play the 1988–1999 Slice**: a deterministic,
seven-choice scenario covering Free Trade, Meech Lake (1990), the GST (1991),
a fixed 1993 Progressive Conservative defeat, opposition action, and the 1995
Quebec referendum. The 1995 NO and YES routes have different 1996 endpoints.
The YES route intentionally stops at the opening of sovereignty negotiations;
it does not model the detailed settlement pack. This prototype is separate from
the original 1968–2030 V1 mode and does not retrofit its linear decision list.

### Political Capital, crises, and fiscal stance

The slice adds a small Political Capital balance: it starts at **3**, ranges from
0 to 5, and pays for marked agreements and coordination. The 1988 managed-trade
safeguards and 1991 provincial GST harmonization each cost 3. Recover **+1 after
each accepted choice**, up to 5; recovery pauses while any crisis is active. So
spending on the 1988 safeguards leaves too little for GST harmonization in 1991,
while choosing ratification and saving the capital makes the later option
available. The GST option explains its required and available balance when it
cannot be afforded, and direct unaffordable calls have no effect.

Unity, Economy, Rights & Liberties, Environment, Sovereignty, and Social
Protection enter crisis below **35/100**; a crisis clears only at **40/100**.
Each score shows its entry and recovery thresholds and any active crisis. The
consequence log states when a crisis starts or clears and whether Political
Capital recovery was paused. Approval is not part of the crisis set. In the YES
resolution, an active Unity crisis adds a separate emergency stabilization
choice: spend 2 Political Capital for +8 Unity. The original open-negotiations
choice keeps its original Unity −2 effect and unresolved ending.

Fiscal Stance is one of **Tight**, **Room**, or **Crunch**—not a separate
financial dashboard. Tight is the default; the GST and provincial harmonization
set Room, as do spending cuts (which narrow the deficit), while the hidden
manufacturers’ tax keeps Tight. Room means more flexibility to respond; Tight
means less room for new commitments. An Economy crisis overlays Crunch; when
Economy recovers to 40, the authored Tight or Room stance returns.

### The tooling

`tools/balance.mjs` tracks every reachable pair of Approval and remaining
opposition turns to test election gates. Its reports cover the following.

- government-only ranges and controllable swing for every metric
- whether each election's approval gate can ever actually bind
- the best and worst achievable score (beam search)
- what the real historical timeline scores under the same rules
- the distribution of 300,000 seeded random runs
- every strictly dominated choice
- government-only decision leverage

`npm run check` compares findings with `tools/balance-baseline.json` and fails
on new problems. `tools/load-game.mjs` loads turn rules from `index.html`.
The DOM tests compare the analyzer and live game across complete runs.

### Tuning

Behavioural switches live in one `TUNING` object at the top of the game script —
choice shuffling, opposition length, the end-screen statistic,
autosave. Each is one flag to revert.

`HISTORICAL_PATH` records which choice matches what actually happened, for each
decision. It's what makes the "you beat history" claim falsifiable.

### Opposition

Set `TUNING.oppositionYears` to 0, 1 or 2. It counts policy turns after a loss.
At 0, government cards continue immediately. At 1 or 2, a fictional rival bill
replaces each eligible card. Edit its nested `bill.choices` in canonical order
(Obstruct, Amend, Let Them Own It). Effects replace the original policy entirely.
Approval tracks party support. Letting a bill pass at 50% or more after effects
can restore office early. A scheduled ballot takes priority and tests support
before campaign effects. Run `npm run docs` and `npm run check` after tuning.

---

## Credits

Inspired by [Septennat(s)](https://septennats.fr). Built for Canada 🍁
