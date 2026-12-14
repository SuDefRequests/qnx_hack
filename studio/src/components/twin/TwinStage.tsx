/**
 * The 3D digital twin of one fleet machine.
 *
 * What is recorded and what is drawn:
 * - pose: the plant's path coordinate (xMm) at the shown tick, mapped through the
 *   mission geometry of specifications/fleet.yaml (engine poseAt). Between ticks the
 *   drawn pose eases toward the recorded one; it never runs ahead of it.
 * - colours: every component part, safety device and status light follows the policy
 *   mask and command at the shown tick.
 * - environment, sensor feeds and the LiDAR scan are rendered from the twin's own
 *   geometry. No camera or LiDAR data is recorded by AION; the feeds say so.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { ContactShadows, Line, OrbitControls, PerspectiveCamera } from "@react-three/drei";
import { ShaderMaterial, Vector3, type Group } from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { FleetMachine } from "@aion/engine";
import { armCarrying, armIK, pathPoints, planarScan, scanSegments, terrainAttitude, toThree, twinPose, type ArmJoints } from "./geometry";
import { Inspection, Terrain, Warehouse, Workcell } from "./environments";
import { AmrModel, ArmModel, DroneModel, RoverModel, statusColor, TWIN_COLORS, type Status } from "./robots";

export interface TwinStageProps {
  machine: FleetMachine;
  /** Recorded path coordinate (mm) and speed (mm/s) at the shown tick. */
  xMm: number;
  vMmS: number;
  /** Policy mask at the shown tick: node id -> available. */
  ok: Record<string, boolean>;
  status: Status;
  /** Components to call out above the machine (unavailable at this tick). */
  callouts?: { id: string; text: string }[];
  follow?: boolean;
  showScan?: boolean;
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

/** Eases a displayed path coordinate toward the recorded one (critically damped, ~120 ms). */
function useEased(target: number) {
  const shown = useRef(target);
  const goal = useRef(target);
  goal.current = target;
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-dt * 14);
    shown.current += (goal.current - shown.current) * k;
    if (Math.abs(goal.current - shown.current) < 0.5) shown.current = goal.current;
  });
  return shown;
}

function Lights({ machine }: { machine: FleetMachine }) {
  const outdoor = machine.environment === "terrain" || machine.environment === "inspection";
  return (
    <>
      <hemisphereLight args={[outdoor ? "#dfe9ff" : "#f4f6fb", outdoor ? "#7a6f5c" : "#9aa1b0", outdoor ? 0.95 : 0.8]} />
      <directionalLight
        position={outdoor ? [6, 9, 4] : [4, 8, 5]}
        intensity={outdoor ? 2.1 : 1.6}
        castShadow
        shadow-mapSize={[1536, 1536]}
        shadow-camera-left={-8}
        shadow-camera-right={8}
        shadow-camera-top={8}
        shadow-camera-bottom={-8}
        shadow-bias={-0.0004}
      />
      <ambientLight intensity={0.25} />
    </>
  );
}

function Environment({ machine, ok }: { machine: FleetMachine; ok: Record<string, boolean> }) {
  const goal = twinPose(machine, machine.mission.goalMm);
  switch (machine.environment) {
    case "warehouse":
      return <Warehouse goal={toThree(goal.x, goal.y, 0)} />;
    case "workcell":
      return <Workcell ok={ok} />;
    case "terrain":
      return <Terrain waypoints={machine.mission.waypoints} />;
    default:
      return <Inspection />;
  }
}

/** The machine, placed and animated from the eased path coordinate. */
function Machine({ machine, xMm, vMmS, ok, status }: Pick<TwinStageProps, "machine" | "xMm" | "vMmS" | "ok" | "status">) {
  const root = useRef<Group>(null);
  const s = useEased(xMm);
  const v = useEased(vMmS);
  const pose = twinPose(machine, xMm);

  useFrame(() => {
    const g = root.current;
    if (!g || machine.kind === "arm") return;
    const p = twinPose(machine, s.current);
    const [x, y, z] = toThree(p.x, p.y, p.z);
    g.position.set(x, y, z);
    if (machine.kind === "rover") {
      const att = terrainAttitude(p.x, p.y, p.heading);
      g.rotation.set(0, 0, 0);
      g.rotateY(p.heading);
      g.rotateZ(att.pitch);
      g.rotateX(-att.roll);
    } else if (machine.kind === "drone") {
      // Body pitch follows the recorded speed along the path (nose down when accelerating forward).
      g.rotation.set(0, 0, 0);
      g.rotateY(p.heading);
      g.rotateZ(-Math.min(0.22, (v.current / 800) * 0.22) * (Math.abs(p.pitch) > 0.5 ? 0 : 1));
    } else {
      g.rotation.set(0, p.heading, 0);
    }
  });

  const getJoints = useMemo(() => {
    let last: ArmJoints = armIK(pose.x, pose.y, pose.z);
    return () => {
      const p = twinPose(machine, s.current);
      last = armIK(p.x, p.y, p.z);
      return last;
    };
    // s is a stable ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machine]);

  const flying = machine.kind === "drone" && (pose.z > 0.02 || xMm > 0);
  return (
    <group ref={root}>
      {machine.kind === "amr" && <AmrModel ok={ok} status={status} speed={vMmS} />}
      {machine.kind === "arm" && <ArmModel ok={ok} status={status} getJoints={getJoints} carrying={armCarrying(machine, pose)} />}
      {machine.kind === "rover" && <RoverModel ok={ok} status={status} speed={vMmS} />}
      {machine.kind === "drone" && <DroneModel ok={ok} status={status} flying={flying} />}
      {machine.kind !== "arm" && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, machine.kind === "drone" ? -pose.z + 0.01 : 0.01, 0]}>
          <ringGeometry args={[0.62, 0.68, 64]} />
          <meshBasicMaterial color={statusColor(status)} transparent opacity={0.75} />
        </mesh>
      )}
    </group>
  );
}

function PathLines({ machine, xMm }: { machine: FleetMachine; xMm: number }) {
  const planned = useMemo(() => pathPoints(machine, machine.kind === "arm" ? 0.02 : 0.1), [machine]);
  const travelled = useMemo(() => {
    const step = machine.kind === "arm" ? 20 : 100;
    const pts: [number, number, number][] = [];
    for (let s = 0; s < xMm; s += step) {
      const p = twinPose(machine, s);
      pts.push(toThree(p.x, p.y, p.z + (machine.kind === "rover" ? 0.035 : machine.kind === "arm" ? 0 : 0.015)));
    }
    const p = twinPose(machine, xMm);
    pts.push(toThree(p.x, p.y, p.z + (machine.kind === "rover" ? 0.035 : machine.kind === "arm" ? 0 : 0.015)));
    return pts.length >= 2 ? pts : null;
  }, [machine, xMm]);
  const waypoints = machine.mission.waypoints.map((w) => toThree(w[0], w[1], w[2]));
  return (
    <group>
      <Line points={planned} color={TWIN_COLORS.accent} lineWidth={machine.kind === "arm" ? 1.5 : 2} dashed dashSize={machine.kind === "arm" ? 0.02 : 0.12} gapSize={machine.kind === "arm" ? 0.015 : 0.08} transparent opacity={0.75} />
      {travelled && <Line points={travelled} color={TWIN_COLORS.ok} lineWidth={machine.kind === "arm" ? 2.5 : 3.5} />}
      {machine.kind !== "rover" &&
        waypoints.map((w, i) => (
          <mesh key={i} position={w}>
            <sphereGeometry args={[machine.kind === "arm" ? 0.008 : 0.04, 12, 10]} />
            <meshBasicMaterial color={TWIN_COLORS.accent} />
          </mesh>
        ))}
    </group>
  );
}

/** The synthetic planar scan of the twin geometry, drawn at the scanner's height. */
function ScanFan({ machine, xMm }: { machine: FleetMachine; xMm: number }) {
  const segs = useMemo(() => scanSegments(machine), [machine]);
  const points = useMemo(() => {
    const p = twinPose(machine, xMm);
    const ranges = planarScan(p.x, p.y, p.heading, segs, 180, machine.kind === "rover" ? 3.5 : 6);
    const h = p.z + (machine.kind === "rover" ? 0.45 : 0.42);
    return ranges.map((r, i) => {
      const a = p.heading + (i / ranges.length) * Math.PI * 2;
      return toThree(p.x + r * Math.cos(a), p.y + r * Math.sin(a), h);
    });
  }, [machine, xMm, segs]);
  return <Line points={[...points, points[0]]} color="#e5484d" lineWidth={1} transparent opacity={0.55} />;
}

function FollowTarget({ machine, xMm, follow }: { machine: FleetMachine; xMm: number; follow: boolean }) {
  const controls = useThree((st) => st.controls) as OrbitControlsImpl | null;
  const s = useEased(xMm);
  const target = useRef(new Vector3());
  useFrame(() => {
    if (!follow || !controls || machine.kind === "arm") return;
    const p = twinPose(machine, s.current);
    const [x, y, z] = toThree(p.x, p.y, p.z);
    target.current.set(x, machine.kind === "drone" ? y : y + 0.2, z);
    const delta = target.current.clone().sub(controls.target);
    controls.target.add(delta);
    controls.object.position.add(delta);
    controls.update();
  });
  return null;
}

const CAMERA: Record<FleetMachine["kind"], { position: [number, number, number]; target: [number, number, number]; fov: number }> = {
  amr: { position: [-2.3, 2.1, 0.9], target: [1.2, 0.3, 0], fov: 45 },
  arm: { position: [1.75, 1.25, 0.95], target: [0.25, 0.18, 0.02], fov: 36 },
  rover: { position: [-2.4, 2.2, 3.0], target: [0.5, 0.3, 0], fov: 42 },
  drone: { position: [-2.2, 2.4, 2.6], target: [1.2, 1.0, -0.9], fov: 45 },
};

export function TwinStage({ machine, xMm, vMmS, ok, status, callouts, follow = true, showScan = true, compact, className = "", ariaLabel }: TwinStageProps) {
  const cam = CAMERA[machine.kind];
  const hasLidar = Object.keys(ok).some((id) => id === "lidar");
  return (
    <div className={`twin3d ${compact ? "twin3d-compact" : ""} ${className}`} role="img" aria-label={ariaLabel ?? `3D digital twin of ${machine.name}`}>
      <Canvas shadows dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: false }}>
        <color attach="background" args={[machine.environment === "terrain" || machine.environment === "inspection" ? "#dfe6ef" : "#eef0f5"]} />
        <fog attach="fog" args={[machine.environment === "terrain" || machine.environment === "inspection" ? "#dfe6ef" : "#eef0f5", 9, 26]} />
        <PerspectiveCamera makeDefault position={cam.position} fov={cam.fov} near={0.02} far={80} />
        <OrbitControls makeDefault target={cam.target} enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI * 0.49} minDistance={0.4} maxDistance={18} />
        <Lights machine={machine} />
        <Suspense fallback={null}>
          <Environment machine={machine} ok={ok} />
          <PathLines machine={machine} xMm={xMm} />
          {showScan && hasLidar && ok.lidar !== false && <ScanFan machine={machine} xMm={xMm} />}
          <Machine machine={machine} xMm={xMm} vMmS={vMmS} ok={ok} status={status} />
          {machine.kind !== "arm" && <ContactShadows position={[2.5, 0.001, 0]} scale={18} blur={2.2} far={3} opacity={0.35} />}
        </Suspense>
        <FollowTarget machine={machine} xMm={xMm} follow={follow} />
      </Canvas>
      {callouts && callouts.length > 0 && (
        <ul className="twin-callouts" aria-label="Unavailable components at this tick">
          {callouts.slice(0, 5).map((c) => (
            <li key={c.id} className="twin-callout">
              <span className="twin-callout-dot" aria-hidden="true" />
              <span className="mono">{c.id}</span> {c.text}
            </li>
          ))}
          {callouts.length > 5 && <li className="twin-callout">+{callouts.length - 5} more</li>}
        </ul>
      )}
    </div>
  );
}

/* ============================== onboard sensor feeds ============================== */

/** Linear depth, coloured near (warm) to far (dark); works for instanced meshes too. */
function depthMaterial(far: number) {
  return new ShaderMaterial({
    uniforms: { uFar: { value: far } },
    vertexShader: `
      #include <common>
      varying float vDepth;
      void main() {
        #include <begin_vertex>
        #include <project_vertex>
        vDepth = -mvPosition.z;
      }`,
    fragmentShader: `
      uniform float uFar;
      varying float vDepth;
      void main() {
        float t = clamp(vDepth / uFar, 0.0, 1.0);
        vec3 nearC = vec3(0.99, 0.91, 0.55);
        vec3 midC = vec3(0.85, 0.27, 0.35);
        vec3 farC = vec3(0.10, 0.06, 0.22);
        vec3 c = t < 0.5 ? mix(nearC, midC, t * 2.0) : mix(midC, farC, (t - 0.5) * 2.0);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}

function DepthOverride({ on, far }: { on: boolean; far: number }) {
  const scene = useThree((s) => s.scene);
  const material = useMemo(() => depthMaterial(far), [far]);
  useEffect(() => {
    scene.overrideMaterial = on ? material : null;
    return () => {
      scene.overrideMaterial = null;
    };
  }, [on, scene, material]);
  return null;
}

/** Camera mount of each machine kind, in world coordinates, looking along `look`. */
function mount(machine: FleetMachine, xMm: number): { eye: [number, number, number]; look: [number, number, number] } {
  const p = twinPose(machine, xMm);
  const c = Math.cos(p.heading);
  const s = Math.sin(p.heading);
  if (machine.kind === "arm") {
    return { eye: [p.x, p.y, p.z + 0.18], look: [p.x + 0.001, p.y, p.z - 0.2] };
  }
  if (machine.kind === "drone") {
    // Gimbal: forward and 35 degrees down; on the ground it looks ahead.
    return { eye: [p.x + 0.07 * c, p.y + 0.07 * s, p.z + 0.07], look: [p.x + 2 * c, p.y + 2 * s, p.z - (p.z > 0.3 ? 1.4 : 0)] };
  }
  const h = machine.kind === "rover" ? 0.33 : 0.3;
  return { eye: [p.x + 0.42 * c, p.y + 0.42 * s, p.z + h], look: [p.x + 3 * c, p.y + 3 * s, p.z + h - 0.15] };
}

function FeedCamera({ machine, xMm }: { machine: FleetMachine; xMm: number }) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const m = mount(machine, xMm);
    camera.position.set(...toThree(...m.eye));
    camera.lookAt(...toThree(...m.look));
    camera.updateProjectionMatrix();
    invalidate();
  }, [machine, xMm, camera, invalidate]);
  return null;
}

/**
 * A synthetic onboard view rendered from the twin. `available` is the camera's bit in the
 * policy mask at this tick: when it is lost the feed shows no picture, not a stale one.
 */
export function SensorFeed({
  machine,
  xMm,
  ok,
  kind,
  available,
  title,
  reason,
}: {
  machine: FleetMachine;
  xMm: number;
  ok: Record<string, boolean>;
  kind: "rgb" | "depth";
  available: boolean;
  title: string;
  reason?: string;
}) {
  return (
    <figure className="twin-feed">
      <div className="twin-feed-view">
        {available ? (
          <Canvas frameloop="demand" dpr={[1, 1.5]} camera={{ fov: machine.kind === "arm" ? 62 : 70, near: 0.02, far: kind === "depth" ? 9 : 40 }}>
            <color attach="background" args={[kind === "depth" ? "#000000" : "#dfe6ef"]} />
            <Lights machine={machine} />
            <Environment machine={machine} ok={ok} />
            <DepthOverride on={kind === "depth"} far={machine.kind === "arm" ? 0.9 : machine.kind === "drone" ? 6 : 7} />
            <FeedCamera machine={machine} xMm={xMm} />
          </Canvas>
        ) : (
          <div className="twin-feed-lost">
            <span>No signal</span>
            <small>{reason ?? "sensor unavailable at this tick"}</small>
          </div>
        )}
      </div>
      <figcaption>
        <span>{title}</span>
        <span className="twin-feed-tag">rendered from twin</span>
      </figcaption>
    </figure>
  );
}

/** Top-down view of the synthetic planar scan around the machine (LiDAR bird's-eye view). */
export function LidarBev({ machine, xMm, available, reason }: { machine: FleetMachine; xMm: number; available: boolean; reason?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const segs = useMemo(() => scanSegments(machine), [machine]);
  const [size, setSize] = useState(220);
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(Math.max(120, Math.min(el.clientWidth, el.clientHeight || el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size * dpr;
    c.height = size * dpr;
    const g = c.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#0e1420";
    g.fillRect(0, 0, size, size);
    const range = 6;
    const k = size / 2 / range;
    g.strokeStyle = "rgba(160,180,220,0.18)";
    for (let r = 1; r <= range; r += 1) {
      g.beginPath();
      g.arc(size / 2, size / 2, r * k, 0, Math.PI * 2);
      g.stroke();
    }
    if (!available) return;
    const p = twinPose(machine, xMm);
    const ranges = planarScan(p.x, p.y, p.heading, segs, 360, range);
    g.fillStyle = "rgba(229,72,77,0.16)";
    g.strokeStyle = "rgba(229,72,77,0.9)";
    g.beginPath();
    ranges.forEach((r, i) => {
      // vehicle frame: forward is up
      const a = (i / ranges.length) * Math.PI * 2;
      const x = size / 2 - Math.sin(a) * r * k;
      const y = size / 2 - Math.cos(a) * r * k;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    });
    g.closePath();
    g.fill();
    g.fillStyle = "#ff6b6f";
    ranges.forEach((r, i) => {
      if (r >= range) return;
      const a = (i / ranges.length) * Math.PI * 2;
      g.fillRect(size / 2 - Math.sin(a) * r * k - 1, size / 2 - Math.cos(a) * r * k - 1, 2, 2);
    });
    g.fillStyle = "#7fb2ff";
    g.beginPath();
    g.moveTo(size / 2, size / 2 - 7);
    g.lineTo(size / 2 + 5, size / 2 + 5);
    g.lineTo(size / 2 - 5, size / 2 + 5);
    g.closePath();
    g.fill();
  }, [machine, xMm, available, segs, size]);
  return (
    <figure className="twin-feed">
      <div className="twin-feed-view twin-feed-bev">
        <canvas ref={ref} style={{ width: size, height: size }} aria-label="Synthetic LiDAR bird's-eye view" />
        {!available && (
          <div className="twin-feed-lost">
            <span>No signal</span>
            <small>{reason ?? "LiDAR unavailable at this tick"}</small>
          </div>
        )}
      </div>
      <figcaption>
        <span>LiDAR · bird's-eye</span>
        <span className="twin-feed-tag">scan of twin geometry</span>
      </figcaption>
    </figure>
  );
}

export function TwinLegend({ children }: { children?: ReactNode }) {
  return (
    <div className="twin-legend">
      <span>
        <i style={{ background: TWIN_COLORS.ok }} /> nominal
      </span>
      <span>
        <i style={{ background: TWIN_COLORS.warn }} /> limited
      </span>
      <span>
        <i style={{ background: TWIN_COLORS.bad }} /> stopped / unavailable
      </span>
      <span>
        <i style={{ background: TWIN_COLORS.accent }} /> planned path
      </span>
      {children}
    </div>
  );
}

