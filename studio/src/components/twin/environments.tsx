/**
 * Procedural environments for the four fleet machines. Geometry only: nothing here is
 * recorded data. Safety devices that the policy monitors (the arm cell's light curtain)
 * take their colour from the mask at the shown tick.
 */
import { useLayoutEffect, useMemo, useRef } from "react";
import { Grid } from "@react-three/drei";
import { Color, DoubleSide, Float32BufferAttribute, InstancedMesh, Object3D, PlaneGeometry } from "three";
import type { FleetMachine } from "@aion/engine";
import { ROVER_ROCKS, WAREHOUSE_RACKS, terrainHeight, toThree, type Rect } from "./geometry";
import { TWIN_COLORS } from "./robots";

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/* ============================== warehouse ============================== */

/** Every rack of the aisle as four instanced meshes (uprights, beams, decks, cartons). */
function Racks({ racks }: { racks: Rect[] }) {
  const parts = useMemo(() => {
    const levels = [0.12, 0.85, 1.6, 2.35];
    const uprights: [number, number, number][] = [];
    const beams: [number, number, number, number][] = [];
    const decks: [number, number, number, number, number][] = [];
    const boxes: { p: [number, number, number]; s: [number, number, number]; c: string }[] = [];
    racks.forEach((r, k) => {
      const w = r.x1 - r.x0;
      const d = r.y1 - r.y0;
      const [cx, , cz] = toThree((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, 0);
      for (const ux of [-w / 2, w / 2]) for (const uz of [-d / 2, d / 2]) uprights.push([cx + ux, 1.3, cz + uz]);
      for (const h of levels) {
        beams.push([cx, h, cz - d / 2, w], [cx, h, cz + d / 2, w]);
        decks.push([cx, h + 0.03, cz, w, d]);
      }
      const rnd = seeded(k * 97 + 11);
      for (const h of levels.slice(0, 3)) {
        for (let i = 0; i < 4; i += 1) {
          if (rnd() < 0.18) continue;
          const sx = 0.32 + rnd() * 0.1;
          const sy = 0.28 + rnd() * 0.3;
          const sz = d * (0.55 + rnd() * 0.3);
          const tone = ["#c79a62", "#b88850", "#d3ab76", "#8a9bb8", "#a4b0c4"][Math.floor(rnd() * 5)];
          boxes.push({ p: [cx - w / 2 + 0.25 + (i * (w - 0.5)) / 3, h + 0.03 + sy / 2, cz], s: [sx, sy, sz], c: tone });
        }
      }
    });
    return { uprights, beams, decks, boxes };
  }, [racks]);
  const up = useRef<InstancedMesh>(null);
  const bm = useRef<InstancedMesh>(null);
  const dk = useRef<InstancedMesh>(null);
  const bx = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const o = new Object3D();
    const set = (m: InstancedMesh | null, i: number, p: [number, number, number], sc: [number, number, number]) => {
      if (!m) return;
      o.position.set(...p);
      o.scale.set(...sc);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    };
    parts.uprights.forEach((p, i) => set(up.current, i, p, [1, 1, 1]));
    parts.beams.forEach(([x, y, z, w], i) => set(bm.current, i, [x, y, z], [w, 1, 1]));
    parts.decks.forEach(([x, y, z, w, d], i) => set(dk.current, i, [x, y, z], [w, 1, d]));
    const c = new Color();
    parts.boxes.forEach((b, i) => {
      set(bx.current, i, b.p, b.s);
      bx.current?.setColorAt(i, c.set(b.c));
    });
    for (const m of [up.current, bm.current, dk.current, bx.current]) {
      if (!m) continue;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }, [parts]);
  return (
    <group>
      <instancedMesh ref={up} args={[undefined, undefined, parts.uprights.length]} castShadow>
        <boxGeometry args={[0.06, 2.6, 0.06]} />
        <meshStandardMaterial color="#2f5aa8" roughness={0.5} metalness={0.4} />
      </instancedMesh>
      <instancedMesh ref={bm} args={[undefined, undefined, parts.beams.length]} castShadow>
        <boxGeometry args={[1, 0.07, 0.05]} />
        <meshStandardMaterial color="#e07b2a" roughness={0.6} />
      </instancedMesh>
      <instancedMesh ref={dk} args={[undefined, undefined, parts.decks.length]} receiveShadow>
        <boxGeometry args={[1, 0.015, 1]} />
        <meshStandardMaterial color="#b9bfca" roughness={0.8} />
      </instancedMesh>
      <instancedMesh ref={bx} args={[undefined, undefined, parts.boxes.length]} castShadow receiveShadow>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
    </group>
  );
}

export function Warehouse({ goal }: { goal: [number, number, number] }) {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[3, 0, 0]} receiveShadow>
        <planeGeometry args={[16, 10]} />
        <meshStandardMaterial color="#d9dce3" roughness={0.92} />
      </mesh>
      <Grid position={[3, 0.002, 0]} args={[16, 10]} cellSize={0.5} sectionSize={2} cellColor="#c4c9d4" sectionColor="#aeb5c4" fadeDistance={22} infiniteGrid={false} />
      {/* aisle lane markings */}
      {[0.85, -0.85].map((y) => (
        <mesh key={y} position={toThree(3.2, y, 0.003)} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[8.6, 0.06]} />
          <meshStandardMaterial color="#e3b23c" roughness={0.6} />
        </mesh>
      ))}
      <Racks racks={WAREHOUSE_RACKS} />
      {/* end wall */}
      <mesh position={toThree(7.75, 0, 1.5)} receiveShadow>
        <boxGeometry args={[0.3, 3, 4.8]} />
        <meshStandardMaterial color="#c7ccd6" roughness={0.9} />
      </mesh>
      {/* goal bay */}
      <mesh position={[goal[0], 0.004, goal[2]]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.42, 0.48, 48]} />
        <meshStandardMaterial color={TWIN_COLORS.accent} side={DoubleSide} />
      </mesh>
      {/* pallet at the goal */}
      <mesh position={[goal[0] + 1.0, 0.07, goal[2]]} castShadow receiveShadow>
        <boxGeometry args={[0.8, 0.14, 1.0]} />
        <meshStandardMaterial color="#a77b4b" roughness={0.9} />
      </mesh>
    </group>
  );
}

/* ============================== arm work cell ============================== */

export function Workcell({ ok }: { ok: Record<string, boolean> }) {
  const tripped = ok.light_curtain === false;
  const beam = tripped ? TWIN_COLORS.bad : "#e5484d";
  return (
    <group>
      {/* table top at world z = 0 */}
      <mesh position={[0.2, -0.03, 0]} receiveShadow castShadow>
        <boxGeometry args={[1.5, 0.06, 1.4]} />
        <meshStandardMaterial color="#c8ccd4" roughness={0.6} metalness={0.2} />
      </mesh>
      {[
        [-0.5, -0.6],
        [0.9, -0.6],
        [-0.5, 0.6],
        [0.9, 0.6],
      ].map(([x, z], i) => (
        <mesh key={i} position={[x, -0.42, z]} castShadow>
          <boxGeometry args={[0.06, 0.74, 0.06]} />
          <meshStandardMaterial color="#59627a" metalness={0.5} roughness={0.4} />
        </mesh>
      ))}
      <mesh position={[0.2, -0.79, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[6, 6]} />
        <meshStandardMaterial color="#dadde4" roughness={0.95} />
      </mesh>
      <Grid position={[0.2, -0.788, 0]} args={[6, 6]} cellSize={0.25} sectionSize={1} cellColor="#c6cbd5" sectionColor="#b0b7c5" infiniteGrid={false} />
      {/* pick bin (feeder) and place bin (outfeed) under the mission's pick and place points */}
      <Bin at={[0.45, -0.3]} color="#2f56a6" label />
      <Bin at={[0.3, 0.35]} color="#23714f" label />
      {/* parts waiting in the pick bin */}
      {[0, 1, 2].map((i) => (
        <mesh key={i} position={toThree(0.4 + i * 0.05, -0.3 + (i % 2) * 0.05, 0.035)} castShadow>
          <boxGeometry args={[0.04, 0.045, 0.04]} />
          <meshStandardMaterial color="#d08a2e" roughness={0.7} />
        </mesh>
      ))}
      {/* safety fence on three sides, light curtain on the operator side (world +x) */}
      {[
        { p: toThree(0.2, 0.72, 0.3), s: [1.5, 0.6, 0.02] as [number, number, number] },
        { p: toThree(0.2, -0.72, 0.3), s: [1.5, 0.6, 0.02] as [number, number, number] },
        { p: toThree(-0.55, 0, 0.3), s: [0.02, 0.6, 1.44] as [number, number, number] },
      ].map((f, i) => (
        <mesh key={i} position={f.p}>
          <boxGeometry args={f.s} />
          <meshStandardMaterial color="#e1b83b" transparent opacity={0.22} side={DoubleSide} depthWrite={false} />
        </mesh>
      ))}
      {[0.7, -0.7].map((y) => (
        <mesh key={y} position={toThree(0.95, y, 0.3)} castShadow>
          <boxGeometry args={[0.04, 0.6, 0.04]} />
          <meshStandardMaterial color={tripped ? TWIN_COLORS.bad : "#2b3346"} emissive={tripped ? TWIN_COLORS.bad : "#000"} emissiveIntensity={0.5} />
        </mesh>
      ))}
      {Array.from({ length: 6 }, (_, i) => (
        <mesh key={i} position={toThree(0.95, 0, 0.05 + i * 0.1)}>
          <boxGeometry args={[0.004, 0.004, 1.4]} />
          <meshBasicMaterial color={beam} transparent opacity={tripped ? 0.95 : 0.35} />
        </mesh>
      ))}
      {tripped && (
        <mesh position={toThree(1.25, 0, 0.1)} castShadow>
          <capsuleGeometry args={[0.12, 0.9, 6, 12]} />
          <meshStandardMaterial color="#7b8aa6" roughness={0.8} transparent opacity={0.55} />
        </mesh>
      )}
    </group>
  );
}

function Bin({ at, color }: { at: [number, number]; color: string; label?: boolean }) {
  const [x, , z] = toThree(at[0], at[1], 0);
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.003, 0]} receiveShadow>
        <boxGeometry args={[0.24, 0.006, 0.2]} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      {[
        [0, 0.1, 0.24, 0.006],
        [0, -0.1, 0.24, 0.006],
        [0.12, 0, 0.006, 0.2],
        [-0.12, 0, 0.006, 0.2],
      ].map(([dx, dz, w, d], i) => (
        <mesh key={i} position={[dx, 0.035, dz]} castShadow>
          <boxGeometry args={[w, 0.07, d]} />
          <meshStandardMaterial color={color} roughness={0.6} />
        </mesh>
      ))}
    </group>
  );
}

/* ============================== outdoor terrain ============================== */

export function Terrain({ waypoints }: { waypoints: [number, number, number][] }) {
  const geometry = useMemo(() => {
    const g = new PlaneGeometry(14, 11, 140, 110);
    g.rotateX(-Math.PI / 2);
    g.translate(2.75, 0, -0.7);
    const pos = g.attributes.position;
    const colors: number[] = [];
    const c = new Color();
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = -pos.getZ(i);
      const h = terrainHeight(x, y);
      pos.setY(i, h);
      c.setRGB(0.56 + h * 0.6, 0.5 + h * 0.5, 0.38 + h * 0.3);
      colors.push(c.r, c.g, c.b);
    }
    g.setAttribute("color", new Float32BufferAttribute(colors, 3));
    g.computeVertexNormals();
    return g;
  }, []);
  const rocks = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = rocks.current;
    if (!m) return;
    const o = new Object3D();
    ROVER_ROCKS.forEach((r, i) => {
      const [x, y, z] = toThree(r.x, r.y, terrainHeight(r.x, r.y) + r.r * 0.35);
      o.position.set(x, y, z);
      o.scale.set(r.r, r.r * 0.7, r.r * 0.9);
      o.rotation.set(r.x, r.y, 0);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  }, []);
  return (
    <group>
      <mesh geometry={geometry} receiveShadow>
        <meshStandardMaterial vertexColors roughness={1} />
      </mesh>
      <instancedMesh ref={rocks} args={[undefined, undefined, ROVER_ROCKS.length]} castShadow receiveShadow>
        <dodecahedronGeometry args={[1, 0]} />
        <meshStandardMaterial color="#7d7468" roughness={0.95} flatShading />
      </instancedMesh>
      {waypoints.map(([x, y], i) => {
        const [px, py, pz] = toThree(x, y, terrainHeight(x, y));
        return (
          <group key={i} position={[px, py, pz]}>
            <mesh position={[0, 0.3, 0]}>
              <cylinderGeometry args={[0.01, 0.01, 0.6, 8]} />
              <meshStandardMaterial color="#e8e8e8" />
            </mesh>
            <mesh position={[0.07, 0.53, 0]}>
              <boxGeometry args={[0.14, 0.09, 0.005]} />
              <meshStandardMaterial color={i === waypoints.length - 1 ? TWIN_COLORS.accent : "#e5602a"} side={DoubleSide} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

/* ============================== substation inspection ============================== */

function Transformer({ at }: { at: [number, number] }) {
  const [x, , z] = toThree(at[0], at[1], 0);
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.7, 0.9, 0.5]} />
        <meshStandardMaterial color="#8c969f" roughness={0.6} metalness={0.3} />
      </mesh>
      {Array.from({ length: 7 }, (_, i) => (
        <mesh key={i} position={[-0.3 + i * 0.1, 0.45, 0.28]} castShadow>
          <boxGeometry args={[0.02, 0.75, 0.08]} />
          <meshStandardMaterial color="#7b858e" />
        </mesh>
      ))}
      {[-0.2, 0, 0.2].map((dx) => (
        <group key={dx} position={[dx, 0.9, 0]}>
          {[0, 1, 2, 3].map((k) => (
            <mesh key={k} position={[0, 0.05 + k * 0.05, 0]}>
              <cylinderGeometry args={[0.04 - k * 0.004, 0.04 - k * 0.004, 0.03, 14]} />
              <meshStandardMaterial color="#c9b48a" roughness={0.4} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

export function Inspection() {
  return (
    <group>
      <mesh position={[1.75, 0, -1.25]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[16, 14]} />
        <meshStandardMaterial color="#b9b6a8" roughness={1} />
      </mesh>
      <Grid position={[1.75, 0.002, -1.25]} args={[16, 14]} cellSize={1} sectionSize={4} cellColor="#a9a698" sectionColor="#9b9889" infiniteGrid={false} />
      {/* gravel yard and fence */}
      <mesh position={toThree(1.75, 1.25, 0.003)} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[2.6, 1.7]} />
        <meshStandardMaterial color="#9d9a90" roughness={1} />
      </mesh>
      <Transformer at={[1.2, 1.25]} />
      <Transformer at={[2.3, 1.25]} />
      {/* gantry and lines */}
      {[0.6, 2.9].map((x) => (
        <group key={x}>
          {[0.6, 1.9].map((y) => (
            <mesh key={y} position={toThree(x, y, 0.9)} castShadow>
              <boxGeometry args={[0.06, 1.8, 0.06]} />
              <meshStandardMaterial color="#9aa3b5" metalness={0.6} roughness={0.35} />
            </mesh>
          ))}
          <mesh position={toThree(x, 1.25, 1.78)} castShadow>
            <boxGeometry args={[0.06, 0.06, 1.36]} />
            <meshStandardMaterial color="#9aa3b5" metalness={0.6} roughness={0.35} />
          </mesh>
        </group>
      ))}
      {[1.0, 1.25, 1.5].map((y) => (
        <mesh key={y} position={toThree(1.75, y, 1.7)} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.006, 0.006, 2.3, 6]} />
          <meshStandardMaterial color="#3a3f48" />
        </mesh>
      ))}
      {/* landing pad at the mission start */}
      <mesh position={[0, 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[0.45, 48]} />
        <meshStandardMaterial color="#2b3346" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.3, 0.34, 48]} />
        <meshStandardMaterial color="#e3b23c" />
      </mesh>
    </group>
  );
}

export function environmentOf(machine: FleetMachine) {
  return machine.environment;
}
