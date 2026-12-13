import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import type { RobotTemplate } from "../api/client";
import { Button } from "./ui";
import { YamlEditor } from "./YamlEditor";

/**
 * New workspace: pick a built-in robot starter (served by the host), edit its
 * Machine DSL, then create. The host validates and compiles the YAML, makes the
 * workspace active and records one SIMULATED baseline run.
 */
export function WorkspaceModal({ onClose }: { onClose: () => void }) {
  const { client, createWorkspace } = useWorkspace();
  const [templates, setTemplates] = useState<RobotTemplate[] | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [yaml, setYaml] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    client
      .listTemplates()
      .then((list) => {
        if (cancelled) return;
        setTemplates(list);
        if (list[0]) pick(list[0]);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    nameRef.current?.focus();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  function pick(t: RobotTemplate) {
    setTemplateId(t.id);
    setYaml(t.yaml);
    setName((prev) => (prev.trim() === "" || templates?.some((x) => x.name === prev) ? t.name : prev));
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const fromTemplate = templates?.find((t) => t.id === templateId);
      // A template id is only recorded when its YAML was used unchanged.
      await createWorkspace(name.trim(), fromTemplate && fromTemplate.yaml === yaml ? fromTemplate.id : null, yaml);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ws-modal-title">
        <div className="modal-head">
          <h2 id="ws-modal-title">New workspace</h2>
          <button className="icon-btn" type="button" aria-label="Close" onClick={onClose} disabled={busy}>
            <X size={16} />
          </button>
        </div>
        <p className="modal-sub">
          Each workspace has its own machine specification, generated C++, runs and comparisons. Creating one makes it
          active, compiles it and records a simulated no-fault baseline.
        </p>

        <div className="field">
          <label htmlFor="ws-name">Name</label>
          <input
            id="ws-name"
            ref={nameRef}
            className="input"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Aisle 4 picker"
          />
        </div>

        <div className="field">
          <span className="field-label">Start from</span>
          {templates === null && !error && <span className="field-hint">Loading robot templates…</span>}
          <div className="ws-templates" role="radiogroup" aria-label="Robot template">
            {templates?.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={templateId === t.id}
                className={`ws-template ${templateId === t.id ? "is-active" : ""}`}
                onClick={() => pick(t)}
              >
                <span className="ws-template-name">{t.name}</span>
                <span className="ws-template-desc">{t.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">Initial Machine DSL (YAML, editable)</span>
          <YamlEditor value={yaml} onChange={setYaml} minHeight={240} label="Initial machine specification YAML" />
        </div>

        {error && (
          <p className="modal-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !name.trim() || !yaml.trim()}>
            {busy ? "Creating and compiling…" : "Create & compile workspace"}
          </Button>
        </div>
      </div>
    </div>
  );
}
