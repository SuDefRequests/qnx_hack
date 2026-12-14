// Embedded copy of ontology/aion-core.yaml (written by scripts/embed.mjs; kept identical by engine/test/ontology.test.ts).
export const CORE_ONTOLOGY_YAML = `# AION core ontology: the vocabulary every machine knowledge graph is written in.
#
# It defines the following:
#   - classes: typed entities with a single-inheritance hierarchy
#   - properties: relations between entities, with execution semantics
#   - attributes: typed data values
#   - failure_modes and effects: how faults appear in observations
#   - actions: fallback actions the control law may take
#   - shapes and rules: validation
#   - annotations: human-readable labels and descriptions (rdfs:label, rdfs:comment)
#
# A machine (specifications/*.yaml) is a knowledge graph of instances of these classes.
# MORPHEUS compiles that graph, using the semantics below, into the C++ policy that runs on QNX.
# CHRONOS uses the same semantics to explain recorded runs.
#
# Every term has an IRI (namespace + name), so the ontology exports to RDF/OWL/SHACL as
# JSON-LD (ontology/aion-core.jsonld). No reasoner is needed at runtime: all inference is
# deterministic and happens at compile time.

ontology: aion-core
version: 1.1.0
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
  SafetyDevice:
    subclass_of: Component
    category: safety
    comment: A device whose only job is to make motion safe (bumper, e-stop, light curtain). It reports invalid while its safety function is triggered.

  # Concrete device classes. They inherit monitoring and category from their parent class.
  RangeSensor:
    subclass_of: Sensor
    comment: Measures distance to the surroundings (2D/3D LiDAR, sonar, radar).
  InertialSensor:
    subclass_of: Sensor
    comment: Measures acceleration and angular rate (IMU).
  Camera:
    subclass_of: Sensor
    comment: Produces images (RGB, depth, stereo).
  PositioningSensor:
    subclass_of: Sensor
    comment: Measures absolute position (GNSS, UWB, motion capture).
  Encoder:
    subclass_of: Sensor
    comment: Measures the angle or travel of a joint or wheel.
  ForceSensor:
    subclass_of: Sensor
    comment: Measures force and torque at a joint or tool flange.
  DriveMotor:
    subclass_of: Actuator
    comment: Propels a vehicle (wheel or track motors and their driver).
  JointMotor:
    subclass_of: Actuator
    comment: Moves one joint of a manipulator (servo, harmonic drive).
  Gripper:
    subclass_of: Actuator
    comment: Grasps and releases objects (fingers, vacuum).
  Rotor:
    subclass_of: Actuator
    comment: Produces thrust (propeller with its ESC and motor).
  Battery:
    subclass_of: PowerSource
    comment: A rechargeable energy store with a battery management system.
  Contactor:
    subclass_of: PowerSource
    comment: Switches a supply on or off (e-stop or safety contactor); it passes on a supply it consumes.
  Planner:
    subclass_of: Service
    comment: Computes the motion the machine should follow (path, trajectory, mission).
  Controller:
    subclass_of: Service
    comment: A real-time controller or MCU that closes low-level loops and bridges I/O.
  Bumper:
    subclass_of: SafetyDevice
    comment: A contact or proximity edge that trips on collision.
  EmergencyStop:
    subclass_of: SafetyDevice
    comment: A latched emergency stop button or its safety relay.
  LightCurtain:
    subclass_of: SafetyDevice
    comment: An optical safety field that trips when a person enters a guarded zone.
  Resource:
    subclass_of: Entity
    abstract: true
    monitoring: derived
    comment: A shared supply that components provide and consume. It is available while at least one provider is available.
  ElectricalPower:
    subclass_of: Resource
    comment: An electrical supply rail.
  DataLink:
    subclass_of: Resource
    comment: A communication channel (serial link, fieldbus) that components need to exchange data.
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

# Annotations: free text for people, never used by the compiler (rdfs:label / rdfs:comment).
annotations:
  label:
    iri: "http://www.w3.org/2000/01/rdf-schema#label"
  description:
    iri: "http://www.w3.org/2000/01/rdf-schema#comment"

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
#   lag_sample:        samples keep arriving but late (delay +- jitter); the component is
#                      lost on every tick where the lag exceeds max_age_ticks.
effects:
  freeze_sample:
    sample: frozen
    detection: after_max_age
  invalidate_sample:
    sample: invalid
    detection: immediate
  lag_sample:
    sample: lagged
    detection: when_lag_exceeds_max_age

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
  latency:
    applies_to: [Component]
    effect: lag_sample
    comment: Messages from the component are delayed (network or bus congestion) by delay_ms +- jitter_ms.
  depleted:
    applies_to: [PowerSource]
    effect: invalidate_sample
    comment: The battery management system cuts the supply because the charge is below its cutoff.
  triggered:
    applies_to: [SafetyDevice]
    effect: invalidate_sample
    comment: The safety function trips (bumper hit, e-stop pressed, person inside the light curtain).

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
  hold_position:
    reason: 3
    command: zero
    comment: Stop and hold the current position (an aerial vehicle hovers in place).
  emergency_land:
    reason: 4
    command: zero
    comment: Stop forward motion and descend to land (an aerial vehicle that lost propulsion margin).
  protective_stop:
    reason: 5
    command: zero
    comment: Category 1 protective stop requested by a safety device; motion resumes only when it clears.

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
