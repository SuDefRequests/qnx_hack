import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  Download,
  FileCode2,
  FileJson,
  FileTerminal,
  Hammer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UploadCloud,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { YamlEditor } from "../components/YamlEditor";
import {
  Button,
  Chip,
  DataTable,
  PageHeader,
  Panel,
  StatusDot,
  Tabs,
} from "../components/ui";
import type { Column } from "../components/ui";
import { shortHash } from "../lib/run";

const ARTIFACT_TYPES: Record<string, { label: string; icon: typeof FileCode2 }> = {
  "capabilities.hpp": { label: "C++ header", icon: FileCode2 },
  "graph.json": { label: "JSON graph", icon: FileJson },
  "manifest.json": { label: "JSON manifest", icon: FileJson },
  "generated_tests.cpp": { label: "C++ tests", icon: FileTerminal },
};

interface ArtifactRow {
  name: string;
  type: string;
  size: number;
}

const encoder = new TextEncoder();
const byteLength = (s: string) => encoder.encode(s).length;
const formatBytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

type SpecTab = "yaml" | "json";

export function Compiler() {
  const { data, client, refreshRuntime, yaml, setYaml, compile, compiling, compileMs, validate, resetYaml } = useWorkspace();
  const hostMode = client.mode === "live";
  const runtime = data.runtime;
  const pipeline = runtime.pipeline;
  const [action, setAction] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<{ ok: boolean; text: string } | null>(null);

  const runAction = async (name: string, fn: () => Promise<{ ok: boolean; text: string }>) => {
    setAction(name);
    setActionResult(null);
    try {
      setActionResult(await fn());
    } catch (err) {
      setActionResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setAction(null);
      void refreshRuntime();
    }
  };
  const lastLine = (log: string) => log.trim().split("\n").slice(-3).join(" · ");
  const buildCurrent = !!runtime.latestBuild && runtime.latestBuild.specHash === compile.specHash;
  const hostCheckCurrent = !!runtime.latestHostCheck && runtime.latestHostCheck.specHash === compile.specHash;
  const [artifact, setArtifact] = useState<string>("capabilities.hpp");
  const [specTab, setSpecTab] = useState<SpecTab>("yaml");
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [copied, setCopied] = useState<string | null>(null);

  const artifacts = compile.artifacts;
  const spec = compile.spec;
  const graph = compile.graph;
  const diagnostics = compile.diagnostics;
  const errors = diagnostics.filter((d) => d.severity === "error");
  const generated = !!compile.specHash;
  const deployed = data.runtime.specHash;
  const activeSpecTab: SpecTab = specTab === "json" && !spec ? "yaml" : specTab;

  const rows: ArtifactRow[] = useMemo(
    () =>
      Object.keys(ARTIFACT_TYPES)
        .filter((name) => artifacts[name] !== undefined)
        .map((name) => ({
          name,
          type: ARTIFACT_TYPES[name].label,
          size: byteLength(artifacts[name]),
        })),
    [artifacts],
  );

  useEffect(() => {
    if (rows.length > 0 && !rows.some((r) => r.name === artifact)) setArtifact(rows[0].name);
  }, [rows, artifact]);

  const checks = useMemo(() => {
    const has = (re: RegExp) => diagnostics.find((d) => re.test(d.message) || re.test(d.path));
    return [
      { id: "yaml", label: "YAML syntax and duplicate keys", hit: has(/^YAML/) },
      { id: "schema", label: "Schema, field types and ranges", hit: has(/unknown field|must be|required|identifier/) },
      { id: "refs", label: "Dependency references", hit: has(/unknown dependency|cannot depend on itself/) },
      { id: "cycles", label: "Cycle detection", hit: has(/cycle/) },
      { id: "control", label: "Control policy", hit: has(/^control/) },
    ].map((c) => ({ ...c, ok: !c.hit, detail: c.hit?.message }));
  }, [diagnostics]);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  };

  const download = (name: string, content: string) => {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const artifactColumns: Column<ArtifactRow>[] = [
    {
      key: "name",
      header: "Artifact",
      render: (r) => (
        <span className="cmp-artifact-name">
          {r.name}
        </span>
      ),
    },
    { key: "type", header: "Type", render: (r) => r.type },
    { key: "size", header: "Size", align: "right", render: (r) => formatBytes(r.size) },
  ];

  const activeArtifact = artifacts[artifact];

  return (
    <>
      <PageHeader
        title="Compiler"
        description="Convert the machine definition into executable runtime artifacts. Generation is real; building and deploying stay on a trusted QNX host."
      />

      <section className="cmp-hero" aria-label="Compiler summary">
        <div className="cmp-hero-main">
          <span className="cmp-hero-icon" aria-hidden="true">
            <Code2 size={20} />
          </span>
          <div>
            <div className="cmp-hero-name">{spec?.machine ?? "machine"}</div>
            <div className="cmp-hero-desc">
              {hostMode
                ? "Generated on the AION host · q++ build and deployment run through the host's fixed QNX workflow."
                : "Generation only · q++ build and deployment require a QNX host."}
            </div>
          </div>
        </div>
        <div className="cmp-hero-chips">
          <Chip tone={generated ? "success" : "neutral"} icon={<ShieldCheck size={12} />}>
            {generated ? `generated ${shortHash(compile.specHash)}` : "not generated"}
          </Chip>
          {hostMode && (
            <Chip tone={buildCurrent && runtime.latestBuild?.status === "SUCCEEDED" ? "success" : "neutral"} icon={<Hammer size={12} />}>
              {buildCurrent && runtime.latestBuild?.status === "SUCCEEDED" ? `built ${runtime.latestBuild.buildId}` : "not built"}
            </Chip>
          )}
          <Chip tone={deployed ? "success" : "neutral"}>
            {deployed ? `deployed ${shortHash(deployed)}` : "deployed none"}
          </Chip>
        </div>
        <Button variant="primary" onClick={() => void validate()} disabled={compiling} icon={<RefreshCw size={13} className={compiling ? "spin" : ""} />}>
          {compiling ? "Generating…" : "Validate & generate"}
        </Button>
      </section>

      <div className="cmp-grid">
        <Panel
          className="cmp-editor"
          title="Machine Specification"
          subtitle={`${spec?.machine ?? "machine"} · Machine DSL`}
          actions={
            <Button size="sm" onClick={resetYaml} icon={<RotateCcw size={12} />}>
              Reset
            </Button>
          }
        >
          <Tabs
            value={activeSpecTab}
            onChange={setSpecTab}
            label="Specification format"
            items={[
              { id: "yaml", label: "YAML" },
              ...(spec ? [{ id: "json" as SpecTab, label: "JSON" }] : []),
            ]}
          />
          <div className="cmp-editor-body">
            {activeSpecTab === "yaml" ? (
              <YamlEditor value={yaml} onChange={setYaml} minHeight={540} onCursor={(line, col) => setCursor({ line, col })} />
            ) : (
              <div className="code cmp-json">
                <pre>{JSON.stringify(spec, null, 2)}</pre>
              </div>
            )}
          </div>
          <div className="cmp-statusbar">
            {activeSpecTab === "yaml" ? (
              <span className="mono-sm">Ln {cursor.line}, Col {cursor.col}</span>
            ) : (
              <span className="mono-sm">read-only</span>
            )}
            <span className="mono-sm">Spaces: 2</span>
            <span className="mono-sm">UTF-8</span>
            <span className="mono-sm">{formatBytes(byteLength(yaml))}</span>
            <span className="spacer" />
            {compileMs !== null && <span className="mono-sm">{compileMs} ms</span>}
            <StatusDot tone={compile.ok ? "ok" : "bad"} label={compile.ok ? "Valid" : "Invalid"} />
          </div>
        </Panel>

        <div className="cmp-col">
          <Panel
            title="Validation Results"
            subtitle="Checks derived from the compiler diagnostics"
            actions={<Chip tone={compile.ok ? "success" : "danger"}>{compile.ok ? "passed" : "failed"}</Chip>}
          >
            <ul className="cmp-checks">
              {checks.map((c) => (
                <li key={c.id} className={c.ok ? "is-ok" : "is-bad"}>
                  <span className="cmp-check-icon" aria-hidden="true">
                    {c.ok ? <Check size={12} /> : <AlertTriangle size={12} />}
                  </span>
                  <span className="cmp-check-label">{c.label}</span>
                  <span className="cmp-check-detail">{c.ok ? "passed" : c.detail}</span>
                </li>
              ))}
            </ul>
            {errors.length > 0 && (
              <div className="cmp-errors">
                {errors.slice(0, 4).map((d, i) => (
                  <div className="mb-diag is-error" key={`${d.path}-${i}`}>
                    <AlertTriangle size={13} aria-hidden="true" />
                    <div>
                      <div className="mb-diag-msg">{d.message}</div>
                      <div className="mb-diag-path mono">{d.path}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Pipeline" subtitle={hostMode ? "Generated ≠ compiled ≠ deployed ≠ connected" : "Only generation runs in the browser"}>
            <ol className="pipeline">
              <li className="pipe-step is-done">
                <span className="pipe-icon"><Check size={12} /></span>
                <div>
                  <div className="pipe-title">Parse, validate, resolve</div>
                  <div className="pipe-note">Schema, references and cycles checked {hostMode ? "by the host compiler" : "in the browser"}.</div>
                </div>
              </li>
              <li className={`pipe-step ${compile.ok ? "is-done" : "is-blocked"}`}>
                <span className="pipe-icon">{compile.ok ? <Check size={12} /> : <AlertTriangle size={12} />}</span>
                <div>
                  <div className="pipe-title">Emit artifacts</div>
                  <div className="pipe-note">
                    {compile.ok
                      ? "capabilities.hpp, graph.json, manifest.json, generated_tests.cpp."
                      : "Waiting for a valid specification."}
                  </div>
                </div>
              </li>
              <li className={`pipe-step ${hostMode && pipeline?.compiled === "done" ? "is-done" : "is-blocked"}`}>
                <span className="pipe-icon">{hostMode && pipeline?.compiled === "done" ? <Check size={12} /> : <Hammer size={12} />}</span>
                <div>
                  <div className="pipe-title">Build with q++</div>
                  {hostMode ? (
                    <>
                      <div className="pipe-note">
                        {buildCurrent && runtime.latestBuild
                          ? `${runtime.latestBuild.status}: ${runtime.latestBuild.summary ?? ""}`
                          : runtime.toolchainReason ?? "Not built for this specification yet."}
                      </div>
                      {hostCheckCurrent && runtime.latestHostCheck && (
                        <div className="pipe-note">Host compiler check (not a QNX binary): {runtime.latestHostCheck.summary}</div>
                      )}
                      <div className="pipe-actions">
                        <Button size="sm" disabled={!compile.ok || action !== null} onClick={() => void runAction("build", async () => {
                          const r = await client.build("qnx");
                          return { ok: r.ok, text: `${r.status}: ${r.summary}` };
                        })}>{action === "build" ? "Building…" : "Build (q++)"}</Button>
                        <Button size="sm" disabled={!compile.ok || action !== null} onClick={() => void runAction("check", async () => {
                          const r = await client.build("host_check");
                          return { ok: r.ok, text: `${r.status}: ${r.summary}` };
                        })}>{action === "check" ? "Checking…" : "Host check"}</Button>
                      </div>
                    </>
                  ) : (
                    <div className="pipe-note">Requires a QNX host with SDP 8.0.</div>
                  )}
                  <code className="pipe-cmd">q++ -Vgcc_ntox86_64 -std=c++17 -Igenerated -Iruntime/include runtime/supervisor.cpp -o build/aion_supervisor</code>
                </div>
              </li>
              <li className={`pipe-step ${hostMode && pipeline?.deployed === "done" && pipeline.connected === "done" ? "is-done" : "is-blocked"}`}>
                <span className="pipe-icon">{hostMode && pipeline?.connected === "done" ? <Check size={12} /> : <UploadCloud size={12} />}</span>
                <div>
                  <div className="pipe-title">Deploy to guest</div>
                  {hostMode ? (
                    <>
                      <div className="pipe-note">
                        {pipeline?.connected === "done"
                          ? `HELLO verified: ${runtime.guestEndpoint ?? "guest"} runs build ${runtime.buildId} with this spec.`
                          : pipeline?.connected === "mismatch"
                            ? `Guest runs spec ${shortHash(runtime.specHash)}, not the current ${shortHash(compile.specHash)}. Rebuild and redeploy.`
                            : runtime.lastError ?? "Not deployed."}
                      </div>
                      <div className="pipe-actions">
                        <Button size="sm" disabled={pipeline?.compiled !== "done" || action !== null} onClick={() => void runAction("deploy", async () => {
                          const r = await client.deploy("deploy");
                          return { ok: r.ok, text: `${r.status ?? (r.ok ? "SUCCEEDED" : "FAILED")}: ${lastLine(r.log)}` };
                        })}>{action === "deploy" ? "Deploying…" : "Deploy & start"}</Button>
                        <Button size="sm" disabled={action !== null} onClick={() => void runAction("connect", async () => {
                          const r = await client.connectRuntime();
                          return { ok: r.connected, text: r.connected ? `HELLO ok · build ${r.buildId}` : r.lastError ?? "not connected" };
                        })}>{action === "connect" ? "Connecting…" : "Connect"}</Button>
                      </div>
                    </>
                  ) : (
                    <div className="pipe-note">Requires a connected QNX 8.0 target. The workbench never deploys from the UI.</div>
                  )}
                </div>
              </li>
              {actionResult && (
                <li className={`pipe-step ${actionResult.ok ? "is-done" : "is-blocked"}`} role="status">
                  <span className="pipe-icon">{actionResult.ok ? <Check size={12} /> : <AlertTriangle size={12} />}</span>
                  <div className="pipe-note">{actionResult.text}</div>
                </li>
              )}
            </ol>
          </Panel>

        </div>

        <div className="cmp-col cmp-col-artifacts">
          <Panel
            className="cmp-artifacts"
            title="Generated Artifacts"
            subtitle="Type and size computed from the generated text"
            actions={
              activeArtifact ? (
                <>
                  <Button size="sm" onClick={() => void copy(activeArtifact, artifact)} icon={copied === artifact ? <Check size={12} /> : <ClipboardCopy size={12} />}>
                    Copy
                  </Button>
                  <Button size="sm" onClick={() => download(artifact, activeArtifact)} icon={<Download size={12} />}>
                    Download
                  </Button>
                </>
              ) : undefined
            }
            flush
          >
            {rows.length === 0 ? (
              <div className="cmp-no-artifacts hint">No artifacts until the specification validates.</div>
            ) : (
              <>
                <DataTable
                  columns={artifactColumns}
                  rows={rows}
                  rowKey={(r) => r.name}
                  onRowClick={(r) => setArtifact(r.name)}
                  selectedKey={artifact}
                />
                <div className="cmp-artifact-preview">
                  <div className="cmp-artifact-head">
                    <FileCode2 size={12} aria-hidden="true" />
                    <span className="mono">{artifact}</span>
                    <span className="spacer" />
                    <span className="hint">{formatBytes(byteLength(activeArtifact ?? ""))}</span>
                  </div>
                  <div className="code cmp-code">
                    <pre>{activeArtifact}</pre>
                  </div>
                </div>
              </>
            )}
          </Panel>
        </div>
      </div>

      <div className="cmp-strip">
        <div className="cmp-strip-item"><span className="cmp-strip-value tnum">{spec?.components.length ?? 0}</span><span className="cmp-strip-label">components</span></div>
        <div className="cmp-strip-item"><span className="cmp-strip-value tnum">{spec?.capabilities.length ?? 0}</span><span className="cmp-strip-label">capabilities</span></div>
        <div className="cmp-strip-item"><span className="cmp-strip-value tnum">{graph?.edges.length ?? 0}</span><span className="cmp-strip-label">dependencies</span></div>
        <div className="cmp-strip-item"><span className="cmp-strip-value tnum">{graph?.nodes.length ?? 0}</span><span className="cmp-strip-label">nodes</span></div>
        <div className="cmp-strip-item"><span className="cmp-strip-value tnum">{rows.length}</span><span className="cmp-strip-label">artifacts</span></div>
        <div className="cmp-strip-item cmp-strip-hash"><span className="cmp-strip-label">spec hash</span><span className="hash">{compile.specHash ?? "unresolved"}</span></div>
      </div>

      <div className="cmp-foot hint">
        <Code2 size={12} aria-hidden="true" /> The compiler never executes user text. Generated code is reported as generated until q++ exits successfully.
        <span className="spacer" />
        <CheckCircle2 size={12} aria-hidden="true" /> The spec hash is embedded in the guest HELLO response.
      </div>
    </>
  );
}
