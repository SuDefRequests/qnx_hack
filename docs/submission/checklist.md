# Submission checklist (official rules, read 2026-12-14)

**Deadline:** 15 Dec 2026, 2:00 pm ET, which is 16 Dec 2026, 00:30 IST. **Internal target:** 15 Dec 2026, 20:00 IST.

After the deadline the submission cannot be changed. A draft can be saved and edited until then.

**Submitter:** one Representative enters the submission for the team (rules §3). The team chooses who.

## Hard requirements

| # | Rule | Status |
|---|---|---|
| 1 | Project runs on or targets QNX 8.0 | Done: supervisor, bridge and policy tests run on QNX 8.0.0 x86_64 |
| 2 | One category selected | Developer Tooling & Host Tools |
| 3 | Public repo on GitHub, GitLab or Bitbucket | Done: https://github.com/knightspan/aion-qnx (the submitted repo) is public, and GitHub detects Apache-2.0. Its default branch is `feat/studio-dev`, kept identical to `main`. The mirror is SuDefRequests/qnx_hack |
| 4 | Open-source license detectable in the About section | Done: GitHub detects Apache-2.0 |
| 5 | Repo contains all source, assets and instructions to reproduce | Done, apart from the QNX SDP itself, which may not be redistributed. The README says where to get it |
| 6 | Repo shows that it genuinely builds for or runs on QNX 8.0, not just names it | Done: `runtime/*.cpp`, `scripts/build_qnx.bat` (q++), `docs/evidence/`, `benchmarks/results/` |
| 7 | Build and run instructions name the QNX version, the target (hardware or QEMU) and the toolchain | Done: README "Build and run environment" (QNX SDP 8.0 / QNX 8.0.0; x86_64 VMware image from `mkqnximage`, QEMU not tested; q++ GCC 12.2.0 `gcc_ntox86_64`) |
| 8 | Text description of features and functionality | Draft in [devpost.md](devpost.md) |
| 9 | Evidence of QNX use, with files, functions, output or video named so reviewers can verify | Done: README and [devpost.md](devpost.md), "Where QNX is used" |
| 10 | Video under 3 minutes, public on YouTube, shows the project working on the device it was built for | Recorded and narrated: 2:50, live against the QNX guest (`pidin` and `policy_tests` on screen). **Upload as Public** with [youtube.md](youtube.md) |
| 11 | No third-party trademarks or copyrighted music without permission | Use no music, or royalty-free music we have rights to. The twins are procedural; no third-party logos |
| 12 | All materials in English | Yes |
| 13 | Created during the submission period (2 Nov to 15 Dec 2026) | Yes: the first commit is 2026-12-13. Say so in the description |
| 14 | Original work; open-source dependencies used under their licenses | Yes. List the major dependencies in the description. QNX SDP is not redistributed |
| 15 | Free access for judges until judging ends (29 Jan 2027) | Keep the repo public and `main` stable. Don't force-push or delete it |
| 16 | Each team member is 18 or older and eligible | Team to confirm |

## Judging (equal weights; ties go to the first criterion)

| Criterion | What we show | Gap |
|---|---|---|
| **Technological Implementation**: well built, effective use of QNX 8.0, non-trivial, genuinely runs on QNX | Native message passing (`name_attach`, `MsgReceive`, `MsgSend`, `TimerTimeout`, `MsgError`, unblock pulses), `ClockCycles` timing, `SCHED_FIFO`; generated tests on QNX for 4 machines; E01–E09 rerun 13/13 on clean build `0cd230b53c` | Done ([fleet evidence](../evidence/2026-12-14-fleet.md)) |
| **Design**: complete, coherent product, not a proof of concept | Studio: six views, fleet switcher, 3D twins, local mode without QNX | Screenshots in the README and on Devpost; a clean video |
| **Potential Impact**: a credible, specific problem in a QNX market, and why a real-time foundation fits | Industrial robots, AMRs and drones: losing a sensor or a hung process must turn into a bounded, explainable stop | **Write this case explicitly** (devpost.md "Why QNX") |
| **Innovation & AI Creativity**: creative, non-obvious use of QNX; genuine understanding of the problem | Ontology compiled into a QNX policy; counterfactual forks replayed on QNX; IPC-stall finding about `_NTO_CHF_UNBLOCK` | Make the finding prominent in the video and the text |

## Bonus prizes (a project can win one Overall prize, one Bonus prize and Community Choice)

- **Best use of QNX-specific technologies.** Automatic for every eligible entry; no form field. Our case rests on native message passing, unblock-pulse handling, priorities, and process isolation, where killing the supervisor still yields a safe stop (E07).
- **Best Codelab / Tutorial.** Needs the URL of a tutorial written during the submission period that teaches a task on or for QNX 8.0. **Written:** [docs/codelab/unblock-pulses/](../codelab/unblock-pulses/README.md), with real QNX output. After pushing, its GitHub URL goes in the codelab field: `https://github.com/knightspan/aion-qnx/blob/main/docs/codelab/unblock-pulses/README.md`.
- **Community Choice.** Public voting from 15 to 29 Jan 2027.

## Remaining work, in order

1. ~~README: build-and-run table, "Where QNX is used", the four machines~~ (done).
2. ~~devpost.md: the impact case, built-in-period statement, dependency list~~ (done).
3. ~~Rerun the experiments on the 1.1.0 build and write the fleet evidence~~ (done: 13/13).
4. ~~Codelab~~ (done).
5. ~~Record the video~~ (done: `demo/AION-demo-with-voiceover.mp4`, 2:50, ElevenLabs narration, no music). Upload it to YouTube as **Public** using [youtube.md](youtube.md).
6. The Representative fills in the Devpost form (save a draft early to see every question) and submits before the internal target.
