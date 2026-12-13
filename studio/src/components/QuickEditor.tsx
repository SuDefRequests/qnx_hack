import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import YAML from "yaml";
import { Button, Panel } from "./ui";

const KINDS = ["sensor", "actuator", "power", "service"] as const;
const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;

interface Parsed {
  components: Record<string, { kind?: string; max_age_ticks?: number }>;
  capabilities: Record<string, { all_of?: string[]; any_of?: string[] }>;
  control: { requires?: string; max_speed_mm_s?: number; fallback?: string; ipc_timeout_ms?: number };
}

function parse(yaml: string): { doc: YAML.Document.Parsed; data: Parsed } | null {
  try {
    const doc = YAML.parseDocument(yaml);
    if (doc.errors.length) return null;
    const raw = (doc.toJS() ?? {}) as Partial<Parsed>;
    return {
      doc,
      data: {
        components: raw.components && typeof raw.components === "object" ? raw.components : {},
        capabilities: raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {},
        control: raw.control && typeof raw.control === "object" ? raw.control : {},
      },
    };
  } catch {
    return null;
  }
}

/**
 * Structured edits on the Machine DSL text. Each edit rewrites the YAML in the
 * editor (comments and component config are preserved); nothing is stored
 * until "Validate & compile" or "Save", and the host compiler stays the judge.
 */
export function QuickEditor({ yaml, onChange }: { yaml: string; onChange: (yaml: string) => void }) {
  const parsed = useMemo(() => parse(yaml), [yaml]);
  const [compId, setCompId] = useState("");
  const [compKind, setCompKind] = useState<(typeof KINDS)[number]>("sensor");
  const [compAge, setCompAge] = useState(5);
  const [capId, setCapId] = useState("");
  const [capRel, setCapRel] = useState<"all_of" | "any_of">("all_of");
  const [capDeps, setCapDeps] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  if (!parsed) {
    return (
      <Panel title="Quick hardware & capability editor" subtitle="Fix the YAML syntax error to use structured editing">
        <p className="hint">The definition is not parseable YAML right now.</p>
      </Panel>
    );
  }
  const { data } = parsed;
  const componentIds = Object.keys(data.components);
  const capabilityIds = Object.keys(data.capabilities);

  const edit = (fn: (doc: YAML.Document.Parsed) => void) => {
    const fresh = parse(yaml);
    if (!fresh) return;
    fn(fresh.doc);
    setError(null);
    onChange(String(fresh.doc));
  };

  const taken = (id: string) => componentIds.includes(id) || capabilityIds.includes(id);

  const addComponent = () => {
    if (!ID_RE.test(compId)) return setError("Component id: lowercase letters, digits and _ (starts with a letter, max 32).");
    if (taken(compId)) return setError(`"${compId}" already exists.`);
    edit((doc) => doc.setIn(["components", compId], doc.createNode({ kind: compKind, max_age_ticks: compAge })));
    setCompId("");
  };

  const removeNode = (section: "components" | "capabilities", id: string) => {
    edit((doc) => {
      doc.deleteIn([section, id]);
      // Drop references to the removed node; the compiler reports any capability left empty.
      for (const cap of capabilityIds) {
        for (const rel of ["all_of", "any_of"] as const) {
          const list = data.capabilities[cap]?.[rel];
          if (cap !== id && Array.isArray(list) && list.includes(id)) {
            doc.setIn(["capabilities", cap, rel], doc.createNode(list.filter((d) => d !== id), { flow: true }));
          }
        }
      }
    });
  };

  const addCapability = () => {
    if (!ID_RE.test(capId)) return setError("Capability id: lowercase letters, digits and _ (starts with a letter, max 32).");
    if (taken(capId)) return setError(`"${capId}" already exists.`);
    if (capDeps.length === 0) return setError("Pick at least one prerequisite.");
    edit((doc) => {
      const node = doc.createNode({ [capRel]: capDeps });
      doc.setIn(["capabilities", capId], node);
      const list = doc.getIn(["capabilities", capId, capRel], true);
      if (YAML.isSeq(list)) list.flow = true;
    });
    setCapId("");
    setCapDeps([]);
  };

  const setControl = (key: keyof Parsed["control"], value: string | number) =>
    edit((doc) => doc.setIn(["control", key], value));

  const depOptions = [...componentIds, ...capabilityIds];

  return (
    <Panel
      className="qe-panel"
      title="Quick hardware & capability editor"
      subtitle="Edits rewrite the YAML above; Validate & compile checks them on the host"
    >
      <div className="qe-grid">
        <section className="qe-section" aria-label="Components">
          <div className="qe-title">Components</div>
          <div className="qe-pills">
            {componentIds.map((id) => (
              <span className="qe-pill" key={id} title={`${data.components[id]?.kind ?? "?"} · max age ${data.components[id]?.max_age_ticks ?? "?"} ticks`}>
                {id} <span className="qe-pill-meta">{data.components[id]?.kind} · {data.components[id]?.max_age_ticks}</span>
                <button type="button" aria-label={`Remove component ${id}`} onClick={() => removeNode("components", id)}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
          <div className="qe-row">
            <input className="input" placeholder="component id" value={compId} onChange={(e) => setCompId(e.target.value.trim())} aria-label="New component id" />
            <select className="select" value={compKind} onChange={(e) => setCompKind(e.target.value as (typeof KINDS)[number])} aria-label="Component kind">
              {KINDS.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
            <input className="input qe-num" type="number" min={0} max={1000} value={compAge} onChange={(e) => setCompAge(Number(e.target.value))} aria-label="Max age in ticks" title="max_age_ticks" />
            <Button size="sm" icon={<Plus size={12} />} onClick={addComponent}>Add</Button>
          </div>
        </section>

        <section className="qe-section" aria-label="Capabilities">
          <div className="qe-title">Capabilities</div>
          <div className="qe-pills">
            {capabilityIds.map((id) => {
              const c = data.capabilities[id] ?? {};
              const rule = [c.all_of?.length ? `all_of ${c.all_of.join(", ")}` : "", c.any_of?.length ? `any_of ${c.any_of.join(", ")}` : ""]
                .filter(Boolean)
                .join(" · ");
              return (
                <span className="qe-pill is-cap" key={id} title={rule}>
                  {id}
                  <button type="button" aria-label={`Remove capability ${id}`} onClick={() => removeNode("capabilities", id)}>
                    <X size={11} />
                  </button>
                </span>
              );
            })}
          </div>
          <div className="qe-row">
            <input className="input" placeholder="capability id" value={capId} onChange={(e) => setCapId(e.target.value.trim())} aria-label="New capability id" />
            <select className="select" value={capRel} onChange={(e) => setCapRel(e.target.value as "all_of" | "any_of")} aria-label="Dependency relation">
              <option value="all_of">all_of</option>
              <option value="any_of">any_of</option>
            </select>
            <Button size="sm" icon={<Plus size={12} />} onClick={addCapability}>Add</Button>
          </div>
          <div className="qe-deps" role="group" aria-label="Prerequisites">
            {depOptions.map((d) => (
              <label key={d} className={`qe-dep ${capDeps.includes(d) ? "is-on" : ""}`}>
                <input
                  type="checkbox"
                  checked={capDeps.includes(d)}
                  onChange={(e) => setCapDeps((prev) => (e.target.checked ? [...prev, d] : prev.filter((x) => x !== d)))}
                />
                {d}
              </label>
            ))}
          </div>
        </section>

        <section className="qe-section" aria-label="Control">
          <div className="qe-title">Control</div>
          <div className="qe-control">
            <label className="field">
              <span className="field-label">requires</span>
              <select className="select" value={data.control.requires ?? ""} onChange={(e) => setControl("requires", e.target.value)}>
                {!capabilityIds.includes(data.control.requires ?? "") && <option value={data.control.requires ?? ""}>{data.control.requires ?? "(none)"}</option>}
                {capabilityIds.map((id) => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">max_speed_mm_s</span>
              <input className="input" type="number" min={1} max={800} value={data.control.max_speed_mm_s ?? 0} onChange={(e) => setControl("max_speed_mm_s", Number(e.target.value))} />
            </label>
            <label className="field">
              <span className="field-label">fallback</span>
              <select className="select" value={data.control.fallback ?? "zero_velocity_target"} onChange={(e) => setControl("fallback", e.target.value)}>
                <option value="zero_velocity_target">zero_velocity_target</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">ipc_timeout_ms</span>
              <input className="input" type="number" min={1} max={1000} value={data.control.ipc_timeout_ms ?? 0} onChange={(e) => setControl("ipc_timeout_ms", Number(e.target.value))} />
            </label>
          </div>
        </section>
      </div>
      {error && <p className="dbg-note is-bad" role="alert">{error}</p>}
    </Panel>
  );
}
