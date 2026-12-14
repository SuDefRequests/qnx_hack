# Voiceover script for the demo video (ElevenLabs)

Fitted to the recorded run of 2026-12-14 (timeline 2:56, from the end of the 3-2-1 countdown to the end of the closing card). Each block starts when its chapter appears. Generate **one clip per block** and place each at its start time, so the voice never drifts across chapters. Each block is written to finish about a second before the next chapter, at about 150 words per minute.

Suggested ElevenLabs settings: a calm, clear narration voice, stability about 50%, similarity about 75%, speed 1.0. No background music, because the rules forbid copyrighted music.

| # | Start | Chapter | Narration |
|---|---|---|---|
| 0 | 0:00.0 | Title and problem | When a sensor, motor or process fails, a robot must react in a bounded, explainable way. AION, a developer tool for QNX 8.0, turns that logic into compiled, tested, replayable code. |
| 1 | 0:13.7 | Overview | This is AION Studio, live on a QNX 8.0 target. The overview shows capabilities, fault-detection delay, the controlled stop, and ticks replayed on QNX. |
| 2 | 0:26.4 | Machine Builder | You describe the machine once, as a knowledge graph: components, the resources they provide, and the capabilities they enable, all typed by our ontology. Each node shows its rule, interfaces, ontology class and live health. The same graph is one YAML file, the single source of truth. |
| 3 | 0:46.9 | Compiler | The MORPHEUS compiler validates that graph and generates C++: the safety policy, the command law, reply checks and unit tests, all stamped with a hash of the specification. |
| 4 | 1:01.5 | On the QNX target | We build it with q++ for QNX 8.0. Each machine gets its own supervisor and bridge, and the generated tests pass on QNX. |
| 5 | 1:11.5 | Digital Twin, live | Now a live run. The physics runs on the host, but every twenty-millisecond decision is made on QNX, over native message passing. The LiDAR goes stale, and five ticks later QNX revokes navigation and stops the robot. When fresh data returns, it drives on. |
| 6 | 1:34.6 | Four machines | The same toolchain drives very different hardware. A six-axis arm stops when joint three fails. A field rover stops when its motor-controller link drops. And a quadcopter holds position when GPS is lost. Each machine has its own knowledge graph, its own compiled policy, and its own supervisor on the same QNX target. |
| 7 | 2:01.8 | Time Debugger | Every run can be debugged after the fact, tick by tick. The causal chain links the root fault to the stop. CHRONOS explains the loss through the ontology, finds the minimal repair, and forks the run on QNX to show what an earlier fix would have changed. |
| 8 | 2:27.5 | Experiment Lab | In the Experiment Lab, faults come in families drawn from the ontology. This one stalls the QNX supervisor itself: every message send hits its twenty-millisecond timeout, and the command fails safe to zero. AION then compares the faulted run with an automatic mitigation. |
| 9 | 2:51.1 | Close | AION. Compile reality, debug time. Open source, on QNX 8.0. |

## Timing check

| # | Start | Chapter length | Words | Spoken at 150 wpm |
|---|---|---|---|---|
| 0 | 0:00.0 | 13.7 s | 31 | ~12.4 s |
| 1 | 0:13.7 | 12.7 s | 24 | ~9.6 s |
| 2 | 0:26.4 | 20.5 s | 47 | ~18.8 s |
| 3 | 0:46.9 | 14.6 s | 28 | ~11.2 s |
| 4 | 1:01.5 | 10.0 s | 23 | ~9.2 s |
| 5 | 1:11.5 | 23.1 s | 44 | ~17.6 s |
| 6 | 1:34.6 | 27.2 s | 53 | ~21.2 s |
| 7 | 2:01.8 | 25.7 s | 47 | ~18.8 s |
| 8 | 2:27.5 | 23.6 s | 43 | ~17.2 s |
| 9 | 2:51.1 | 5.1 s | 10 | ~4.0 s |

**Sync points inside chapter 5.** In the recording, the live run starts about 4.5 s into the chapter (about 1:16). The LiDAR fault begins about 4 s later (about 1:20), and the stop is visible right after it. If the voice reaches "The LiDAR goes stale" too early, add a short pause before that sentence in the clip.

If a clip comes out longer than its chapter, raise the clip's speed slightly (1.05 to 1.1) rather than cutting words.
