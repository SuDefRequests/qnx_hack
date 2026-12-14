/**
 * Procedural robot models. Every coloured status comes from the policy mask at the shown
 * tick (`ok`: node id -> available); motion comes from the recorded plant state.
 */
import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import type { Group } from "three";
import { ARM, type ArmJoints } from "./geometry";

import { statusColor, TWIN_COLORS, type Status } from "./palette";

export { TWIN_COLORS, statusColor, type Status } from "./palette";

interface PartProps {
  ok: Record<string, boolean>;
  status: Status;
}

/** Base colour, or the danger colour when the named node is unavailable at this tick. */
function partColor(ok: Record<string, boolean>, id: string | undefined, base: string): string {
  return id && ok[id] === false ? TWIN_COLORS.bad : base;
}


/* ============================== AMR ============================== */

export function AmrModel({ ok, status, speed }: PartProps & { speed: number }) {
  const wheels = useRef<Group>(null);
  useFrame((_, dt) => {
    if (!wheels.current) return;
    for (const w of wheels.current.children) w.rotation.z -= (speed / 1000 / 0.09) * dt;
  });
  const led = statusColor(status);
  return (
    <group>
      {/* chassis */}
      <RoundedBox args={[0.92, 0.26, 0.62]} radius={0.05} smoothness={3} position={[0, 0.2, 0]} castShadow receiveShadow>
        <meshStandardMaterial color={TWIN_COLORS.shell} roughness={0.45} metalness={0.1} />
      </RoundedBox>
      <mesh position={[0, 0.075, 0]} castShadow>
        <boxGeometry args={[0.86, 0.06, 0.56]} />
        <meshStandardMaterial color={TWIN_COLORS.shellDark} roughness={0.7} />
      </mesh>
      {/* lift deck */}
      <mesh position={[-0.05, 0.345, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.7, 0.03, 0.54]} />
        <meshStandardMaterial color="#c9ced9" roughness={0.6} metalness={0.3} />
      </mesh>
      {/* status light strip */}
      <mesh position={[0, 0.23, 0.312]}>
        <boxGeometry args={[0.8, 0.025, 0.004]} />
        <meshStandardMaterial color={led} emissive={led} emissiveIntensity={0.9} />
      </mesh>
      <mesh position={[0, 0.23, -0.312]}>
        <boxGeometry args={[0.8, 0.025, 0.004]} />
        <meshStandardMaterial color={led} emissive={led} emissiveIntensity={0.9} />
      </mesh>
      {/* bumper */}
      <mesh position={[0.475, 0.12, 0]} castShadow>
        <boxGeometry args={[0.04, 0.08, 0.6]} />
        <meshStandardMaterial color={partColor(ok, "bumper", "#30384a")} roughness={0.8} />
      </mesh>
      {/* LiDAR */}
      <group position={[0.33, 0.39, 0]}>
        <mesh castShadow>
          <cylinderGeometry args={[0.055, 0.06, 0.05, 32]} />
          <meshStandardMaterial color={TWIN_COLORS.shellDark} roughness={0.5} />
        </mesh>
        <mesh position={[0, 0.04, 0]}>
          <cylinderGeometry args={[0.05, 0.05, 0.035, 32]} />
          <meshStandardMaterial color={partColor(ok, "lidar", "#3c4a66")} emissive={partColor(ok, "lidar", "#1b2742")} emissiveIntensity={0.4} metalness={0.6} roughness={0.2} />
        </mesh>
      </group>
      {/* IMU / compute box */}
      <mesh position={[-0.3, 0.37, 0.18]}>
        <boxGeometry args={[0.1, 0.03, 0.08]} />
        <meshStandardMaterial color={partColor(ok, "imu", "#59627a")} />
      </mesh>
      {/* battery door */}
      <mesh position={[-0.2, 0.2, 0.313]}>
        <boxGeometry args={[0.24, 0.12, 0.004]} />
        <meshStandardMaterial color={partColor(ok, "battery", "#cfd4de")} />
      </mesh>
      {/* wheels */}
      <group ref={wheels}>
        {[
          [0.3, 0.29],
          [-0.3, 0.29],
          [0.3, -0.29],
          [-0.3, -0.29],
        ].map(([x, z], i) => (
          <mesh key={i} position={[x, 0.09, z]} rotation={[Math.PI / 2, 0, 0]} castShadow>
            <cylinderGeometry args={[0.09, 0.09, 0.06, 24]} />
            <meshStandardMaterial color={partColor(ok, "motor", TWIN_COLORS.rubber)} roughness={0.9} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/* ============================== Arm ============================== */

export function ArmModel({ ok, status, getJoints, carrying }: PartProps & { getJoints: () => ArmJoints; carrying: boolean }) {
  const yaw = useRef<Group>(null);
  const shoulder = useRef<Group>(null);
  const elbow = useRef<Group>(null);
  const wrist = useRef<Group>(null);
  useFrame(() => {
    const j = getJoints();
    if (yaw.current) yaw.current.rotation.y = j.q1;
    if (shoulder.current) shoulder.current.rotation.z = j.shoulder;
    if (elbow.current) elbow.current.rotation.z = -j.elbow;
    if (wrist.current) wrist.current.rotation.z = j.wrist;
  });
  const joints = getJoints();
  const link = (id: string) => partColor(ok, id, "#f1f3f7");
  const joint = (id: string) => partColor(ok, id, "#3a4560");
  const gripperClosed = carrying;
  return (
    <group>
      {/* pedestal */}
      <mesh position={[0, 0.05, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.13, 0.16, 0.1, 40]} />
        <meshStandardMaterial color={TWIN_COLORS.shellDark} roughness={0.6} />
      </mesh>
      <mesh position={[0, 0.101, 0]}>
        <torusGeometry args={[0.135, 0.008, 8, 48]} />
        <meshStandardMaterial color={statusColor(status)} emissive={statusColor(status)} emissiveIntensity={0.8} />
      </mesh>
      {/* J1 base yaw */}
      <group ref={yaw} rotation={[0, joints.q1, 0]}>
        <mesh position={[0, 0.17, 0]} castShadow>
          <cylinderGeometry args={[0.1, 0.11, 0.14, 40]} />
          <meshStandardMaterial color={link("j1")} roughness={0.35} metalness={0.1} />
        </mesh>
        {/* J2 shoulder */}
        <group ref={shoulder} position={[0, ARM.shoulderHeight, 0]} rotation={[0, 0, joints.shoulder]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
            <cylinderGeometry args={[0.075, 0.075, 0.17, 32]} />
            <meshStandardMaterial color={joint("j2")} roughness={0.4} metalness={0.3} />
          </mesh>
          <RoundedBox args={[ARM.upper, 0.1, 0.1]} radius={0.035} position={[ARM.upper / 2, 0, 0]} castShadow>
            <meshStandardMaterial color={link("j2")} roughness={0.35} />
          </RoundedBox>
          {/* J3 elbow */}
          <group ref={elbow} position={[ARM.upper, 0, 0]} rotation={[0, 0, -joints.elbow]}>
            <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
              <cylinderGeometry args={[0.062, 0.062, 0.14, 32]} />
              <meshStandardMaterial color={joint("j3")} roughness={0.4} metalness={0.3} />
            </mesh>
            <RoundedBox args={[ARM.fore, 0.08, 0.08]} radius={0.03} position={[ARM.fore / 2, 0, 0]} castShadow>
              <meshStandardMaterial color={link("j3")} roughness={0.35} />
            </RoundedBox>
            {/* J4 wrist roll ring */}
            <mesh position={[ARM.fore * 0.78, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.046, 0.046, 0.03, 28]} />
              <meshStandardMaterial color={joint("j4")} metalness={0.3} roughness={0.4} />
            </mesh>
            {/* J5 wrist pitch */}
            <group ref={wrist} position={[ARM.fore, 0, 0]} rotation={[0, 0, joints.wrist]}>
              <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
                <cylinderGeometry args={[0.045, 0.045, 0.1, 28]} />
                <meshStandardMaterial color={joint("j5")} roughness={0.4} metalness={0.3} />
              </mesh>
              {/* J6 flange, F/T sensor, camera, gripper (tool axis = +x) */}
              <mesh position={[0.045, 0, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
                <cylinderGeometry args={[0.036, 0.036, 0.03, 28]} />
                <meshStandardMaterial color={joint("j6")} metalness={0.4} roughness={0.35} />
              </mesh>
              <mesh position={[0.072, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.034, 0.034, 0.024, 28]} />
                <meshStandardMaterial color={partColor(ok, "ft_sensor", "#8d96a8")} metalness={0.6} roughness={0.25} />
              </mesh>
              <mesh position={[0.07, 0.05, 0]}>
                <boxGeometry args={[0.03, 0.035, 0.06]} />
                <meshStandardMaterial color={partColor(ok, "wrist_camera", "#1f2532")} roughness={0.3} />
              </mesh>
              <mesh position={[0.1, 0, 0]}>
                <boxGeometry args={[0.03, 0.05, 0.09]} />
                <meshStandardMaterial color={partColor(ok, "gripper", "#4a556e")} roughness={0.5} />
              </mesh>
              {[-1, 1].map((side) => (
                <mesh key={side} position={[0.14, 0, side * (gripperClosed ? 0.024 : 0.038)]}>
                  <boxGeometry args={[0.055, 0.03, 0.012]} />
                  <meshStandardMaterial color={partColor(ok, "gripper", "#2c3445")} roughness={0.5} />
                </mesh>
              ))}
              {carrying && (
                <mesh position={[ARM.tool - 0.005, 0, 0]} castShadow>
                  <boxGeometry args={[0.04, 0.045, 0.04]} />
                  <meshStandardMaterial color="#d08a2e" roughness={0.7} />
                </mesh>
              )}
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

/* ============================== Rover ============================== */

export function RoverModel({ ok, status, speed }: PartProps & { speed: number }) {
  const wheels = useRef<Group>(null);
  useFrame((_, dt) => {
    if (!wheels.current) return;
    for (const w of wheels.current.children) w.rotation.y += (speed / 1000 / 0.12) * dt;
  });
  const led = statusColor(status);
  return (
    <group>
      <RoundedBox args={[0.82, 0.2, 0.5]} radius={0.04} position={[0, 0.27, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#d7cfbf" roughness={0.7} />
      </RoundedBox>
      <mesh position={[0, 0.39, 0]} castShadow>
        <boxGeometry args={[0.6, 0.05, 0.42]} />
        <meshStandardMaterial color={partColor(ok, "battery", "#5d6472")} roughness={0.6} />
      </mesh>
      {/* MCU enclosure */}
      <mesh position={[-0.25, 0.44, -0.12]} castShadow>
        <boxGeometry args={[0.14, 0.06, 0.12]} />
        <meshStandardMaterial color={partColor(ok, "mcu", "#2e6b52")} roughness={0.5} />
      </mesh>
      {/* contactor */}
      <mesh position={[-0.25, 0.44, 0.1]}>
        <boxGeometry args={[0.08, 0.05, 0.08]} />
        <meshStandardMaterial color={partColor(ok, "contactor", "#6b7385")} />
      </mesh>
      {/* e-stop */}
      <mesh position={[-0.36, 0.45, 0.2]}>
        <cylinderGeometry args={[0.03, 0.03, 0.03, 20]} />
        <meshStandardMaterial color={partColor(ok, "estop", "#d33a2c")} emissive={ok.estop === false ? "#ff4030" : "#000"} emissiveIntensity={0.6} />
      </mesh>
      {/* mast: GNSS + LiDAR + camera */}
      <mesh position={[0.18, 0.55, 0]} castShadow>
        <cylinderGeometry args={[0.018, 0.018, 0.26, 12]} />
        <meshStandardMaterial color={TWIN_COLORS.metal} metalness={0.6} roughness={0.3} />
      </mesh>
      <mesh position={[0.18, 0.7, 0]} castShadow>
        <cylinderGeometry args={[0.06, 0.06, 0.02, 24]} />
        <meshStandardMaterial color={partColor(ok, "gnss", "#f2f2f2")} />
      </mesh>
      <mesh position={[0.3, 0.45, 0]} castShadow>
        <cylinderGeometry args={[0.05, 0.05, 0.07, 24]} />
        <meshStandardMaterial color={partColor(ok, "lidar", "#28324a")} metalness={0.5} roughness={0.25} />
      </mesh>
      <mesh position={[0.42, 0.33, 0]}>
        <boxGeometry args={[0.03, 0.05, 0.1]} />
        <meshStandardMaterial color={partColor(ok, "front_camera", "#1b202b")} roughness={0.25} />
      </mesh>
      {/* IMU */}
      <mesh position={[0, 0.425, 0.13]}>
        <boxGeometry args={[0.06, 0.02, 0.05]} />
        <meshStandardMaterial color={partColor(ok, "imu", "#59627a")} />
      </mesh>
      {/* status light */}
      <mesh position={[-0.412, 0.3, 0]}>
        <boxGeometry args={[0.004, 0.04, 0.3]} />
        <meshStandardMaterial color={led} emissive={led} emissiveIntensity={0.9} />
      </mesh>
      {/* six wheels on two sides; colour follows each side's drive */}
      <group ref={wheels}>
        {[-0.28, 0, 0.28].flatMap((x) =>
          [0.31, -0.31].map((z) => (
            <mesh key={`${x}${z}`} position={[x, 0.12, z]} rotation={[Math.PI / 2, 0, 0]} castShadow>
              <cylinderGeometry args={[0.12, 0.12, 0.09, 24]} />
              <meshStandardMaterial
                color={partColor(ok, z > 0 ? "drive_right" : "drive_left", ok.wheel_encoders === false ? "#5a3a3a" : TWIN_COLORS.rubber)}
                roughness={0.95}
              />
            </mesh>
          )),
        )}
      </group>
    </group>
  );
}

/* ============================== Drone ============================== */

const ROTORS: { id: string; x: number; z: number; dir: number }[] = [
  { id: "rotor_1", x: 0.24, z: -0.24, dir: 1 }, // front-left (world +y is three -z)
  { id: "rotor_2", x: 0.24, z: 0.24, dir: -1 }, // front-right
  { id: "rotor_3", x: -0.24, z: 0.24, dir: 1 }, // rear-right
  { id: "rotor_4", x: -0.24, z: -0.24, dir: -1 }, // rear-left
];

export function DroneModel({ ok, status, flying }: PartProps & { flying: boolean }) {
  const props = useRef<Group>(null);
  useFrame((_, dt) => {
    if (!props.current) return;
    props.current.children.forEach((p, i) => {
      const r = ROTORS[i];
      if (flying && ok[r.id] !== false && ok.esc_power !== false) p.rotation.y += r.dir * 60 * dt;
    });
  });
  const led = statusColor(status);
  return (
    <group>
      <RoundedBox args={[0.2, 0.07, 0.14]} radius={0.03} position={[0, 0.12, 0]} castShadow>
        <meshStandardMaterial color="#eef0f4" roughness={0.35} />
      </RoundedBox>
      <mesh position={[-0.02, 0.165, 0]}>
        <boxGeometry args={[0.12, 0.02, 0.1]} />
        <meshStandardMaterial color={partColor(ok, "battery", "#3b4458")} />
      </mesh>
      <mesh position={[0.02, 0.165, 0]}>
        <boxGeometry args={[0.04, 0.012, 0.04]} />
        <meshStandardMaterial color={partColor(ok, "flight_controller", "#2d6a51")} />
      </mesh>
      <mesh position={[-0.06, 0.19, 0]}>
        <cylinderGeometry args={[0.022, 0.022, 0.01, 16]} />
        <meshStandardMaterial color={partColor(ok, "gps", "#f4f4f4")} />
      </mesh>
      <mesh position={[0.11, 0.125, 0]}>
        <boxGeometry args={[0.004, 0.03, 0.12]} />
        <meshStandardMaterial color={led} emissive={led} emissiveIntensity={1} />
      </mesh>
      {/* gimbal camera */}
      <group position={[0.07, 0.07, 0]}>
        <mesh>
          <sphereGeometry args={[0.03, 20, 16]} />
          <meshStandardMaterial color={partColor(ok, "camera", "#1d2230")} roughness={0.2} metalness={0.4} />
        </mesh>
      </group>
      {/* arms and motors */}
      {ROTORS.map((r) => (
        <group key={r.id}>
          <mesh position={[r.x / 2, 0.12, r.z / 2]} rotation={[0, Math.atan2(-r.z, r.x), Math.PI / 2]} castShadow>
            <cylinderGeometry args={[0.012, 0.012, Math.hypot(r.x, r.z), 10]} />
            <meshStandardMaterial color={TWIN_COLORS.shellDark} />
          </mesh>
          <mesh position={[r.x, 0.135, r.z]} castShadow>
            <cylinderGeometry args={[0.022, 0.024, 0.04, 16]} />
            <meshStandardMaterial color={partColor(ok, r.id, "#4a5368")} metalness={0.5} roughness={0.3} />
          </mesh>
          {/* landing leg */}
          <mesh position={[r.x * 0.5, 0.05, r.z * 0.5]}>
            <cylinderGeometry args={[0.006, 0.006, 0.1, 8]} />
            <meshStandardMaterial color="#9aa3b5" />
          </mesh>
        </group>
      ))}
      <group ref={props}>
        {ROTORS.map((r) => (
          <group key={r.id} position={[r.x, 0.16, r.z]}>
            <mesh>
              <boxGeometry args={[0.2, 0.004, 0.018]} />
              <meshStandardMaterial color={ok[r.id] === false ? TWIN_COLORS.bad : "#2a3040"} />
            </mesh>
            <mesh rotation={[0, Math.PI / 2, 0]}>
              <boxGeometry args={[0.2, 0.004, 0.018]} />
              <meshStandardMaterial color={ok[r.id] === false ? TWIN_COLORS.bad : "#2a3040"} />
            </mesh>
            {flying && ok[r.id] !== false && (
              <mesh>
                <cylinderGeometry args={[0.105, 0.105, 0.002, 32]} />
                <meshStandardMaterial color="#9fb3d8" transparent opacity={0.18} depthWrite={false} />
              </mesh>
            )}
          </group>
        ))}
      </group>
    </group>
  );
}

