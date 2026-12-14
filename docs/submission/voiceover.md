# Voiceover for the demo video (ElevenLabs)

Fitted to the recorded run of 2026-12-14. Its timeline is 2:56, from the end of the 3-2-1 countdown to the end of the closing card.

**How to use:**
1. Generate **one clip per chapter**: paste each code block below as its own generation.
2. Place each clip at its start time, so the voice never drifts.
3. Use no music, because the rules forbid copyrighted music.

Each clip is sized to end about a second before the next chapter at speed 1.0.

## All chapters in one paste (Eleven Multilingual v2)

Paste the whole block below into Text to Speech in one go. It is 2,296 characters, under the 5,000 limit.

- **Settings:** model Eleven Multilingual v2; speed at the default; stability about 50–60 %.
- **Breaks:** each chapter ends with a 1.5 s `<break>`, which Multilingual v2 reads. There are only 9 breaks, to avoid the speed glitches ElevenLabs warns about.
- **AION:** Multilingual v2 does not read phoneme tags. If the voice says "ay-ON", replace `AION` with `Eye-on` in the text.

After generating, the chapter breaks show as 1.5 s silences in the waveform. Cut at each one and slide each piece to its start time:

| # | Start | Chapter | First words |
|---|---|---|---|
| 0 | 0:00.0 | Title | "When a sensor…" |
| 1 | 0:13.7 | Overview | "This is AION Studio…" |
| 2 | 0:26.4 | Machine Builder | "You describe the machine…" |
| 3 | 0:46.9 | Compiler | "The Morpheus compiler…" |
| 4 | 1:01.5 | QNX target | "We build it…" |
| 5 | 1:11.5 | Digital Twin | "Now a live run…" |
| 6 | 1:34.6 | Four machines | "The same toolchain…" |
| 7 | 2:01.8 | Time Debugger | "Every run can be debugged…" |
| 8 | 2:27.5 | Experiment Lab | "In the Experiment Lab…" |
| 9 | 2:51.1 | Close | "AION. Compile reality…" |

Played straight through without cuts, the voice gets ahead of the video in the later chapters (the Twin, Debugger and Lab chapters have more screen time than words), so make the cuts.

```
When a sensor, motor or process fails, a robot must react in a bounded, explainable way. AION, a developer tool for Q-N-X eight, turns that logic into compiled, tested, replayable code. <break time="1.5s" />

This is AION Studio, live on a Q-N-X eight target. The overview shows capabilities, fault-detection delay, the controlled stop, and ticks replayed on Q-N-X. <break time="1.5s" />

You describe the machine once, as a knowledge graph: components, the resources they provide, and the capabilities they enable, all typed by our ontology. Each node shows its rule, interfaces, ontology class and live health. The same graph is one YAML file, the single source of truth. <break time="1.5s" />

The Morpheus compiler validates that graph and generates C plus plus: the safety policy, the command law, reply checks and unit tests, all stamped with a hash of the specification. <break time="1.5s" />

We build it with Q plus plus for Q-N-X eight. Each machine gets its own supervisor and bridge, and the generated tests pass on Q-N-X. <break time="1.5s" />

Now a live run. The physics runs on the host, but every twenty-millisecond decision is made on Q-N-X, over native message passing. The lidar goes stale, and five ticks later, Q-N-X revokes navigation and stops the robot. When fresh data returns, it drives on. <break time="1.5s" />

The same toolchain drives very different hardware. A six-axis arm stops when joint three fails. A field rover stops when its motor-controller link drops. And a quadcopter holds position when GPS is lost. Each machine has its own knowledge graph, its own compiled policy, and its own supervisor on the same Q-N-X target. <break time="1.5s" />

Every run can be debugged after the fact, tick by tick. The causal chain links the root fault to the stop. Chronos explains the loss through the ontology, finds the minimal repair, and forks the run on Q-N-X, to show what an earlier fix would have changed. <break time="1.5s" />

In the Experiment Lab, faults come in families drawn from the ontology. This one stalls the Q-N-X supervisor itself: every message send hits its twenty-millisecond timeout, and the command fails safe to zero. AION then compares the faulted run with an automatic mitigation. <break time="1.5s" />

AION. Compile reality, debug time.
```

## Pronunciation

The words are spelled out in the text, so these work on every model:

| On screen | Written in the script as | Spoken |
|---|---|---|
| QNX | `Q-N-X` | "cue en ex". QNX is commonly said letter by letter. If your team says "cue-nix", replace `Q-N-X` with `Cue-nix` everywhere |
| AION | `AION` (v3/v4); phoneme tag on v2 | "EYE-on" |
| QNX 8.0 | `Q-N-X eight` | "cue en ex eight" |
| q++ | `Q plus plus` | |
| C++ | `C plus plus` | |
| YAML | `YAML` | "YAM-ul" (models say it correctly) |
| LiDAR | `lidar` | "LY-dar" |
| MORPHEUS / CHRONOS | `Morpheus` / `Chronos` | "MOR-fee-us" / "KROH-noss" |
| MsgSend | `message send` | |

On `eleven_v4` you can instead write AION in IPA, `/ˈaɪ.ɒn/`, if the voice says "ay-ON".

## Version A: Eleven v3 / v4 (recommended; no SSML)

Pauses use `[pause]`, ellipses and line breaks. Settings: speed 1.0, stability "Natural".

**Clip 0, starts 0:00.0 (Title and problem, 13.7 s)**
```
When a sensor, motor or process fails... a robot must react in a bounded, explainable way.
[pause]
AION, a developer tool for Q-N-X eight, turns that logic into compiled, tested, replayable code.
```

**Clip 1, starts 0:13.7 (Overview, 12.7 s)**
```
This is AION Studio, live on a Q-N-X eight target.
The overview shows capabilities, fault-detection delay, the controlled stop, and ticks replayed on Q-N-X.
```

**Clip 2, starts 0:26.4 (Machine Builder, 20.5 s)**
```
You describe the machine once, as a knowledge graph: components, the resources they provide, and the capabilities they enable, all typed by our ontology.
[pause]
Each node shows its rule, interfaces, ontology class and live health.
The same graph is one YAML file... the single source of truth.
```

**Clip 3, starts 0:46.9 (Compiler, 14.6 s)**
```
The Morpheus compiler validates that graph and generates C plus plus: the safety policy, the command law, reply checks and unit tests, all stamped with a hash of the specification.
```

**Clip 4, starts 1:01.5 (On the QNX target, 10.0 s)**
```
We build it with Q plus plus for Q-N-X eight. Each machine gets its own supervisor and bridge, and the generated tests pass on Q-N-X.
```

**Clip 5, starts 1:11.5 (Digital Twin, live, 23.1 s)**: the LiDAR fault appears on screen at about 1:20
```
Now a live run. The physics runs on the host, but every twenty-millisecond decision is made on Q-N-X, over native message passing.
[pause]
The lidar goes stale... and five ticks later, Q-N-X revokes navigation and stops the robot.
[pause]
When fresh data returns, it drives on.
```

**Clip 6, starts 1:34.6 (Four machines, 27.2 s)**
```
The same toolchain drives very different hardware.
A six-axis arm stops when joint three fails.
A field rover stops when its motor-controller link drops.
And a quadcopter holds position when GPS is lost.
[pause]
Each machine has its own knowledge graph, its own compiled policy, and its own supervisor on the same Q-N-X target.
```

**Clip 7, starts 2:01.8 (Time Debugger, 25.7 s)**
```
Every run can be debugged after the fact, tick by tick.
The causal chain links the root fault to the stop.
[pause]
Chronos explains the loss through the ontology, finds the minimal repair, and forks the run on Q-N-X, to show what an earlier fix would have changed.
```

**Clip 8, starts 2:27.5 (Experiment Lab, 23.6 s)**
```
In the Experiment Lab, faults come in families drawn from the ontology.
This one stalls the Q-N-X supervisor itself: every message send hits its twenty-millisecond timeout... and the command fails safe to zero.
[pause]
AION then compares the faulted run with an automatic mitigation.
```

**Clip 9, starts 2:51.1 (Close, 5.1 s)**
```
AION. Compile reality... debug time.
```

## Version B: Eleven v2 / Flash (SSML)

These models read `<break time="…"/>` (at most 3 s; keep to one or two per clip, or the speed can shift) and `<phoneme>` tags. The phoneme tag for AION works on Flash v2 / Turbo v2 / English v1; on other v2 models, write `AION` plainly.

**Clip 0, 0:00.0**
```
When a sensor, motor or process fails, a robot must react in a bounded, explainable way. <break time="0.6s" /> <phoneme alphabet="ipa" ph="ˈaɪ.ɒn">AION</phoneme>, a developer tool for Q-N-X eight, turns that logic into compiled, tested, replayable code.
```

**Clip 1, 0:13.7**
```
This is <phoneme alphabet="ipa" ph="ˈaɪ.ɒn">AION</phoneme> Studio, live on a Q-N-X eight target. <break time="0.3s" /> The overview shows capabilities, fault-detection delay, the controlled stop, and ticks replayed on Q-N-X.
```

**Clip 2, 0:26.4**
```
You describe the machine once, as a knowledge graph: components, the resources they provide, and the capabilities they enable, all typed by our ontology. <break time="0.6s" /> Each node shows its rule, interfaces, ontology class and live health. The same graph is one YAML file, the single source of truth.
```

**Clip 3, 0:46.9**
```
The Morpheus compiler validates that graph and generates C plus plus: the safety policy, the command law, reply checks and unit tests, all stamped with a hash of the specification.
```

**Clip 4, 1:01.5**
```
We build it with Q plus plus for Q-N-X eight. Each machine gets its own supervisor and bridge, and the generated tests pass on Q-N-X.
```

**Clip 5, 1:11.5**
```
Now a live run. The physics runs on the host, but every twenty-millisecond decision is made on Q-N-X, over native message passing. <break time="0.8s" /> The lidar goes stale, and five ticks later, Q-N-X revokes navigation and stops the robot. <break time="0.8s" /> When fresh data returns, it drives on.
```

**Clip 6, 1:34.6**
```
The same toolchain drives very different hardware. A six-axis arm stops when joint three fails. A field rover stops when its motor-controller link drops. And a quadcopter holds position when GPS is lost. <break time="0.7s" /> Each machine has its own knowledge graph, its own compiled policy, and its own supervisor on the same Q-N-X target.
```

**Clip 7, 2:01.8**
```
Every run can be debugged after the fact, tick by tick. The causal chain links the root fault to the stop. <break time="0.6s" /> Chronos explains the loss through the ontology, finds the minimal repair, and forks the run on Q-N-X, to show what an earlier fix would have changed.
```

**Clip 8, 2:27.5**
```
In the Experiment Lab, faults come in families drawn from the ontology. This one stalls the Q-N-X supervisor itself: every message send hits its twenty-millisecond timeout, and the command fails safe to zero. <break time="0.6s" /> <phoneme alphabet="ipa" ph="ˈaɪ.ɒn">AION</phoneme> then compares the faulted run with an automatic mitigation.
```

**Clip 9, 2:51.1**
```
<phoneme alphabet="ipa" ph="ˈaɪ.ɒn">AION</phoneme>. <break time="0.4s" /> Compile reality, debug time.
```

## Timing check

| Clip | Start | Chapter length | Words | Spoken at about 150 wpm, plus pauses |
|---|---|---|---|---|
| 0 | 0:00.0 | 13.7 s | 31 | ~12.4 s + 0.6 s |
| 1 | 0:13.7 | 12.7 s | 24 | ~9.6 s |
| 2 | 0:26.4 | 20.5 s | 47 | ~18.8 s + 0.6 s |
| 3 | 0:46.9 | 14.6 s | 30 | ~12.0 s |
| 4 | 1:01.5 | 10.0 s | 25 | ~10.0 s (tight: use speed 1.05 if it overruns) |
| 5 | 1:11.5 | 23.1 s | 44 | ~17.6 s + 1.6 s |
| 6 | 1:34.6 | 27.2 s | 53 | ~21.2 s + 0.7 s |
| 7 | 2:01.8 | 25.7 s | 47 | ~18.8 s + 0.6 s |
| 8 | 2:27.5 | 23.6 s | 43 | ~17.2 s + 0.6 s |
| 9 | 2:51.1 | 5.1 s | 5 | ~2.0 s + 0.4 s |

If a clip comes out longer than its chapter, raise that clip's speed (1.05 to 1.1) rather than cutting words. In clip 5, "The lidar goes stale" should land at about 1:20, when the twin turns red; lengthen or shorten its first pause to match.
