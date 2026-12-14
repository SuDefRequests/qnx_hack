import { lazy, Suspense, useMemo, useState } from "react";
import { CORE_ONTOLOGY, inferKnowledge } from "@aion/engine";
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
  TriangleAlert,
  Zap,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { CapabilityGraph } from "../components/CapabilityGraph";
import { KIND_COPY } from "../data/workspace";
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
  shortHash,
} from "../lib/run";

const TwinStage = lazy(() => import("../components/twin/TwinStage").then((m) => ({ default: m.TwinStage })));

type TabId = "graph" | "definition";
type PropTab = "properties" | "interfaces" | "ontology" | "runtime";

export function MachineBuilder() {
  const { data, yaml, setYaml, compile, compiling, compileMs, validate, resetYaml } = useWorkspace();
  const [tab, setTab] = useState<TabId>("graph");
  const [propTab, setPropTab] = useState<PropTab>("properties");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const graph = compile.graph;
  const spec = compile.spec;
  const focusTick = data.faulty.metrics.firstRevocationTick ?? 0;

  const defaultSelection = spec?.control.requires ?? spec?.capabilities[0]?.id ?? null;
  const selected = selectedId ?? defaultSelection;
  const selectedNode = graph?.nodes.find((n) => n.id === selected);
  const errors = compile.diagnostics.filter((d) => d.severity === "error");
  const isStale = !!compile.specHash && compile.specHash !== data.compile.specHash;

  // Deterministic ontology inference over the compiled knowledge graph (same code the compiler uses).
  const inference = useMemo(() => (graph && spec ? inferKnowledge(spec, graph, CORE_ONTOLOGY) : null), [graph, spec]);

  const statusOf = (nodeId: string): NodeStatus => {
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!node) return "neutral";
    const up = nodeAvailable(data.faulty, graph!, focusTick, nodeId);
    if (node.kind === "component") {
      // A fresh sample can still be unavailable through a relation (motor consumes drive_power).
      const h = componentHealth(data.faulty, focusTick, nodeId, node.maxAgeTicks ?? 0);
      return up ? "ok" : h.valid ? "warn" : "bad";
    }
    return up ? "ok" : "bad";
  };

  const dependents = (id: string) =>
    graph?.edges.filter((e) => e.source === id).map((e) => e.target) ?? [];
  const dependentEdges = (id: string) =>
    graph?.edges.filter((e) => e.source === id).map((e) => ({ id: e.target, relation: e.relation })) ?? [];
  const ruleOf = (id: string) => graph?.plan.find((r) => r.node === id);
  const prerequisites = (id: string) =>
    graph?.edges.filter((e) => e.target === id).map((e) => ({ id: e.source, relation: e.relation })) ?? [];

  const availabilityOf = (id: string): boolean => (graph ? nodeAvailable(data.faulty, graph, focusTick, id) : false);

  const generatedLine =
    selectedNode && compile.artifacts["capabilities.hpp"]
      ? compile.artifacts["capabilities.hpp"]
          .split("\n")
          .find((line) => new RegExp(`^\\s*ok\\[${selectedNode.id.toUpperCase()}\\]\\s+=\\s`).test(line))
      : null;

  const propTabs = selectedNode
    ? [
        { id: "properties" as const, label: "Properties" },
        { id: "interfaces" as const, label: "Interfaces" },
        { id: "ontology" as const, label: "Ontology" },
        { id: "runtime" as const, label: "Runtime" },
      ]
    : [];

  return (
    <>
      <PageHeader
        title="Machine Builder"
        description="Model the robot as a knowledge graph of typed components, resources and capabilities in the aion-core ontology, then let the MORPHEUS compiler turn it into an executable policy."
      />

      <section className="mb-hero" aria-label="Machine model summary">
        <div className="mb-hero-main">
          <div className="mb-hero-title-row">
            <span className="mb-hero-icon" aria-hidden="true">
              <Boxes size={20} />
            </span>
            <div>
              <h2 className="mb-hero-name">{spec?.machine ?? data.machine.id}</h2>
              <p className="mb-hero-desc">
                {KIND_COPY[data.machine.kind].robot} knowledge graph · aion-core ontology · compiled into a native capability policy.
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
            {graph && (
              <Chip tone="neutral" icon={<Network size={12} />} title={`ontology ${graph.ontology.ref} version ${graph.ontology.version}`}>
                {graph.ontology.ref}
              </Chip>
            )}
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
        <div className="mb-hero-art">
          <Suspense fallback={<div className="twin3d twin3d-loading mb-hero-twin" />}>
            <TwinStage
              machine={data.machine}
              xMm={0}
              vMmS={0}
              ok={{}}
              status="nominal"
              follow={false}
              showScan={false}
              compact
              className="mb-hero-twin"
              ariaLabel={`3D model of ${data.machine.name} at the start of its mission`}
            />
          </Suspense>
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
            {compiling ? "Validating…" : "Validate graph"}
          </Button>
        </div>
      </section>

      {tab === "graph" ? (
        graph && spec ? (
          <>
            <div className="mb-grid">
              <Panel className="mb-rail" title="Model" subtitle={`${graph.nodes.length} nodes`} flush>
                <div className="mb-list-group">
                  <div className="mb-list-label">Components <span className="tnum">{spec.components.length}</span></div>
                  {graph.componentOrder.map((id) => {
                    const node = graph.nodes.find((n) => n.id === id)!;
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
                        <span className="mb-list-meta">{node.classes[0]}</span>
                      </button>
                    );
                  })}
                </div>
                {graph.resourceOrder.length > 0 && (
                  <div className="mb-list-group">
                    <div className="mb-list-label">Resources <span className="tnum">{graph.resourceOrder.length}</span></div>
                    {graph.resourceOrder.map((id) => {
                      const node = graph.nodes.find((n) => n.id === id)!;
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
                          <span className="mb-list-meta">{node.classes[0]}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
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
                  subtitle="Arrows point prerequisite → dependent; non-default ontology relations are labelled. The control gate sits on top."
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
                  />
                </Panel>
                <div className="mb-summary">
                  <span><b className="tnum">{spec.components.length}</b> components</span>
                  <span><b className="tnum">{graph.resourceOrder.length}</b> resources</span>
                  <span><b className="tnum">{spec.capabilities.length}</b> capabilities</span>
                  <span><b className="tnum">{graph.edges.length}</b> relations</span>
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
                    body="Pick a component, resource or capability in the graph to inspect its class, relations, inferred impact and runtime evidence."
                  />
                ) : (
                  <div className="mb-props-body">
                    <div className="mb-prop-head">
                      <span className={`mb-prop-icon ${selectedNode.kind}`}>
                        {selectedNode.kind === "component" ? <Network size={14} /> : selectedNode.kind === "resource" ? <Zap size={14} /> : <FileCode2 size={14} />}
                      </span>
                      <div>
                        <div className="mb-prop-title">{selectedNode.id}</div>
                        <div className="mb-prop-sub">
                          {selectedNode.kind === "component"
                            ? `${selectedNode.classes[0]} · ${selectedNode.componentKind} component`
                            : selectedNode.kind === "resource"
                              ? `${selectedNode.classes[0]} · shared resource`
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
                        <div className="kv"><dt>Class</dt><dd className="mono">{selectedNode.classes.join(" ⊂ ")}</dd></div>
                        {selectedNode.kind === "component" && (
                          <div className="kv"><dt>Max age</dt><dd>{selectedNode.maxAgeTicks} ticks</dd></div>
                        )}
                        <div className="kv">
                          <dt>Rule</dt>
                          <dd className="mono">
                            {[
                              ...(ruleOf(selectedNode.id)?.observed ? ["fresh sample"] : []),
                              ...(ruleOf(selectedNode.id)?.groups ?? []).map(
                                (g) => `${g.property}: ${g.inputs.join(g.combine === "all" ? " && " : " || ")}`,
                              ),
                            ].join(" ; ") || "always available"}
                          </dd>
                        </div>
                        <div className="kv"><dt>Feeds</dt><dd>{dependents(selectedNode.id).join(", ") || "nothing"}</dd></div>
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
                          dependentEdges(selectedNode.id).map((d) => (
                            <div className="mb-dep" key={`${d.id}-${d.relation}`}>
                              <span className="mono">{d.id}</span>
                              <span className="mb-rel">{d.relation}</span>
                              <StatusDot tone={availabilityOf(d.id) ? "ok" : "bad"} label={availabilityOf(d.id) ? "ok" : "down"} />
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {propTab === "ontology" && inference && (
                      <div className="mb-prop-section">
                        <div className="mb-prop-label">Asserted relations</div>
                        {inference.triples.filter((t) => !t.inferred && (t.s === selectedNode.id || t.o === selectedNode.id)).length === 0 ? (
                          <span className="hint">None</span>
                        ) : (
                          inference.triples
                            .filter((t) => !t.inferred && (t.s === selectedNode.id || t.o === selectedNode.id))
                            .map((t) => (
                              <div className="mb-dep" key={`a-${t.s}-${t.p}-${t.o}`}>
                                <span className="mono">{t.s}</span>
                                <span className="mb-rel">{t.p}</span>
                                <span className="mono">{t.o}</span>
                              </div>
                            ))
                        )}
                        {inference.triples.some((t) => t.inferred && t.s === selectedNode.id) && (
                          <>
                            <div className="mb-prop-label mb-prop-label-gap">Inferred (inverse properties)</div>
                            {inference.triples
                              .filter((t) => t.inferred && t.s === selectedNode.id)
                              .map((t) => (
                                <div className="mb-dep" key={`i-${t.s}-${t.p}-${t.o}`}>
                                  <span className="mono">{t.s}</span>
                                  <span className="mb-rel">{t.p}</span>
                                  <span className="mono">{t.o}</span>
                                </div>
                              ))}
                          </>
                        )}
                        <dl className="mb-prop-list mb-prop-label-gap">
                          <div className="kv"><dt>Depends on</dt><dd>{(inference.upstream[selectedNode.id] ?? []).join(", ") || "nothing"}</dd></div>
                          <div className="kv"><dt>Loss can affect</dt><dd>{(inference.downstream[selectedNode.id] ?? []).join(", ") || "nothing"}</dd></div>
                        </dl>
                        {selectedNode.kind === "component" && (() => {
                          const impact = inference.singleFailures.find((f) => f.component === selectedNode.id);
                          const modes = inference.detection.filter((d) => d.component === selectedNode.id);
                          return (
                            <>
                              {impact && (
                                <>
                                  <div className="mb-prop-label mb-prop-label-gap">If {selectedNode.id} alone fails</div>
                                  <dl className="mb-prop-list">
                                    <div className="kv"><dt>Lost</dt><dd>{impact.lost.join(", ")}</dd></div>
                                    <div className="kv">
                                      <dt>Command</dt>
                                      <dd>
                                        <Chip tone={impact.action === "nominal" ? "success" : impact.targetMmS === 0 ? "danger" : "warning"}>
                                          {impact.action} · {impact.targetMmS} mm/s
                                        </Chip>
                                      </dd>
                                    </div>
                                  </dl>
                                </>
                              )}
                              <div className="mb-prop-label mb-prop-label-gap">Failure modes (from class {selectedNode.classes[0]})</div>
                              {modes.map((d) => (
                                <div className="mb-dep" key={d.failureMode}>
                                  <span className="mono">{d.failureMode}</span>
                                  <span className="mb-rel">{d.effect}</span>
                                  <span className="mono-sm">detected after {d.detectionTicks} tick{d.detectionTicks === 1 ? "" : "s"}</span>
                                </div>
                              ))}
                            </>
                          );
                        })()}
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
                            No generated rule found for this node in capabilities.hpp; validate the graph to regenerate it.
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
                <Button size="sm" onClick={resetYaml} icon={<RotateCcw size={12} />}>
                  Reset
                </Button>
                <Button size="sm" variant="primary" onClick={() => void validate()} disabled={compiling} icon={<RefreshCw size={12} className={compiling ? "spin" : ""} />}>
                  Validate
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
                    <div className="mb-diag-path">ontology classes, relation domains, shapes and cycles all pass</div>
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
        </div>
      )}

      <div className="mb-foot">
        <span className="hint">
          <GitBranch size={12} aria-hidden="true" /> Same graph powers generation, evaluation and explanation.
        </span>
        <span className="hint">
          <Activity size={12} aria-hidden="true" /> Availability shown at tick {focusTick} of run {data.faulty.meta.runId}.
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
