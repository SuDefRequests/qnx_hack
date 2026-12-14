# YouTube upload: AION demo video

**File:** `demo/AION-demo-with-voiceover.mp4`. It runs 2:50, 1920×1200, with AI narration and no music. The rules require under 3 minutes.

## Settings

| Field | Value |
|---|---|
| Visibility | **Public**. The rules require a public YouTube video; unlisted or private do not count |
| Audience | "No, it's not made for kids" |
| Altered or synthetic content | "No". Only the narration is AI-generated, and it does not depict a real person or a realistic event. The description says so |
| Category | Science & Technology |
| Language | English (video and captions) |
| Comments | Your choice |
| License | Standard YouTube License |
| Thumbnail | A still of the cold open (red "LiDAR data stale → robot stopped" callout over the twin) or the title card |

## Title (≤ 100 characters)

```
AION: compile a robot's safety logic for QNX 8.0, then debug time (QNX Hackathon 2026)
```

## Description

```
AION is a developer tool for QNX 8.0 that turns a robot's safety logic into compiled, tested, replayable code.

Every robot needs rules for what to do when a part fails. Written by hand, those rules end up scattered through the code, drift away from their tests, and are hard to explain after an incident. With AION you describe the machine once, as a knowledge graph, and the toolchain does the rest:

1. Describe: components, resources and capabilities, typed by the aion-core ontology, in one YAML file.
2. Compile: the MORPHEUS compiler validates the graph and generates the C++ safety policy, control law and unit tests, stamped with a spec hash.
3. Run on QNX: built with q++ for QNX 8.0; one native supervisor + bridge per machine, using QNX message passing (MsgSend / MsgReceive with a 20 ms TimerTimeout).
4. Debug time: every 20 ms decision is recorded; rewind any run, follow the causal chain, and let CHRONOS fork the run on QNX with the smallest repair.
5. Prove it: inject faults from the ontology, including freezing the QNX supervisor itself, and compare against an automatic mitigation.

Everything in this video is live: Studio is connected to a QNX 8.0 x86_64 guest (VMware), the terminal commands run against it over SSH, and every robot decision shown comes from the QNX supervisor.

Chapters
0:00 A robot stops itself, decided on QNX
0:17 What AION is
0:31 Step 1: Describe the machine
0:56 Step 2: Compile to C++
1:13 Step 3: Run on QNX 8.0
1:25 Same tool, any machine: arm, rover, drone
1:52 Step 4: Debug time (CHRONOS)
2:14 Step 5: Prove it (fault injection)
2:37 Results measured on QNX

Results on the QNX 8.0 target
• 4 machines, each with its own supervisor, live on one QNX guest
• 1,221 / 1,221 generated test checks pass on QNX (122 + 431 + 360 + 308)
• 13 / 13 fault experiments pass on QNX

Source (Apache-2.0): https://github.com/knightspan/aion-qnx
Codelab, client timeouts that really time out on QNX 8.0: https://github.com/knightspan/aion-qnx/blob/main/docs/codelab/unblock-pulses/README.md

Built for the QNX Global Hackathon 2026, category Developer Tooling & Host Tools.
Environment: QNX SDP 8.0, QNX 8.0.0 x86_64 (VMware image from mkqnximage), q++ (GCC 12.2.0). The QNX SDP itself is not redistributed.
Narration: AI voice generated with ElevenLabs (elevenlabs.io). No music.
```

## Tags

```
QNX, QNX 8.0, robotics, robot safety, developer tools, digital twin, knowledge graph, ontology, C++, real-time, embedded, hackathon
```

## Before you publish

- Play it once on YouTube after upload: check the voice sync at 0:07 (LiDAR) and 1:31 (arm).
- Wait for HD processing before pasting the link into Devpost.
- YouTube builds the chapters from the timestamps in the description automatically: the first must be 0:00, and each must be at least 10 s long. All of ours are.
