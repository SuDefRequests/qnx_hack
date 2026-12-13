// Embedded copy of ontology/aion-core.yaml (kept identical by engine/test/ontology.test.ts).
export const CORE_ONTOLOGY_YAML = `# AION core ontology: the vocabulary every machine knowledge graph is written in.
#
# It defines the following:
#   - classes: typed entities with a single-inheritance hierarchy
#   - properties: relations between entities, with execution semantics
#   - attributes: typed data values
#   - failure_modes and effects: how faults appear in observations
#   - actions: fallback actions the control law may take
#   - shapes and rules: validation
#
# A machine (specifications/*.yaml) is a knowledge graph of instances of these classes.
# MORPHEUS compiles that graph, using the semantics below, into the C++ policy that runs on QNX.
# CHRONOS uses the same semantics to explain recorded runs.
#
# Every term has an IRI (namespace + name), so the ontology exports to RDF/OWL/SHACL as
# JSON-LD (ontology/aion-core.jsonld). No reasoner is needed at runtime: all inference is
# deterministic and happens at compile time.

ontology: aion-core
version: 1.0.0
namespace: "urn:aion:ontology:core:"

classes:
  Entity:
    abstract: true
    comment: Anything that has an availability state at each control tick.
  Component:
    subclass_of: Entity
    abstract: true
    monitoring: observed
    comment: A part whose health is observed through timestamped samples. It is available while its latest sample is valid and no older than max_age_ticks.
  Sensor:
    subclass_of: Component
    category: sensor
    comment: Measures the world (range, inertia, contact).
  Actuator:
    subclass_of: Component
    category: actuator
    comment: Acts on the world (drives, brakes).
  PowerSource:
    subclass_of: Component
    category: power
    comment: Supplies a resource such as electrical power.
  Service:
    subclass_of: Component
    category: service
    comment: A software function with its own deadline (planner, map server).
  Resource:
    subclass_of: Entity
    abstract: true
    monitoring: derived
    comment: A shared supply that components provide and consume. It is available while at least one provider is available.
  ElectricalPower:
    subclass_of: Resource
    comment: An electrical supply rail.
  Capability:
    subclass_of: Entity
    monitoring: derived
    comment: A function the machine can perform. It is derived from the entities it requires.

# Relations. 'dependent' says whose availability the relation constrains:
#   subject: the subject depends on the objects (a capability requires its inputs)
#   object:  the object depends on the subjects (a resource depends on its providers)
# 'combine' says how the dependencies of one kind are combined:
#   all = conjunction (every one must be available)
#   any = disjunction (redundancy: at least one must be available)
properties:
  requires_all:
    domain: Capability
    range: Entity
    dependent: subject
    combine: all
    inverse: required_by_all
    comment: Every listed entity must be available.
  requires_any:
    domain: Capability
    range: Entity
    dependent: subject
    combine: any
    inverse: required_by_any
    comment: At least one listed entity must be available (redundant inputs).
  consumes:
    domain: Component
    range: Resource
    dependent: subject
    combine: all
    inverse: consumed_by
    comment: The component can only operate while every resource it consumes is available.
  provides:
    domain: Component
    range: Resource
    dependent: object
    combine: any
    inverse: provided_by
    comment: The resource is available while at least one of its providers is available.

attributes:
  max_age_ticks:
    domain: Component
    datatype: integer
    min: 0
    max: 1000
    comment: The oldest sample, in control ticks, that still counts as fresh.

# How each failure mode appears in observations.
#   freeze_sample:     no new samples arrive; the last one ages, and the component is
#                      lost once its age exceeds max_age_ticks.
#   invalidate_sample: the component reports itself invalid, and is lost on that tick.
effects:
  freeze_sample:
    sample: frozen
    detection: after_max_age
  invalidate_sample:
    sample: invalid
    detection: immediate

failure_modes:
  dropout:
    applies_to: [Component]
    effect: freeze_sample
    comment: The component stops delivering samples.
  stale:
    applies_to: [Component]
    effect: freeze_sample
    comment: Samples keep a timestamp that no longer advances.
  delay:
    applies_to: [Service]
    effect: freeze_sample
    comment: A service misses its deadline and its last answer ages.
  invalid:
    applies_to: [Component]
    effect: invalidate_sample
    comment: The component flags its own output as invalid.
  unavailable:
    applies_to: [Component]
    effect: invalidate_sample
    comment: The component reports that it is not operating.

# Fallback actions of the control law. 'reason' is the code returned on the wire.
actions:
  nominal:
    reason: 0
    command: pass
    comment: The proposed speed, clamped to the machine's maximum.
  zero_velocity_target:
    reason: 1
    command: zero
    comment: Command zero speed; the plant brakes to a stop.
  speed_limit:
    reason: 2
    command: cap
    parameter: speed_limit_mm_s
    comment: Cap the commanded speed while a capability is lost (protective slow-down).

# Validation shapes (SHACL-like). 'path' is a property or attribute, a list of
# them (the counts add up), or {inverse: property}.
shapes:
  component_has_freshness_limit:
    target: Component
    path: max_age_ticks
    min_count: 1
    severity: error
    message: every component needs max_age_ticks, the freshness limit its samples are judged by
  capability_has_requirement:
    target: Capability
    path: [requires_all, requires_any]
    min_count: 1
    severity: error
    message: a capability must require at least one entity
  resource_has_provider:
    target: Resource
    path: {inverse: provides}
    min_count: 1
    severity: error
    message: a resource that nothing provides can never be available
  power_source_provides:
    target: PowerSource
    path: provides
    min_count: 1
    severity: warning
    message: a power source that provides no resource affects nothing

# Structural rules, checked by the validator.
rules:
  acyclic_dependencies:
    severity: error
    message: dependencies must not form a cycle
  control_gates_are_capabilities:
    severity: error
    message: control.requires and every control.degraded[].when_lost must name a capability
  influences_control:
    severity: warning
    message: this entity has no effect on any control decision
`;
