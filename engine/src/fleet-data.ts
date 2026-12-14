// Embedded copies of specifications/fleet.yaml and every machine it lists (written by scripts/embed.mjs).
export const FLEET_YAML = `# The AION fleet: every machine is compiled from its knowledge graph (specifications/<id>.yaml)
# into its own policy supervisor, and every supervisor runs on the QNX target behind its own
# bridge port. Scenarios are fault schedules in ticks (the reference machine uses the
# handbook scenarios in engine/src/scenarios.ts). Mission geometry maps the plant's path coordinate (mm travelled along the
# planned path) to a pose for the digital twin; the plant goal is the path length.
schema_version: 1
machines:
  - id: warehouse_bot
    name: WarehouseBot AMR
    kind: amr
    spec: warehouse_bot.yaml
    workspace: Warehouse Alpha
    environment: warehouse
    port: 7070
    # The reference machine keeps the paths of the official experiments (E01-E09).
    generated: generated
    build: build
    target_dir: /tmp/aion
    supervisor_name: aion_supervisor
    mission:
      name: Aisle 3 transit
      max_ticks: 500
      waypoints: [[0, 0, 0], [6, 0, 0]]
  - id: arm_cell
    name: Six-axis arm cell
    kind: arm
    spec: arm_cell.yaml
    workspace: Assembly Cell 2
    environment: workcell
    port: 7071
    generated: generated/fleet/arm_cell
    build: build/fleet/arm_cell
    target_dir: /tmp/aion/fleet/arm_cell
    supervisor_name: aion_sup_arm_cell
    mission:
      name: Pick and place, three passes
      max_ticks: 600
      # Tool-centre-point path in the robot base frame (m): pick, lift, transfer, place, and back.
      waypoints:
        - [0.45, -0.30, 0.10]
        - [0.45, -0.30, 0.35]
        - [0.35, 0.00, 0.55]
        - [0.30, 0.35, 0.35]
        - [0.30, 0.35, 0.10]
        - [0.30, 0.35, 0.35]
        - [0.35, 0.00, 0.55]
        - [0.45, -0.30, 0.35]
        - [0.45, -0.30, 0.10]
        - [0.45, -0.30, 0.35]
        - [0.35, 0.00, 0.55]
        - [0.30, 0.35, 0.35]
        - [0.30, 0.35, 0.10]
    scenarios:
      - {id: nominal, label: Nominal cycle, description: "All components fresh; the arm completes three pick-and-place passes.", faults: []}
      - id: light_curtain_trip
        label: Person enters the cell
        description: "The light curtain trips at tick 150 and clears at 200: protective stop, then the cycle resumes."
        faults: [{node: light_curtain, kind: triggered, start: 150, end: 200}]
      - id: ft_sensor_dropout
        label: Force/torque sensor dropout
        description: "The F/T sensor freezes from tick 120 to 260; contact sensing is lost after 2 ticks and the TCP is capped at 150 mm/s."
        faults: [{node: ft_sensor, kind: dropout, start: 120, end: 260}]
      - id: j3_unavailable
        label: Elbow drive fault
        description: "J3 reports unavailable from tick 200 to 240: arm motion and pick-and-place are revoked and the arm stops."
        faults: [{node: j3, kind: unavailable, start: 200, end: 240}]
      - id: camera_latency
        label: Delayed camera frames
        description: "Wrist-camera frames lag 6 +- 2 ticks from tick 100 to 300; vision is lost whenever the lag exceeds 5 ticks."
        faults: [{node: wrist_camera, kind: latency, start: 100, end: 300, delay: 6, jitter: 2}]
      - id: servo_power_lost
        label: Servo bus lost
        description: "The servo drive reports unavailable from tick 180 to 220; servo_power is lost, so all joints and the gripper follow."
        faults: [{node: servo_drive, kind: unavailable, start: 180, end: 220}]
  - id: field_rover
    name: Field rover (MCU drive)
    kind: rover
    spec: field_rover.yaml
    workspace: Outdoor Test Site
    environment: terrain
    port: 7072
    generated: generated/fleet/field_rover
    build: build/fleet/field_rover
    target_dir: /tmp/aion/fleet/field_rover
    supervisor_name: aion_sup_field_rover
    mission:
      name: Survey transect
      max_ticks: 700
      waypoints: [[0, 0, 0], [2, 0.6, 0], [4, 0.2, 0], [5.5, 1.4, 0]]
    scenarios:
      - {id: nominal, label: Nominal transect, description: "All components fresh; the rover drives the survey transect.", faults: []}
      - id: mcu_link_loss
        label: MCU serial link lost
        description: "The motor-control MCU stops answering from tick 200 to 260: serial_link is lost, so both drives and the wheel encoders follow."
        faults: [{node: mcu, kind: unavailable, start: 200, end: 260}]
      - id: gnss_dropout
        label: GNSS dropout (LiDAR covers)
        description: "GNSS freezes from tick 150 to 400; localization requires any of GNSS or LiDAR, so the rover keeps driving."
        faults: [{node: gnss, kind: dropout, start: 150, end: 400}]
      - id: gnss_and_lidar
        label: GNSS and LiDAR lost
        description: "GNSS freezes from 150 to 400 and the LiDAR from 200 to 260: localization is lost and the rover stops until the LiDAR returns."
        faults: [{node: gnss, kind: dropout, start: 150, end: 400}, {node: lidar, kind: dropout, start: 200, end: 260}]
      - id: estop_pressed
        label: Emergency stop pressed
        description: "The e-stop circuit trips from tick 250 to 300: protective stop."
        faults: [{node: estop, kind: triggered, start: 250, end: 300}]
      - id: battery_depleted
        label: Battery below cutoff
        description: "The BMS cuts the traction battery at tick 300: main_power, motor_power and both drives are lost for the rest of the run."
        faults: [{node: battery, kind: depleted, start: 300, end: 700}]
  - id: quadcopter
    name: Inspection quadcopter
    kind: drone
    spec: quadcopter.yaml
    workspace: Substation Inspection
    environment: inspection
    port: 7073
    generated: generated/fleet/quadcopter
    build: build/fleet/quadcopter
    target_dir: /tmp/aion/fleet/quadcopter
    supervisor_name: aion_sup_quadcopter
    mission:
      name: Inspection orbit
      max_ticks: 900
      waypoints: [[0, 0, 0], [0, 0, 2.5], [3.5, 0, 2.5], [3.5, 2.5, 2.5], [0, 2.5, 2.5]]
    scenarios:
      - {id: nominal, label: Nominal orbit, description: "All components fresh; the quadcopter climbs and flies the inspection orbit.", faults: []}
      - id: gps_dropout
        label: GPS dropout
        description: "GPS freezes from tick 250 to 350: position hold is lost after 10 ticks and the vehicle holds position; the barometer keeps altitude estimation."
        faults: [{node: gps, kind: dropout, start: 250, end: 350}]
      - id: rotor_failure
        label: Rotor 3 failure
        description: "Rotor 3 reports unavailable from tick 400: propulsion and stable flight are lost and the emergency_land fallback takes over."
        faults: [{node: rotor_3, kind: unavailable, start: 400, end: 900}]
      - id: imu_latency
        label: Delayed IMU samples
        description: "IMU samples lag 3 +- 2 ticks from tick 200 to 300; attitude estimation is lost whenever the lag exceeds 2 ticks."
        faults: [{node: imu, kind: latency, start: 200, end: 300, delay: 3, jitter: 2}]
      - id: battery_depleted
        label: Battery below cutoff
        description: "The flight battery is cut at tick 500: esc_power and every rotor are lost, so the vehicle lands."
        faults: [{node: battery, kind: depleted, start: 500, end: 900}]
      - id: camera_invalid
        label: Camera fault
        description: "The inspection camera reports invalid from tick 300 to 340: imaging is lost and the vehicle holds position until it recovers."
        faults: [{node: camera, kind: invalid, start: 300, end: 340}]
`;

export const FLEET_SPEC_YAML: Record<string, string> = {
  "warehouse_bot.yaml": `# Knowledge graph of one machine, written in the aion-core ontology (ontology/aion-core.yaml).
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
`,
  "arm_cell.yaml": `# Knowledge graph of a six-axis pick-and-place arm cell, written in the aion-core ontology.
# The control variable is the tool-centre-point (TCP) speed along the planned path.
schema_version: 2
ontology: aion-core@1
machine: arm_cell
step_ms: 20

components:
  j1: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J1 base rotation"}
  j2: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J2 shoulder"}
  j3: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J3 elbow"}
  j4: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J4 wrist roll"}
  j5: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J5 wrist pitch"}
  j6: {class: JointMotor, max_age_ticks: 3, consumes: [servo_power], label: "J6 flange"}
  joint_encoders: {class: Encoder, max_age_ticks: 2, label: "Absolute encoders on all six joints"}
  servo_drive: {class: PowerSource, max_age_ticks: 5, provides: [servo_power], label: "Servo drive DC bus"}
  gripper: {class: Gripper, max_age_ticks: 5, consumes: [servo_power], label: "Parallel-jaw gripper"}
  ft_sensor: {class: ForceSensor, max_age_ticks: 2, label: "Six-axis force/torque sensor at the flange"}
  wrist_camera: {class: Camera, max_age_ticks: 5, label: "Wrist RGB-D camera"}
  light_curtain: {class: LightCurtain, max_age_ticks: 3, label: "Cell entry light curtain"}
  robot_controller: {class: Controller, max_age_ticks: 2, label: "Joint servo controller"}
  motion_planner: {class: Planner, max_age_ticks: 3, label: "Pick-and-place motion planner"}

resources:
  servo_power: {class: ElectricalPower}

capabilities:
  joint_feedback:
    requires_all: [joint_encoders]
  arm_motion:
    requires_all: [j1, j2, j3, j4, j5, j6, joint_feedback, robot_controller]
  grasping:
    requires_all: [gripper]
  vision:
    requires_all: [wrist_camera]
  pick_and_place:
    requires_all: [arm_motion, grasping, motion_planner, vision]
    description: "The cell can execute its pick-and-place cycle"
  contact_sensing:
    requires_all: [ft_sensor]
  safeguarding:
    requires_all: [light_curtain]

control:
  requires: pick_and_place
  on_loss: zero_velocity_target
  max_speed_mm_s: 500
  ipc_timeout_ms: 20
  degraded:
    - when_lost: safeguarding
      action: protective_stop
    - when_lost: contact_sensing
      action: speed_limit
      speed_limit_mm_s: 150
`,
  "field_rover.yaml": `# Knowledge graph of an outdoor field rover whose drive motors and wheel encoders sit behind a
# motor-control microcontroller (MCU) on a serial link, written in the aion-core ontology.
schema_version: 2
ontology: aion-core@1
machine: field_rover
step_ms: 20

components:
  mcu: {class: Controller, max_age_ticks: 3, provides: [serial_link], label: "Motor-control MCU (serial link to the drive and encoders)"}
  battery: {class: Battery, max_age_ticks: 10, provides: [main_power], label: "Traction battery"}
  contactor: {class: Contactor, max_age_ticks: 5, consumes: [main_power], provides: [motor_power], label: "Main contactor"}
  estop: {class: EmergencyStop, max_age_ticks: 3, label: "Emergency-stop circuit"}
  drive_left: {class: DriveMotor, max_age_ticks: 5, consumes: [motor_power, serial_link], label: "Left track motor"}
  drive_right: {class: DriveMotor, max_age_ticks: 5, consumes: [motor_power, serial_link], label: "Right track motor"}
  wheel_encoders: {class: Encoder, max_age_ticks: 3, consumes: [serial_link], label: "Wheel encoders (read by the MCU)"}
  imu: {class: InertialSensor, max_age_ticks: 3}
  gnss: {class: PositioningSensor, max_age_ticks: 10, label: "GNSS receiver"}
  lidar: {class: RangeSensor, max_age_ticks: 5, label: "3D LiDAR"}
  front_camera: {class: Camera, max_age_ticks: 5}
  nav_planner: {class: Planner, max_age_ticks: 2}

resources:
  main_power: {class: ElectricalPower}
  motor_power: {class: ElectricalPower}
  serial_link: {class: DataLink}

capabilities:
  odometry:
    requires_all: [imu, wheel_encoders]
  localization:
    requires_all: [odometry]
    requires_any: [gnss, lidar]
  locomotion:
    requires_all: [drive_left, drive_right]
  navigation:
    requires_all: [localization, locomotion, nav_planner]
  obstacle_detection:
    requires_any: [front_camera, lidar]
  safety_circuit:
    requires_all: [estop]

control:
  requires: navigation
  on_loss: zero_velocity_target
  max_speed_mm_s: 600
  ipc_timeout_ms: 20
  degraded:
    - when_lost: safety_circuit
      action: protective_stop
    - when_lost: obstacle_detection
      action: speed_limit
      speed_limit_mm_s: 200
`,
  "quadcopter.yaml": `# Knowledge graph of an inspection quadcopter, written in the aion-core ontology.
# The control variable is the commanded ground speed along the mission path.
schema_version: 2
ontology: aion-core@1
machine: quadcopter
step_ms: 20

components:
  rotor_1: {class: Rotor, max_age_ticks: 2, consumes: [esc_power], label: "Front-left rotor and ESC"}
  rotor_2: {class: Rotor, max_age_ticks: 2, consumes: [esc_power], label: "Front-right rotor and ESC"}
  rotor_3: {class: Rotor, max_age_ticks: 2, consumes: [esc_power], label: "Rear-right rotor and ESC"}
  rotor_4: {class: Rotor, max_age_ticks: 2, consumes: [esc_power], label: "Rear-left rotor and ESC"}
  battery: {class: Battery, max_age_ticks: 10, provides: [esc_power], label: "Flight battery"}
  imu: {class: InertialSensor, max_age_ticks: 2}
  barometer: {class: Sensor, max_age_ticks: 5}
  gps: {class: PositioningSensor, max_age_ticks: 10}
  camera: {class: Camera, max_age_ticks: 5, label: "Gimbal inspection camera"}
  flight_controller: {class: Controller, max_age_ticks: 2}
  mission_planner: {class: Planner, max_age_ticks: 3}

resources:
  esc_power: {class: ElectricalPower}

capabilities:
  attitude_estimation:
    requires_all: [flight_controller, imu]
  propulsion:
    requires_all: [rotor_1, rotor_2, rotor_3, rotor_4]
  altitude_estimation:
    requires_any: [barometer, gps]
  stable_flight:
    requires_all: [altitude_estimation, attitude_estimation, propulsion]
  position_hold:
    requires_all: [gps]
  imaging:
    requires_all: [camera]
  mission_flight:
    requires_all: [imaging, mission_planner, position_hold, stable_flight]

control:
  requires: mission_flight
  on_loss: hold_position
  max_speed_mm_s: 800
  ipc_timeout_ms: 20
  degraded:
    - when_lost: stable_flight
      action: emergency_land
`,
};
