# Round One: a boxing round driven by an event record

Two fictional fighters, rated in a CSV, box one round with nobody at the controls. The engine writes one time-stamped event record. The broadcast-style replay, the round clock, the punch stats, the scoring tracker, the commentary cues, the recap and the plain-text summary are all read from that record, so they cannot drift apart. The announcer track is left open: every cue has a slot, a word budget and a suggested line.

```
npm install
npm test            # 13 engine tests
npm run round       # sample bout: summary on screen, every output file in out/
npm run review      # plain-text summary only
node cli/round.mjs --compare saltwood.chin=80 --seeds 1000
```

The site (`site/`) is static: open `index.html` through any web server, or deploy the folder to Vercel as is. Full instructions are in `docs/handoff.md`; the footage plan is `docs/footage-plan.md`.

## Measured

All of these come from running the code in this kit; the files are in `results/`.

- **Sample round** (seed 191, chosen because it has a knockdown): Haldor Quist drops Emeka Saltwood with a straight right 1:35 into the round, Saltwood is up at five, and the cards are 10-8, 10-8, 10-8 for Quist. Quist landed 17 of 64, Saltwood 15 of 44. The record has 2,349 events (296 fight events and 2,053 footwork keyframes).
- **Same inputs, same record:** the same CSV and seed give a byte-identical record (fingerprint `89e4f7e4038d16dd`). The page re-runs the round in the browser and gets the same fingerprint as the build.
- **The record is complete:** at 3,600 of 3,600 engine ticks, the punch counters folded from the record alone equal the engine's own counters. The replay's footwork path stays within 1.02 cm of the engine's path at every tick.
- **A rating change, same seed:** raising Saltwood's chin from 62 to 80 leaves the round identical until 1:32.675, when the straight right that hurt him lands. With the better chin he is not hurt and not knocked down, and the cards go from 10-8 Quist on all three to 10-9 Saltwood on all three.
- **The same change across 1,000 seeds** (the same seeds both ways): rounds with a knockdown fall from 1.9% to 0.3%. Saltwood's share of rounds rises from 47.6% to 51.4%.
- **The sample matchup across 1,000 seeds:** Quist wins 45.2%, Saltwood 47.6%, even 7.2%; 23.3% of rounds get a split card. Quist averages 14.1 of 56.5 landed per round, Saltwood 19.4 of 46.6. One round takes about 11 ms in Node.
- **Commentary cues:** 41 cues on the round clock from 58 candidate moments, with 0 overlaps. The median play-by-play call starts 250 ms after its moment, and the latest starts 755 ms after. Every knockdown, get-up, bell and the clapper has a call. Every stat line equals the on-screen numbers at the moment it starts.
- **The rendered MP4, read back independently:** in 0 of 5,760 frames is the time code drawn in the frame off from the frame's timestamp. 41 of 41 caption cues sit at exactly their scheduled time (0 ms error), and 45 of 45 sounds are within 1 ms of their events in the encoded audio.
- **One clock against separate timers, in headless Chrome at 4× playback:**
  - With separate timers, the picture drifted up to 683 ms from the captions at normal CPU speed. With the CPU slowed 4×, it fell 135.2 s behind.
  - With one clock, the gap never exceeded one frame's draw time (112 ms and 733 ms of round time) and did not build up.
- **The open announcer track:** stand-in lines (tones of each cue's length) placed by `tools/place_announcer.py`: 41 of 41 in their slots, with onsets within 0.65 ms of the cue times.
- **Tests and QA:** 13 of 13 engine tests pass. Browser QA passes 27 of 27 checks, and axe 4.14.1 finds 0 violations in 32 views (8 tabs at 1360 and 390 px, in light and dark).

## Not measured

- **Realism against real fights:** the ratings are fictional and the engine is not fitted to real bouts. The punch rates sit in a plausible range for professional boxing, but that is not validated.
- **Footage:** none was analysed. The footage plan is a plan, as the brief asks.
- **The commentary voice:** the suggested lines are templates. No announcer audio or text-to-speech was made or tested.
- **Realistic 3D:** not built; the replay is a stylised 2D projection of 3D joints.
- **Browsers and devices:** QA ran in headless Chromium only. Safari, Firefox and real phones were not tested, and sound was not checked on a real speaker.
- **The slow-machine case:** emulated with the browser's CPU throttling, not real low-end hardware.

## Files

| Path | Contents |
|---|---|
| `engine/` | Ratings import, round engine, record index, judges, commentary, recap, exports, poses |
| `cli/round.mjs` | Command line, including the text-only review |
| `web/` | Page, broadcast replay renderer, clock test |
| `tools/` | Sound synthesis, MP4 render, sync check, timeline, announcer placement, measurements, site build, QA, PDF |
| `tests/` | Engine tests |
| `data/` | Sample fighters (`fighters.csv`) and the showcase seed |
| `docs/` | Handoff and footage plan |
| `results/` | Measured results and screenshots |

## Assets and licences

- **Fonts:** League Gothic and Asap, both under the SIL Open Font License 1.1.
- **Graphics:** drawn by code. There are no image files or third-party characters.
- **Sound:** synthesised by `tools/synth_audio.py`; nothing is sampled.
- **Fighters:** both are fictional.
