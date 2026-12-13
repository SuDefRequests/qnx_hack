import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { WorkspaceData } from "../data/workspace";
import type { CompileResult } from "../engine/spec";
import { createAionClient } from "../api/client";
import type { AionClient } from "../api/client";

interface WorkspaceContextValue {
  data: WorkspaceData;
  client: AionClient;
  yaml: string;
  setYaml: (value: string) => void;
  compile: CompileResult;
  compiling: boolean;
  compileMs: number | null;
  validate: () => Promise<void>;
  resetYaml: () => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ data, children }: { data: WorkspaceData; children: ReactNode }) {
  const [yaml, setYaml] = useState(data.specYaml);
  const [compile, setCompile] = useState<CompileResult>(data.compile);
  const [compiling, setCompiling] = useState(false);
  const [compileMs, setCompileMs] = useState<number | null>(null);
  const client = useMemo(() => createAionClient(data), [data]);

  const validate = useCallback(async () => {
    setCompiling(true);
    const t0 = performance.now();
    try {
      const result = await client.compile(yaml);
      setCompile(result);
      setCompileMs(Math.round((performance.now() - t0) * 10) / 10);
    } catch (err) {
      setCompile({
        ok: false,
        diagnostics: [
          {
            severity: "error",
            path: "$",
            message: err instanceof Error ? err.message : String(err),
          },
        ],
        artifacts: {},
      });
    } finally {
      setCompiling(false);
    }
  }, [yaml, client]);

  const resetYaml = useCallback(() => {
    setYaml(data.specYaml);
    setCompile(data.compile);
    setCompileMs(null);
  }, [data]);

  const value = useMemo(
    () => ({ data, client, yaml, setYaml, compile, compiling, compileMs, validate, resetYaml }),
    [data, client, yaml, compile, compiling, compileMs, validate, resetYaml],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}
