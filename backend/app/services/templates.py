"""Built-in robot starters for new workspaces.

Each template is plain Machine DSL text that goes through the same parser and
compiler as user YAML; nothing here bypasses validation. The simulated plant is
a one-dimensional progress model (distance along a path), so for an arm or a
legged robot "speed" means commanded progress rate, not joint velocity.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from ..config import ROOT_DIR

SPEC_DIR = ROOT_DIR / "compiler" / "specifications"

WAREHOUSE_AMR_V2 = """\
schema_version: 1
machine: warehouse_amr_v2
step_ms: 20

components:
  lidar:
    kind: sensor
    max_age_ticks: 5
    description: 2D safety LiDAR
  camera:
    kind: sensor
    max_age_ticks: 4
    description: Front RGB camera (redundant obstacle sensing)
  imu:
    kind: sensor
    max_age_ticks: 3
  motor:
    kind: actuator
    max_age_ticks: 5
  gripper:
    kind: actuator
    max_age_ticks: 6
    description: Tote gripper
  battery:
    kind: power
    max_age_ticks: 10
  planner:
    kind: service
    max_age_ticks: 2

capabilities:
  perception:
    any_of: [lidar, camera]
    description: Either sensor is enough to see obstacles
  localization:
    all_of: [perception, imu]
  locomotion:
    all_of: [motor, battery]
  handling:
    all_of: [gripper, battery]
  navigation:
    all_of: [localization, locomotion, planner]
  material_handling:
    all_of: [navigation, handling]

control:
  requires: material_handling
  max_speed_mm_s: 800
  fallback: zero_velocity_target
  ipc_timeout_ms: 20
"""

MANIPULATOR_ARM = """\
schema_version: 1
machine: manipulator_arm
step_ms: 20

components:
  depth_camera:
    kind: sensor
    max_age_ticks: 4
  wrist_imu:
    kind: sensor
    max_age_ticks: 3
  joint_motors:
    kind: actuator
    max_age_ticks: 3
    description: Joint drives with encoder feedback
  gripper:
    kind: actuator
    max_age_ticks: 5
  psu_24v:
    kind: power
    max_age_ticks: 10
  motion_planner:
    kind: service
    max_age_ticks: 3

capabilities:
  perception:
    all_of: [depth_camera]
  arm_state:
    all_of: [wrist_imu, joint_motors]
  actuation:
    all_of: [joint_motors, psu_24v]
  grasping:
    all_of: [gripper, psu_24v]
  manipulation:
    all_of: [perception, arm_state, actuation, grasping, motion_planner]

control:
  requires: manipulation
  max_speed_mm_s: 250
  fallback: zero_velocity_target
  ipc_timeout_ms: 10
"""

QUADRUPED_SCOUT = """\
schema_version: 1
machine: quadruped_scout
step_ms: 20

components:
  lidar:
    kind: sensor
    max_age_ticks: 5
  stereo_camera:
    kind: sensor
    max_age_ticks: 4
  imu:
    kind: sensor
    max_age_ticks: 2
    description: Body IMU; balance needs it every tick or two
  leg_actuators:
    kind: actuator
    max_age_ticks: 3
  battery:
    kind: power
    max_age_ticks: 10
  gait_planner:
    kind: service
    max_age_ticks: 2

capabilities:
  perception:
    any_of: [lidar, stereo_camera]
  balance:
    all_of: [imu, leg_actuators]
  locomotion:
    all_of: [balance, battery, gait_planner]
  autonomous_patrol:
    all_of: [perception, locomotion]

control:
  requires: autonomous_patrol
  max_speed_mm_s: 600
  fallback: zero_velocity_target
  ipc_timeout_ms: 10
"""


def _file(name: str) -> str:
    return (SPEC_DIR / name).read_text(encoding="utf-8")


# id -> (name, description, physical, loader)
_TEMPLATES: List[Dict[str, Any]] = [
    {"id": "warehouse_bot", "name": "Warehouse bot",
     "description": "LiDAR, IMU, motor, battery and planner; navigation needs all of them.",
     "yaml": lambda: _file("warehouse_bot.yaml")},
    {"id": "warehouse_amr_v2", "name": "Warehouse AMR v2",
     "description": "LiDAR or camera for perception (any_of), plus a tote gripper.",
     "yaml": lambda: WAREHOUSE_AMR_V2},
    {"id": "manipulator_arm", "name": "Manipulator arm",
     "description": "Depth camera, wrist IMU, joint motors, gripper, 24 V PSU, motion planner; requires manipulation.",
     "yaml": lambda: MANIPULATOR_ARM},
    {"id": "quadruped_scout", "name": "Quadruped scout",
     "description": "LiDAR or stereo camera, IMU, leg actuators, battery, gait planner; requires autonomous_patrol.",
     "yaml": lambda: QUADRUPED_SCOUT},
    {"id": "aion_rover", "name": "AION rover (physical)",
     "description": "The Raspberry Pi + ESP32 rover: LiDAR, encoders, motor, motor power; bindings for the real robot.",
     "yaml": lambda: _file("rover_hw.yaml")},
]


def list_templates() -> List[Dict[str, str]]:
    return [{"id": t["id"], "name": t["name"], "description": t["description"], "yaml": t["yaml"]()}
            for t in _TEMPLATES]


def template_yaml(template_id: str) -> Optional[str]:
    for t in _TEMPLATES:
        if t["id"] == template_id:
            return t["yaml"]()
    return None


def template_ids() -> List[str]:
    return [t["id"] for t in _TEMPLATES]

