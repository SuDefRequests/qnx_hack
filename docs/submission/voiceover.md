# Voiceover for the demo video (ElevenLabs)

This narration fits the **story-first** demo:
- It opens on the payoff: a robot stopping itself on QNX.
- Then it explains AION in five steps: Describe → Compile → Run on QNX → Debug time → Prove.
- It closes on the measured results.

The recording autopilot holds every chapter to a fixed start time, so the times below are known before recording. They hold as long as the autopilot log shows no `LATE` lines.

| # | Start | Chapter | On screen |
|---|---|---|---|
| 0 | 0:00 | Cold open | The warehouse robot runs live on QNX; the LiDAR goes stale; a callout reads "LiDAR data stale → robot stopped" |
| 1 | 0:17 | What AION is | Title card, then "Every robot needs rules for when a part fails": the hand-written approach compared with AION, and the five steps |
| 2 | 0:31 | Step 1 · Describe | Machine Builder: the navigation node, its rule, ontology type, live health, YAML file |
| 3 | 0:56 | Step 2 · Compile | MORPHEUS generates C++, tests, spec hash |
| 4 | 1:13.7 | Step 3 · Run on QNX | Real terminal: QNX 8.0, 4 supervisor/bridge pairs, generated tests passing on QNX |
| 5 | 1:25 | Same tool, any machine | The arm, the rover and the drone, each with its fault |
| 6 | 1:52 | Step 4 · Debug time | Jump to the revoke, causal chain, CHRONOS repair and its re-run on QNX |
| 7 | 2:14 | Step 5 · Prove it | Experiment Lab: freeze the QNX supervisor, then compare the faulted run with an automatic fix |
| 8 | 2:37 | Results | 4 machines · 1,221 / 1,221 generated test checks · 13 / 13 fault experiments, all on QNX |
| 9 | 2:44 | Close | AION · Compile reality. Debug time. · repo link. Ends at 2:50 |

## All chapters in one paste (Eleven Multilingual v2)

Paste the whole block into Text to Speech in one go; it is well under the 5,000-character limit.

- **Settings:** speed at the default; stability about 50–60 %.
- **Breaks:** each chapter ends with a 1.5 s `<break>`. After generating, cut at each 1.5 s silence and slide each piece to its start time from the table above.
- **AION:** Multilingual v2 does not read phoneme tags. If the voice says "ay-ON", replace `AION` with `Eye-on`.

```
This warehouse robot drives itself; every twenty milliseconds, Q-N-X decides what it may do. <break time="0.8s" /> The lidar goes stale... and a hundred milliseconds later, it stops. <break time="0.6s" /> Who wrote that rule? Nobody, by hand. AION compiled it. <break time="1.5s" />

This is AION, a developer tool for Q-N-X eight. Every robot needs rules for when a part fails. Written by hand, they're scattered and hard to debug. AION fixes that, in five steps. <break time="1.5s" />

Step one: describe. You tell AION what the robot depends on. The lidar feeds localization, which feeds navigation. Lose navigation, and the robot must stop. Every part has a type from a shared ontology, so AION knows what it is and how it can fail. And it's all one file, reviewable in git. <break time="1.5s" />

Step two: compile. Morpheus checks the description and generates C plus plus: the safety policy and its unit tests, stamped with the spec's hash, so they never drift apart. <break time="1.5s" />

Step three: run on Q-N-X. Built with Q plus plus, each machine gets a native supervisor that talks over Q-N-X message passing. The generated tests pass on the target. <break time="1.5s" />

The same tool works for any machine. A robot arm: joint three fails, and it's commanded to zero velocity. A field rover: its motor-controller link drops, and it stops. An inspection drone: GPS drops out, and it holds position. Change the description... not the code. <break time="1.5s" />

Step four: debug time. Every twenty-millisecond decision is recorded, so you can rewind any run and jump to the exact tick an ability was lost. The causal chain shows why. Then Chronos finds the smallest repair, and re-runs it on Q-N-X to prove the fix. <break time="1.5s" />

Step five: prove it. Break the robot on purpose, using faults from its own ontology. Here we freeze the Q-N-X supervisor itself: every message times out after twenty milliseconds, and the command fails safe to zero. AION then compares it with an automatic fix. <break time="1.5s" />

All of it, measured on a real Q-N-X eight target. <break time="1.5s" />

AION. Compile reality... debug time.
```

## Timing check

Word counts below include the cold open's two short pauses. "Fits at" is the duration at about 2.4 words per second.

| # | Start | Slot | Words | Fits at |
|---|---|---|---|---|
| 0 | 0:00 | 17 s | 35 | ~15 s (the LiDAR line should land at about 0:07, when the red callout appears) |
| 1 | 0:17 | 14 s | 32 | ~13 s |
| 2 | 0:31 | 25 s | 52 | ~22 s |
| 3 | 0:56 | 15 s | 29 | ~12 s |
| 4 | 1:13.7 | 11.3 s | 29 | ~12 s (tight: generate this piece at speed 1.05–1.1) |
| 5 | 1:25 | 27 s | 45 | ~19 s (arm, rover and drone each land as their twin appears) |
| 6 | 1:52 | 22 s | 45 | ~19 s |
| 7 | 2:14 | 23 s | 44 | ~18 s |
| 8 | 2:37 | 7 s | 10 | ~4 s |
| 9 | 2:44 | 6 s | 5 | ~3 s |

If a piece runs longer than its slot, raise that piece's speed to 1.05–1.1 and regenerate it alone; don't cut the words.

## Pronunciation

| On screen | Written as | Spoken |
|---|---|---|
| QNX | `Q-N-X` | "cue en ex" (swap to `Cue-nix` everywhere if your team says it that way) |
| QNX 8.0 | `Q-N-X eight` | |
| AION | `AION` | "EYE-on" |
| q++ / C++ | `Q plus plus` / `C plus plus` | |
| LiDAR | `lidar` | "LY-dar" |
| MORPHEUS / CHRONOS | `Morpheus` / `Chronos` | "MOR-fee-us" / "KROH-noss" |
