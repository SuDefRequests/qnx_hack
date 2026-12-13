import { useState } from "react";
import type { RobotTemplate } from "../api/client";
import { QuickEditor } from "../components/QuickEditor";
import {
  Activity,
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Cpu,
  FileCode2,
  GitBranch,
  Network,
  RefreshCw,
  RotateCcw,
  Save,
  TriangleAlert,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { CapabilityGraph } from "../components/CapabilityGraph";
import { RobotRender } from "../components/RobotRender";
import type { NodeStatus } from "../components/CapabilityGraph";
import { YamlEditor } from "../components/YamlEditor";
import {
  Badge,
  Button,
  Chip,
  EmptyState,
  PageHeader,
  Panel,
  StatusDot,
  Tabs,
} from "../components/ui";
import {
  componentHealth,
  formatTick,
  nodeAvailable,
  runMatchesGraph,
  shortHash,
  shortRunId,
} from "../lib/run";

type TabId = "graph" | "definition";
type PropTab = "properties" | "interfaces" | "runtime";

export function MachineBuilder() {
  const { data, client, yaml, setYaml, compile, compiling, compileMs, validate, resetYaml, saveSpec } = useWorkspace();
  const [templates, setTemplates] = useState<RobotTemplate[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const loadTemplates = () => {
    if (templates !== null || client.mode !== "live") return;
    client
      .listTemplates()
      .then(setTemplates)
      .catch((err: unknown) => setNotice({ tone: "bad", text: err instanceof Error ? err.message : String(err) }));
  };
  const applyTemplate = (id: string) => {
    const t = templates?.find((x) => x.id === id);
    if (!t) return;
    if (yaml !== data.specYaml && !window.confirm(`Replace the unsaved definition with the "${t.name}" template?`)) return;
    setYaml(t.yaml);
    setNotice({ tone: "ok", text: `Loaded the ${t.name} template into the editor. Validate & compile, then Save to make it this workspace's specification.` });
  };
  const save = async () => {
    setSaving(true);
    setNotice(null);
    try {
      await saveSpec(); // stores a new version of this workspace's spec, compiles it and reloads every view
    } catch (err) {
      setNotice({ tone: "bad", text: `Not saved: ${err instanceof Error ? err.message : String(err)}` });
      setSaving(false);
    }
  };
  const [tab, setTab] = useState<TabId>("graph");
  const [propTab, setPropTab] = useState<PropTab>("properties");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // A failed validation must not blank the canvas: keep showing the last good model, labelled as such.
  const showingFallback = !(compile.graph && compile.spec);
  const shown = showingFallback ? data.compile : compile;
  const graph = shown.graph;
  const spec = shown.spec;
  const runsMatch = !!graph && runMatchesGraph(data.faulty, graph);
  const focusTick = data.faulty.metrics.firstRevocationTick ?? 0;

  const defaultSelection = spec?.control.requires ?? spec?.capabilities[0]?.id ?? null;
  const selected = selectedId ?? defaultSelection;
  const selectedNode = graph?.nodes.find((n) => n.id === selected);
  const errors = compile.diagnostics.filter((d) => d.severity === "error");
  const isStale = !!compile.specHash && compile.specHash !== data.compile.specHash;

  const statusOf = (nodeId: string): NodeStatus => {
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!node || !runsMatch) return "neutral";
    if (node.kind === "component") {
      const h = componentHealth(data.faulty, focusTick, nodeId, node.maxAgeTicks ?? 0);
      return h.available ? "ok" : h.valid ? "warn" : "bad";
    }
    return nodeAvailable(data.faulty, graph!, focusTick, nodeId) ? "ok" : "bad";
  };

  const dependents = (id: string) =>
    graph?.edges.filter((e) => e.source === id).map((e) => e.target) ?? [];
  const prerequisites = (id: string) =>
    graph?.edges.filter((e) => e.target === id).map((e) => ({ id: e.source, relation: e.relation })) ?? [];

  const availabilityOf = (id: string): boolean => {
    const node = graph?.nodes.find((n) => n.id === id);
    if (!node || !runsMatch) return false;
    if (node.kind === "capability") return nodeAvailable(data.faulty, graph!, focusTick, id);
    return componentHealth(data.faulty, focusTick, id, node.maxAgeTicks ?? 0).available;
  };

  const generatedLine =
    selectedNode?.kind === "capability" && shown.artifacts["capabilities.hpp"]
      ? shown.artifacts["capabilities.hpp"]
          .split("\n")
          .find((line) => line.includes(`ok[${selectedNode.id.toUpperCase()}] =`))
      : null;

  const propTabs = selectedNode
    ? [
        { id: "properties" as const, label: "Properties" },
        { id: "interfaces" as const, label: "Interfaces" },
        { id: "runtime" as const, label: "Runtime" },
      ]
    : [];

  return (
    <>
      <PageHeader
        title="Machine Builder"
        description="Model the robot by composing hardware components and software capabilities, then let the compiler turn the dependency graph into an executable policy."
      />

      <section className="mb-hero" aria-label="Machine model summary">
        <div className="mb-hero-main">
          <div className="mb-hero-title-row">
            <span className="mb-hero-icon" aria-hidden="true">
              <Boxes size={20} />
            </span>
            <div>
              <h2 className="mb-hero-name">{spec?.machine ?? "machine"}</h2>
              <p className="mb-hero-desc">
                Workspace {data.workspace.name} · dependency model compiled into a native capability policy.
              </p>
            </div>
          </div>
          <div className="mb-hero-chips">
            <Chip tone="neutral" icon={<FileCode2 size={12} />}>
              schema v{spec?.schema_version ?? 1}
            </Chip>
            <Chip
              tone={compile.ok ? "success" : "danger"}
              icon={compile.ok ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
            >
              {compile.ok ? "Validated" : `${errors.length} error${errors.length === 1 ? "" : "s"}`}
            </Chip>
            <Chip tone="accent" icon={<Cpu size={12} />} title={compile.specHash ?? "unresolved"}>
              spec {shortHash(compile.specHash)}
            </Chip>
            {isStale && (
              <Chip tone="warning" icon={<TriangleAlert size={12} />} title="The recorded runs were produced from a different specification hash.">
                runs are from an older spec
              </Chip>
            )}
          </div>
        </div>
        <div className="mb-hero-art" aria-hidden="true">
          <RobotRender />
        </div>
        <div className="mb-hero-actions">
          <Tabs
            value={tab}
            onChange={setTab}
            label="Machine builder sections"
            items={[
              { id: "graph", label: <><Network size={13} aria-hidden="true" /> Graph</> },
              { id: "definition", label: <><FileCode2 size={13} aria-hidden="true" /> Definition</> },
            ]}
          />
          <Button variant="primary" onClick={() => void validate()} disabled={compiling}>
            <RefreshCw size={13} className={compiling ? "spin" : ""} aria-hidden="true" />
            {compiling ? "Compiling…" : "Validate & compile"}
          </Button>
          <Button onClick={() => void save()} disabled={saving || compiling || yaml === data.specYaml} title="Store the definition as a new version of this workspace's specification">
            <Save size={13} aria-hidden="true" />
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </section>

      {tab === "graph" ? (
        graph && spec ? (
          <>
            {showingFallback && (
              <div className="mb-banner is-bad" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  The definition has {errors.length} error{errors.length === 1 ? "" : "s"}, so this is the <b>last valid model</b> of the workspace.{" "}
                  <button type="button" className="link-btn" onClick={() => setTab("definition")}>Fix in the definition editor</button>
                </span>
              </div>
            )}
            {!showingFallback && !runsMatch && (
              <div className="mb-banner" role="status">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>
                  This model differs from the one the recorded runs came from, so node colours are hidden rather than guessed. Save it and record a run to see live status.
                </span>
              </div>
            )}
            <div className="mb-grid">
              <Panel className="mb-rail" title="Model" subtitle={`${graph.nodes.length} nodes`} flush>
                <div className="mb-list-group">
                  <div className="mb-list-label">Components <span className="tnum">{spec.components.length}</span></div>
                  {graph.componentOrder.map((id) => {
                    const node = graph.nodes.find((n) => n.id === id)!;
                    const h = componentHealth(data.faulty, focusTick, id, node.maxAgeTicks ?? 0);
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`mb-list-item ${selected === id ? "is-selected" : ""}`}
                        onClick={() => setSelectedId(id)}
                      >
                        <span className={`mb-kind-dot ${h.available ? "is-ok" : "is-bad"}`} aria-hidden="true" />
                        <span className="mb-list-name">{id}</span>
                        <span className="mb-list-meta">{node.componentKind}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mb-list-group">
                  <div className="mb-list-label">Capabilities <span className="tnum">{spec.capabilities.length}</span></div>
                  {graph.topologicalOrder
                    .filter((id) => spec.capabilities.some((c) => c.id === id))
                    .map((id) => {
                      const up = nodeAvailable(data.faulty, graph, focusTick, id);
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`mb-list-item ${selected === id ? "is-selected" : ""}`}
                          onClick={() => setSelectedId(id)}
                        >
                          <span className={`mb-kind-dot ${up ? "is-ok" : "is-bad"}`} aria-hidden="true" />
                          <span className="mb-list-name">{id}</span>
                          <span className="mb-list-meta">rule</span>
                        </button>
                      );
                    })}
                </div>
                <div className="mb-rail-foot">
                  <StatusDot tone="info" label="Focus tick" />
                  <span className="mono-sm">{formatTick(focusTick)}</span>
                </div>
              </Panel>

              <div className="mb-canvas-wrap">
                <Panel
                  className="mb-canvas"
                  title="Dependency graph"
                  subtitle="Arrows point prerequisite → dependent. The composite capability sits on top."
                  flush
                >
                  <CapabilityGraph
                    graph={graph}
                    statusOf={statusOf}
                    selectedId={selected}
                    onSelect={setSelectedId}
                    height={520}
                    showControls
                    showMiniMap
                    statusNote="Colours hidden: no recorded run for this model"
                  />
                </Panel>
                <div className="mb-summary">
                  <span><b className="tnum">{spec.components.length}</b> components</span>
                  <span><b className="tnum">{spec.capabilities.length}</b> capabilities</span>
                  <span><b className="tnum">{graph.edges.length}</b> dependencies</span>
                  <span><b className="tnum">{graph.nodes.length}</b> nodes</span>
                </div>
              </div>

              <Panel
                className="mb-props"
                title="Properties"
                subtitle={selectedNode ? selectedNode.id : "Nothing selected"}
              >
                {!selectedNode ? (
                  <EmptyState
                    icon={<Network size={15} />}
                    title="Select a node"
                    body="Pick a component or capability in the graph to inspect its contract, dependencies and runtime evidence."
                  />
                ) : (
                  <div className="mb-props-body">
                    <div className="mb-prop-head">
                      <span className={`mb-prop-icon ${selectedNode.kind}`}>
                        {selectedNode.kind === "component" ? <Network size={14} /> : <FileCode2 size={14} />}
                      </span>
                      <div>
                        <div className="mb-prop-title">{selectedNode.id}</div>
                        <div className="mb-prop-sub">
                          {selectedNode.kind === "component"
                            ? `${selectedNode.componentKind} component`
                            : "composite capability"}
                        </div>
                      </div>
                    </div>

                    {propTabs.length > 1 && (
                      <Tabs value={propTab} onChange={setPropTab} items={propTabs} label="Node detail sections" />
                    )}

                    {propTab === "properties" && (
                      <dl className="mb-prop-list">
                        <div className="kv"><dt>Node index</dt><dd>{selectedNode.index}</dd></div>
                        <div className="kv"><dt>Kind</dt><dd>{selectedNode.kind}</dd></div>
                        {selectedNode.kind === "component" ? (
                          <>
                            <div className="kv"><dt>Max age</dt><dd>{selectedNode.maxAgeTicks} ticks</dd></div>
                            <div className="kv"><dt>Feeds</dt><dd>{dependents(selectedNode.id).join(", ") || "nothing"}</dd></div>
                          </>
                        ) : (
                          <>
                            <div className="kv"><dt>Rule</dt><dd className="kv-wrap">{selectedNode.rule ? selectedNode.rule.replace(/^[a-z0-9_]+ := /, "") : ""}</dd></div>
                            <div className="kv"><dt>Dependents</dt><dd>{dependents(selectedNode.id).length}</dd></div>
                          </>
                        )}
                      </dl>
                    )}

                    {propTab === "interfaces" && (
                      <div className="mb-prop-section">
                        <div className="mb-prop-label">Prerequisites</div>
                        {prerequisites(selectedNode.id).length === 0 ? (
                          <span className="hint">None</span>
                        ) : (
                          prerequisites(selectedNode.id).map((p) => (
                            <div className="mb-dep" key={`${p.id}-${p.relation}`}>
                              <span className="mono">{p.id}</span>
                              <span className="mb-rel">{p.relation}</span>
                              <StatusDot tone={availabilityOf(p.id) ? "ok" : "bad"} label={availabilityOf(p.id) ? "ok" : "down"} />
                            </div>
                          ))
                        )}
                        <div className="mb-prop-label mb-prop-label-gap">Dependents</div>
                        {dependents(selectedNode.id).length === 0 ? (
                          <span className="hint">None</span>
                        ) : (
                          dependents(selectedNode.id).map((d) => (
                            <div className="mb-dep" key={d}>
                              <span className="mono">{d}</span>
                              <span className="mb-rel">depends</span>
                              <StatusDot tone={availabilityOf(d) ? "ok" : "bad"} label={availabilityOf(d) ? "ok" : "down"} />
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {propTab === "runtime" && (
                      <div className="mb-prop-section">
                        <dl className="mb-prop-list">
                          <div className="kv"><dt>Available at tick {focusTick}</dt><dd>{availabilityOf(selectedNode.id) ? "true" : "false"}</dd></div>
                          {selectedNode.kind === "component" && (
                            <>
                              <div className="kv"><dt>Sample age</dt><dd>{componentHealth(data.faulty, focusTick, selectedNode.id, selectedNode.maxAgeTicks ?? 0).age ?? "unknown"}</dd></div>
                              <div className="kv"><dt>Valid</dt><dd>{String(componentHealth(data.faulty, focusTick, selectedNode.id, selectedNode.maxAgeTicks ?? 0).valid)}</dd></div>
                            </>
                          )}
                          <div className="kv">
                            <dt>Mask bit {selectedNode.index}</dt>
                            <dd>
                              <Chip tone={availabilityOf(selectedNode.id) ? "success" : "danger"}>
                                {availabilityOf(selectedNode.id) ? "1" : "0"}
                              </Chip>
                            </dd>
                          </div>
                        </dl>
                        {generatedLine ? (
                          <>
                            <div className="mb-prop-label mb-prop-label-gap">Generated rule</div>
                            <div className="code"><pre>{generatedLine.trim()}</pre></div>
                          </>
                        ) : (
                          <p className="mb-note">
                            Components have no generated rule; their freshness check is emitted once in the evaluator loop.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </Panel>
            </div>
          </>
        ) : (
          <Panel>
            <EmptyState
              icon={<AlertTriangle size={15} />}
              title="Graph unavailable"
              body="The specification has validation errors. Fix them in the definition editor to rebuild the graph."
              action={
                <Button onClick={() => setTab("definition")}>Open definition</Button>
              }
            />
          </Panel>
        )
      ) : (
        <div className="mb-def-grid">
          <Panel
            className="mb-editor-panel"
            title="Definition"
            subtitle="YAML · safe loader with duplicate-key detection"
            actions={
              <>
                <select
                  className="select mb-template-select"
                  value=""
                  onFocus={loadTemplates}
                  onMouseDown={loadTemplates}
                  onChange={(e) => applyTemplate(e.target.value)}
                  disabled={client.mode !== "live"}
                  aria-label="Load robot template"
                  title={client.mode === "live" ? "Replace the editor contents with a built-in robot starter" : "Templates need the host API"}
                >
                  <option value="">Load robot template…</option>
                  {templates === null && <option disabled>Loading…</option>}
                  {templates?.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                <Button size="sm" onClick={resetYaml} icon={<RotateCcw size={12} />}>
                  Reset
                </Button>
                <Button size="sm" variant="primary" onClick={() => void validate()} disabled={compiling} icon={<RefreshCw size={12} className={compiling ? "spin" : ""} />}>
                  Validate &amp; compile
                </Button>
                <Button size="sm" onClick={() => void save()} disabled={saving || compiling || yaml === data.specYaml} icon={<Save size={12} />}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              </>
            }
          >
            <YamlEditor value={yaml} onChange={setYaml} minHeight={520} />
          </Panel>

          <Panel title="Diagnostics" subtitle={compileMs !== null ? `validated in ${compileMs} ms` : "not validated this session"} flush>
            <div className="mb-diags">
              {compile.diagnostics.length === 0 ? (
                <div className="mb-diag is-info">
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <div>
                    <div className="mb-diag-msg">No diagnostics</div>
                    <div className="mb-diag-path">schema, references and cycles all pass</div>
                  </div>
                </div>
              ) : (
                compile.diagnostics.map((d, i) => (
                  <div className={`mb-diag is-${d.severity}`} key={`${d.path}-${i}`}>
                    {d.severity === "error" ? <AlertTriangle size={13} aria-hidden="true" /> : <TriangleAlert size={13} aria-hidden="true" />}
                    <div>
                      <div className="mb-diag-msg">{d.message}</div>
                      <div className="mb-diag-path mono">{d.path}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="mb-def-foot">
              <div className="kv"><dt>Spec hash</dt><dd className="hash">{compile.specHash ?? "unresolved"}</dd></div>
              <div className="kv"><dt>Nodes</dt><dd>{graph?.nodes.length ?? 0}</dd></div>
              <div className="kv"><dt>Artifacts</dt><dd>{Object.keys(compile.artifacts).length}</dd></div>
            </div>
          </Panel>
          <div className="mb-def-wide">
            <QuickEditor yaml={yaml} onChange={setYaml} />
          </div>
        </div>
      )}

      {notice && <p className={`dbg-note ${notice.tone === "ok" ? "is-ok" : "is-bad"}`} role="status">{notice.text}</p>}

      <div className="mb-foot">
        <span className="hint">
          <GitBranch size={12} aria-hidden="true" /> Same graph powers generation, evaluation and explanation.
        </span>
        <span className="hint">
          <Activity size={12} aria-hidden="true" /> Availability shown at tick {focusTick} of run #{shortRunId(data.faulty.meta.runId)}.
        </span>
        {!compile.ok && (
          <Badge tone="bad" icon={<AlertTriangle size={11} />}>
            fix diagnostics before deploying
          </Badge>
        )}
      </div>
    </>
  );
}
