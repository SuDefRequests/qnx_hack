# Demo video script (target: under 3 minutes)

Record from the live setup: the QNX VM running, the four supervisor/bridge pairs started with `bash scripts/qnx_start.sh`, `npm run serve` and `npm run dev:live`. Everything shown must be a real run. Don't speed up a clip without saying so on screen.

The official rules require the video to be **under 3 minutes**, uploaded to **YouTube and set to Public**, in English, and to show the project working on the device it was built for. Judges may stop at 3:00. It must contain no third-party trademarks and no copyrighted music. Use no music, or music you hold the rights to.

**The QNX device must be on screen.** In shot 3, keep an SSH terminal to the guest in frame running `pidin -f an | grep aion` (four supervisor/bridge pairs) and `policy_tests`. Keep the `LIVE_QNX` / "QNX online" badges in frame during the Studio shots.

Aim for 2:45 to stay safely under the limit. If you run long, cut section 5 first.

| # | Time | On screen | Voice-over (short) |
|---|---|---|---|
| 1 | 0:00–0:15 | Title card, then Studio's Overview for WarehouseBot | "When a robot stops, you need to know which part failed, why that stopped it, and whether an earlier fix would have mattered. AION answers that from one source of truth." |
| 2 | 0:15–0:40 | Machine Builder: the knowledge graph; click a capability; switch to Definition and show the YAML | "You describe the machine as a knowledge graph in a small ontology: components, resources, capabilities, and what the control law does on loss." |
| 3 | 0:40–1:00 | Compiler: Validate & generate, generated C++. Then a terminal: `build_qnx.bat`, `qnx_start.sh`, and the `policy_tests` result on QNX | "MORPHEUS compiles it to a C++ policy that runs natively on QNX 8.0 behind message passing. The generated tests pass on the target." |
| 4 | 1:00–1:40 | Digital Twin, live on QNX: start a run and inject a LiDAR dropout; the twin turns red and the robot stops; the HUD shows QNX and the IPC latency | "Every 20 ms tick is decided on the QNX guest. Drop the LiDAR and the policy revokes navigation exactly max-age ticks later. The twin is driven by those decisions." |
| 5 | 1:40–2:05 | Switch workspace to the arm (light curtain → protective stop), the rover (MCU link loss), and the quadcopter (rotor failure → emergency land) | "Four different machines, each with its own supervisor on the same QNX guest." |
| 6 | 2:05–2:35 | Time Debugger: scrub to the fault, explain the loss, fork with an earlier repair; then Experiment Lab: compare the runs | "CHRONOS replays any run tick for tick against QNX, explains the loss back to the root fault, and forks the counterfactual." |
| 7 | 2:35–2:55 | Experiment Lab: IPC timeout (QNX), so the supervisor stops replying; show the timeouts and the recovery | "We can even stall the QNX supervisor itself: real MsgSend timeouts, a zero command, then recovery." |
| 8 | 2:55–3:00 | Closing card: repository link, "Compile reality. Debug time." | — |

Don't say or show:
- "real-time guaranteed" or "certified". The numbers come from a VM.
- Any simulated run presented as QNX. Studio labels these `SIMULATED`, so keep the label in frame.
