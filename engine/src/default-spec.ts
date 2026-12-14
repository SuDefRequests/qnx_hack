// Embedded copy of specifications/warehouse_bot.yaml (written by scripts/embed.mjs; kept identical by the spec-sync test).
export const DEFAULT_SPEC_YAML = `# Knowledge graph of one machine, written in the aion-core ontology (ontology/aion-core.yaml).
# Each entity is an instance of an ontology class; relation names are ontology properties.
schema_version: 2
ontology: aion-core@1
machine: warehouse_bot
step_ms: 20

components:
  lidar:   {class: Sensor,      max_age_ticks: 5}
  imu:     {class: Sensor,      max_age_ticks: 3}
  bumper:  {class: Sensor,      max_age_ticks: 5}
  motor:   {class: Actuator,    max_age_ticks: 5, consumes: [drive_power]}
  battery: {class: PowerSource, max_age_ticks: 10, provides: [drive_power]}
  planner: {class: Service,     max_age_ticks: 2}

resources:
  drive_power: {class: ElectricalPower}

capabilities:
  localization:
    requires_all: [lidar, imu]
  locomotion:
    requires_all: [motor]
  navigation:
    requires_all: [localization, locomotion, planner]
  collision_guard:
    requires_all: [bumper]

control:
  requires: navigation
  on_loss: zero_velocity_target
  max_speed_mm_s: 800
  ipc_timeout_ms: 20
  degraded:
    - when_lost: collision_guard
      action: speed_limit
      speed_limit_mm_s: 300
`;
