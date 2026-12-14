# Voiceover for the demo video (ElevenLabs)

This script fits the recorded story-first take of 2026-12-14. That take runs 2:50, counted from the moment the countdown card disappears.

The recording is fixed, so each line is sized to fill about 90 % of its chapter and to land on what is on screen at that moment. Adding words would make the voice run over the picture.

## 1. ElevenLabs settings

| Setting | Value |
|---|---|
| Model | Eleven Multilingual v2. It reads `<break time="…"/>` pauses and ignores phoneme tags |
| Voice | Adi (British Indian), or any calm, clear narrator |
| Speed | 1.0. Exception: piece 4 at 1.08 (see section 5) |
| Stability | 45–55 %, for a natural but steady read |
| Similarity | 75 % |
| Style exaggeration | 0–15 %, so the voice doesn't over-act |
| Speaker boost | On |
| Music | None: the rules forbid copyrighted music |

**First test:** generate piece 2 alone and time it. It should come out at about 23 s. If it comes out longer than 25 s, the voice reads slowly; set speed 1.05 for every piece.

## 2. Timing map

| # | Start | Length | Chapter | When it should land |
|---|---|---|---|---|
| 0 | 0:00.0 | 17.0 s | Cold open | "The lidar goes stale" lands at about **0:07**, when the red "LiDAR data stale → robot stopped" callout pops up |
| 1 | 0:17.0 | 14.0 s | What AION is | The title card is on for 3.6 s; "Every robot needs rules…" comes in as the comparison card appears |
| 2 | 0:31.0 | 25.0 s | Step 1 · Describe | The navigation node is spotlit at about 0:35. The ontology tab appears at about 0:42, and the YAML file at about 0:50 |
| 3 | 0:56.0 | 17.7 s | Step 2 · Compile | Generated files spotlit at about 1:02; "tests generated too" at about 1:05; "spec hash" at about 1:08 |
| 4 | 1:13.7 | 11.3 s | Step 3 · Run on QNX | The terminal types; the passing tests appear at about 1:20 |
| 5 | 1:25.0 | 27.0 s | Same tool, any machine | Arm at about 1:31, rover at about 1:37, drone at about 1:43 |
| 6 | 1:52.0 | 22.0 s | Step 4 · Debug time | Causal chain spotlit at about 1:58; CHRONOS at about 2:03; the re-run result at about 2:06 |
| 7 | 2:14.0 | 23.0 s | Step 5 · Prove it | Fault families shown from about 2:16; IPC timeout clicked at about 2:22; the comparison chart at the end |
| 8 | 2:37.0 | 7.0 s | Results | The card: 4 machines · 1,221 / 1,221 test checks · 13 / 13 experiments |
| 9 | 2:44.0 | 5.8 s | Close | AION · Compile reality. Debug time. · repo link |

## 3. Full script, one paste

Paste the whole block into Text to Speech; it is about 2,400 characters. Each chapter ends in a 1.5 s pause. After generating, cut at each 1.5 s silence and slide each piece to its start time from the map above.

```
This warehouse robot drives itself; every twenty milliseconds, Q-N-X decides what it may do. <break time="0.8s" /> The lidar goes stale... and a hundred milliseconds later, it stops. <break time="0.6s" /> Who wrote that rule? Nobody, by hand. AION compiled it. <break time="1.5s" />

This is AION, a developer tool for Q-N-X eight. Every robot needs rules for when a part fails. Hand-written, they're scattered and drift from their tests. AION fixes that in five steps. <break time="1.5s" />

Step one: describe. You draw what the robot depends on, as a knowledge graph. The lidar and I-M-U feed navigation. Lose navigation, and the robot must stop; that rule lives on the node. Every part has an ontology type, so AION knows which faults it can really have. And it's all one YAML file, reviewable in git. <break time="1.5s" />

Step two: compile. The Morpheus compiler validates that graph against the ontology, then generates C plus plus: the safety policy, the control law, and the unit tests. Every file carries the spec's hash, so code, tests and rules never drift apart. <break time="1.5s" />

Step three: run on Q-N-X. Built with Q plus plus, four native supervisors run on the target, and every generated test passes there. <break time="1.5s" />

The same tool works for any machine, each with its own graph and supervisor on the same Q-N-X target. A six-axis arm: joint three fails, and it's commanded to zero velocity. A field rover: its motor-controller link drops, and it stops instead of driving blind. An inspection drone: GPS drops out, and it holds position. Change the description... not the code. <break time="1.5s" />

Step four: debug time. Every decision is recorded, so you can rewind any run and jump to the tick an ability was lost. The causal chain shows why: GPS dropout, position hold lost, mission revoked. Then Chronos finds the smallest repair, re-runs it on Q-N-X, and the mission is never lost. <break time="1.5s" />

Step five: prove it. Break the robot on purpose. Fault families come from its ontology, so you only test faults this machine can really have. Here we freeze the Q-N-X supervisor itself: every message times out after twenty milliseconds, and the command fails safe to zero. AION compares it with an automatic fix. <break time="1.5s" />

Every number here is measured on a real Q-N-X eight target. <break time="1.5s" />

AION. Compile reality... debug time.
```

## 4. Piece by piece (to regenerate one chapter alone)

Use these if one piece comes out too long or sounds off. Generate it alone, then drop it at its start time. The cue notes say which on-screen moment each line should hit.

**Piece 0, at 0:00.0, 17 s: Cold open.** Calm and observational at first, then let "it stops" land.
```
This warehouse robot drives itself; every twenty milliseconds, Q-N-X decides what it may do. <break time="0.8s" /> The lidar goes stale... and a hundred milliseconds later, it stops. <break time="0.6s" /> Who wrote that rule? Nobody, by hand. AION compiled it.
```
Cue: "The lidar goes stale" should start when the red callout appears (about 0:07). "Who wrote that rule?" sits under "The question" label (from about 0:10).

**Piece 1, at 0:17.0, 14 s: What AION is.** Confident; this is the thesis.
```
This is AION, a developer tool for Q-N-X eight. Every robot needs rules for when a part fails. Hand-written, they're scattered and drift from their tests. AION fixes that in five steps.
```
Cue: "five steps" should land while the five step pills are visible at the bottom of the card.

**Piece 2, at 0:31.0, 25 s: Step 1 · Describe.**
```
Step one: describe. You draw what the robot depends on, as a knowledge graph. The lidar and I-M-U feed navigation. Lose navigation, and the robot must stop; that rule lives on the node. Every part has an ontology type, so AION knows which faults it can really have. And it's all one YAML file, reviewable in git.
```
Cue: "feed navigation" lands with the spotlit navigation node (about 0:35–0:38). "ontology type" lands with the Ontology tab (about 0:42). "one YAML file" lands with the spotlit editor (about 0:50).

**Piece 3, at 0:56.0, 17.7 s: Step 2 · Compile.**
```
Step two: compile. The Morpheus compiler validates that graph against the ontology, then generates C plus plus: the safety policy, the control law, and the unit tests. Every file carries the spec's hash, so code, tests and rules never drift apart.
```
Cue: "unit tests" lands as `generated_tests.cpp` is highlighted (about 1:05). "spec's hash" lands with the "stamped with the spec's hash" label (about 1:08).

**Piece 4, at 1:13.7, 11.3 s: Step 3 · Run on QNX.** Generate at **speed 1.08**; the slot is short.
```
Step three: run on Q-N-X. Built with Q plus plus, four native supervisors run on the target, and every generated test passes there.
```
Cue: "every generated test passes" lands as the green `passed` lines appear (about 1:20).

**Piece 5, at 1:25.0, 27 s: Same tool, any machine.** A little brisker; three quick examples.
```
The same tool works for any machine, each with its own graph and supervisor on the same Q-N-X target. A six-axis arm: joint three fails, and it's commanded to zero velocity. A field rover: its motor-controller link drops, and it stops instead of driving blind. An inspection drone: GPS drops out, and it holds position. Change the description... not the code.
```
Cue: each machine's line starts as its twin appears: the arm at about 1:31, the rover at about 1:37 and the drone at about 1:43. If the voice runs ahead, add `<break time="0.5s" />` before "A field rover" and before "An inspection drone".

**Piece 6, at 1:52.0, 22 s: Step 4 · Debug time.**
```
Step four: debug time. Every decision is recorded, so you can rewind any run and jump to the tick an ability was lost. The causal chain shows why: GPS dropout, position hold lost, mission revoked. Then Chronos finds the smallest repair, re-runs it on Q-N-X, and the mission is never lost.
```
Cue: "causal chain" lands with the spotlit chain (about 1:58–2:02). "Chronos" lands with the CHRONOS card (about 2:03). "never lost" lands with the re-run result on screen (about 2:06).

**Piece 7, at 2:14.0, 23 s: Step 5 · Prove it.** Build intensity on "freeze the Q-N-X supervisor itself".
```
Step five: prove it. Break the robot on purpose. Fault families come from its ontology, so you only test faults this machine can really have. Here we freeze the Q-N-X supervisor itself: every message times out after twenty milliseconds, and the command fails safe to zero. AION compares it with an automatic fix.
```
Cue: "freeze the Q-N-X supervisor" lands as "IPC timeout (QNX)" is clicked (about 2:22). "compares it with an automatic fix" lands with the spotlit chart.

**Piece 8, at 2:37.0, 7 s: Results.** Matter-of-fact.
```
Every number here is measured on a real Q-N-X eight target.
```

**Piece 9, at 2:44.0, 5.8 s: Close.** Slow and warm; let the pause breathe.
```
AION. Compile reality... debug time.
```

## 5. Length check

The "Read at 2.45 w/s" column is the estimated speaking time at 2.45 words per second, a typical narration pace.

| # | Words | Slot | Read at 2.45 w/s |
|---|---|---|---|
| 0 | 35 | 17.0 s | ~15.7 s with the two pauses |
| 1 | 32 | 14.0 s | ~13.1 s |
| 2 | 57 | 25.0 s | ~23.3 s |
| 3 | 41 | 17.7 s | ~16.7 s |
| 4 | 23 | 11.3 s | ~9.4 s (at speed 1.08: ~8.7 s; "Q-N-X" is slower than one word) |
| 5 | 61 | 27.0 s | ~24.9 s |
| 6 | 51 | 22.0 s | ~20.8 s |
| 7 | 53 | 23.0 s | ~21.6 s |
| 8 | 11 | 7.0 s | ~4.5 s |
| 9 | 5 | 5.8 s | ~3 s with the pause |

If a piece still runs over its slot, regenerate only that piece at speed 1.05–1.1. Shortening a sentence is the last resort.

## 6. Pronunciation

The script spells these out, so they work on any model:

| On screen | Written as | Spoken |
|---|---|---|
| QNX | `Q-N-X` | "cue en ex" (swap to `Cue-nix` everywhere if your team says it that way) |
| QNX 8.0 | `Q-N-X eight` | |
| AION | `AION` | "EYE-on". If the voice says "ay-ON", write `Eye-on` |
| q++ / C++ | `Q plus plus` / `C plus plus` | |
| IMU | `I-M-U` | letter by letter |
| LiDAR | `lidar` | "LY-dar" |
| MORPHEUS / CHRONOS | `Morpheus` / `Chronos` | "MOR-fee-us" / "KROH-noss" |
| YAML | `YAML` | "YAM-ul" |

## 7. Accuracy notes (every claim is backed by the recording)

- **"every twenty milliseconds" / "a hundred milliseconds later":** `step_ms: 20` and the LiDAR's `max_age_ticks: 5` in `specifications/warehouse_bot.yaml`. The Twin shows the QNX guest build, plus eval and MsgSend timing for each tick.
- **"four native supervisors … every generated test passes there":** the terminal in the recording runs `pidin` (4 supervisor/bridge pairs) and the four `policy_tests` binaries on the QNX guest: 122, 431, 360 and 308 checks, all passed.
- **"the mission is never lost":** the CHRONOS fork result in the recording shows `mission_flight lost 90 → 0 ticks`.
- **"every message times out after twenty milliseconds, and the command fails safe to zero":** the bridge's 20 ms `TimerTimeout` on `MsgSend` (`ipc_timeout_ms: 20`), shown in the Experiment Lab run.
- **"13 / 13":** `docs/evidence/2026-12-14-fleet.md`. The target is a QNX 8.0 x86_64 VMware guest; nothing in the script claims hard real-time guarantees.
