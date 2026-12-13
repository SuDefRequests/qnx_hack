# Ontology-first architecture

In AION, a machine is not a dependency diagram that sits next to the code. It is a knowledge graph, written in a small executable ontology, and that graph is what runs on QNX. This document describes the five layers, how each one uses the ontology, and where each one lives in the repository.

```
 ontology/aion-core.yaml           vocabulary + relation semantics           (1) Ontology
            │
 specifications/warehouse_bot.yaml one machine, as instances and relations   (2) Knowledge graph
            │  validate (classes, domains, shapes, rules) + infer
            ▼
 engine/src/compile.ts  MORPHEUS   plan + command law → C++                  (3) Compiler
            │  generated/capabilities.hpp, generated_tests.cpp, inference.json, *.jsonld
            ▼
 runtime/ on QNX 8.0               aion_supervisor runs command(),           (4) Runtime
                                   aion_bridge checks reply_consistent()
            │  recorded ticks (inputs, masks, commands, events)
            ▼
 engine/src/chronos.ts  CHRONOS    temporal knowledge graph of a run:        (5) Temporal KG
                                   explain, minimal repairs, counterfactuals
```

## 1. Ontology: `ontology/aion-core.yaml` (aion-core@1)

The ontology is the vocabulary. It contains no particular machine. It defines the following.

- **Classes.** These form a single-inheritance hierarchy:
  - `Entity`
    - `Component` (observed)
      - `Sensor`, `Actuator`, `PowerSource`, `Service`
    - `Resource` (derived)
      - `ElectricalPower`
    - `Capability` (derived)

  The abstract classes (`Entity`, `Component`, `Resource`) cannot be instantiated. A class's `monitoring` decides how its instances get their state:
  - *observed*: from timestamped samples;
  - *derived*: from relations.
- **Properties with execution semantics.** Each relation states which side depends on the other (`dependent: subject|object`) and how several dependencies of one kind are combined (`combine: all|any`).

  | Property | Domain → range | Meaning when compiled |
  |---|---|---|
  | `requires_all` | Capability → Entity | The capability needs every listed entity (AND). |
  | `requires_any` | Capability → Entity | The capability needs at least one listed entity (OR, redundancy). |
  | `consumes` | Component → Resource | The component can operate only while every resource it consumes is available. |
  | `provides` | Component → Resource | The resource is available while at least one provider is (the *object* depends on the subject). |

  Every property has an inverse (`required_by_all`, `consumed_by`, `provided_by`, …). Inference derives the inverse triples.
- **Attributes.** `max_age_ticks` is an integer from 0 to 1000 on `Component`.
- **Failure modes and effects.** These describe how a fault appears in observations, and so when it can be detected.

  | Failure mode | Applies to | Effect | Detected |
  |---|---|---|---|
  | `dropout`, `stale` | Component | `freeze_sample` | once the sample age exceeds `max_age_ticks` |
  | `delay` | Service | `freeze_sample` | once the sample age exceeds `max_age_ticks` |
  | `invalid`, `unavailable` | Component | `invalidate_sample` | on the first faulted tick |

  The host refuses a fault the ontology does not admit (for example `delay` on a sensor) with HTTP 422.
- **Actions.** These are the fallbacks the control law can take. Each has the reason code sent on the wire:
  - `nominal` (0, pass);
  - `zero_velocity_target` (1, zero);
  - `speed_limit` (2, cap at `speed_limit_mm_s`).
- **Shapes (SHACL-style) and rules.** These are the validation constraints:
  - `component_has_freshness_limit`
  - `capability_has_requirement`
  - `resource_has_provider` (checked through the inverse of `provides`)
  - `power_source_provides` (warning)
  - `acyclic_dependencies`
  - `control_gates_are_capabilities`
  - `influences_control` (warning)

`engine/src/ontology.ts` parses and meta-validates the ontology. Undefined superclasses, ranges or effects are errors.

`aionc ontology` exports the ontology as OWL classes and properties plus SHACL `NodeShape`s in JSON-LD (`ontology/aion-core.jsonld`), so RDF/OWL/SHACL tools can read it. No reasoner is used at runtime; every inference is deterministic and happens at compile time.

## 2. Knowledge graph: `specifications/warehouse_bot.yaml` (schema 2)

A machine is a set of instances of ontology classes, connected by ontology properties:

```yaml
components:
  motor:   {class: Actuator,    max_age_ticks: 5, consumes: [drive_power]}
  battery: {class: PowerSource, max_age_ticks: 10, provides: [drive_power]}
resources:
  drive_power: {class: ElectricalPower}
capabilities:
  navigation:
    requires_all: [localization, locomotion, planner]
control:
  requires: navigation           # the gate: lost -> on_loss action
  on_loss: zero_velocity_target
  degraded:
    - when_lost: collision_guard # lost -> cap the speed instead of stopping
      action: speed_limit
      speed_limit_mm_s: 300
```

`engine/src/knowledge.ts` validates the graph against the ontology. It checks:

- known, concrete classes;
- relation domains and ranges;
- attribute types and ranges;
- duplicates and self-references;
- every shape and rule;
- that the control law refers to capabilities and ontology actions.

It then runs deterministic inference, which `aionc compile` writes to `generated/inference.json`:

- **Types.** The class closure of every entity (for example `lidar` is a `Sensor`, a `Component` and an `Entity`).
- **Triples.** Asserted and inferred inverse triples (`drive_power provided_by battery`).
- **Upstream and downstream closures.** What each entity depends on, and what its loss can affect.
- **Single-failure impact.** For each component, the nodes lost when it alone fails, and the command the law then gives. For example:
  - `battery` → battery, motor, drive_power, locomotion, navigation; `zero_velocity_target`.
  - `bumper` → bumper, collision_guard; `speed_limit` at 300 mm/s.
- **Detection predictions.** For every (component, admissible failure mode), the ticks from fault start to detection. This is `max_age_ticks` for `freeze_sample` and 0 for `invalidate_sample`.

The experiment harness takes its pass criteria from these predictions (section 6). The graph itself is exported as JSON-LD in `generated/knowledge_graph.jsonld`.

The spec hash covers both the graph and the ontology: `sha256(canonical JSON of {ontology: {ref, version, hash}, spec})`. A change to either produces a different hash, and the QNX bridge refuses a host with a different hash.

## 3. MORPHEUS compiler: `engine/src/compile.ts`

MORPHEUS turns the validated graph into an evaluation plan and a command law, then emits them as C++17 for `q++`.

- **Evaluation plan.** One rule per node in topological order. Each rule's inputs are grouped by property and combined with that property's `all`/`any`. Observed nodes also need a fresh sample. Each generated line names the ontology relation it came from:
  ```cpp
  ok[DRIVE_POWER] = ok[BATTERY];                     // provides (any): battery
  ok[MOTOR]       = fresh[MOTOR] && ok[DRIVE_POWER]; // observed: fresh sample; consumes (all): drive_power
  ```
- **Command law.** `command(ok, proposed)` works as follows:
  1. It returns zero with reason 1 when the gate is lost.
  2. Otherwise it clamps the proposed speed to `max_speed_mm_s` and applies every active degraded cap; the lowest cap names the reason.

  `enum Reason` and `REASON_MAX` come from the ontology actions.
- **Reply checks.**
  - `mask_consistent(mask)`: every derived bit equals its rule, and an observed bit is set only if its relations hold.
  - `reply_consistent(mask, proposed, target, reason)`: the mask is consistent, and `(target, reason)` equals `command()` on that mask.
- **Generated tests (`policy_tests`, 122 cases for `warehouse_bot`).** These cover:
  - masks: nominal, plus 5 variants per component;
  - commands: every single failure at 800 and 200 mm/s;
  - consistency: every bit flipped in every failure state.

  They run on QNX.

The host-side model (`engine/src/evaluate.ts`) executes the same plan and law. The host uses it as a shadow check on every guest reply and for replay.

## 4. Runtime on QNX 8.0: `runtime/`

- `aion_supervisor` (`name_attach` / `MsgReceive`) checks freshness, runs the generated plan, and calls the generated `command()`. It reports `ClockCycles` evaluation time.
- `aion_bridge` (TCP ↔ `MsgSend` under a 20 ms `TimerTimeout`) passes on a reply only if its id and tick match and `reply_consistent()` accepts it. Otherwise it answers `ERR 5`, and the command is zero.
- The host (`engine/src/policy.ts` `checkReply`) validates the reply again:
  - An unknown reason or an inconsistent mask makes the reply `MALFORMED`.
  - A target above what the law allows for the reply's own mask is zeroed and counted as a policy violation.

Protocol version 2 is specified in [contracts/wire.md](../contracts/wire.md).

## 5. CHRONOS temporal knowledge graph: `engine/src/chronos.ts`

CHRONOS rebuilds a recorded run as a temporal knowledge graph. The graph holds:

- availability intervals per node;
- fault intervals, each with its ontology effect;
- command intervals, each with its ontology action;
- causal links ("X lost at t because Y lost since t′, via relation R").

It answers four kinds of question:

- **`explainLoss(node, tick)`.** Why a node is unavailable: the propagation path back to the root faults, each step naming its relation. For example, navigation `requires_all` localization `requires_all` lidar, and the root is `lidar dropout 200–300 · freeze_sample`.
- **`rootFaults`, `affectedByFault`.** Which faults explain a loss, and everything a given fault took down.
- **`minimalRepairs(node, tick)`.** The smallest sets of active faults whose removal alone would keep the node available. These are found by re-evaluating the compiled plan on counterfactual samples. With LiDAR and planner both faulted, navigation needs both repaired (`requires_all`); localization needs only the LiDAR.
- **`planCounterfactual`.** "Remove this fault", "repair it at tick t" or "inject this fault" becomes a fork request: the latest recorded checkpoint and the changed fault schedule. The host executes it like any fork, with every step decided by the QNX guest. `compareRuns` then reports the divergence tick, the ticks the gate was lost, and the distance travelled.

The host API serves CHRONOS at `GET /runs/:id/chronos?node=&tick=[&format=jsonld]`. Studio's Time Debugger has a CHRONOS panel that explains the loss at the playhead, lists minimal repairs, and runs counterfactual forks.

## 6. How the ontology drives execution, and the evidence

| Ontology element | What it changes at run time | Checked by |
|---|---|---|
| `consumes` / `provides` | battery loss removes drive_power, then motor, then locomotion, then navigation, on the same tick | `engine/test/ontology.test.ts`; E09-battery on QNX |
| `requires_all` / `requires_any` | generated `&&` / `\|\|` in `capabilities.hpp` | generated tests on QNX; `runtime.test.ts` |
| failure-mode effects | when a fault is detected (`freeze_sample` vs `invalidate_sample`) | E02/E03 pass criteria come from the inference |
| actions + `control.degraded` | bumper loss caps speed at 300 mm/s (reason 2) instead of stopping | E09-bumper on QNX |
| shapes and rules | an invalid machine does not compile | `ontology.test.ts` |
| failure-mode `applies_to` | the host API refuses faults the class does not admit | `host/test/server.test.ts` |

Studio reads the ontology in several places:

- Machine Builder has an Ontology tab showing each node's class chain, asserted and inferred relations, closures, single-failure impact and detection latencies.
- Digital Twin and Experiment Lab offer only the failure modes a component's class admits.
- The capability graph labels every relation other than `requires_all`.

## Design limits

- The ontology language is deliberately small. It has single inheritance, four relation kinds, one attribute, and shapes with a `min_count` constraint. It is designed to map to OWL/SHACL, not to implement them.
- Inference is closed-world and done at compile time. Nothing is inferred on the target.
- Resources are binary (available or not). Quantities such as battery charge, and rates, are not modelled.
