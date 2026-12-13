import { useRef } from "react";

export function YamlEditor({
  value,
  onChange,
  minHeight = 420,
  readOnly = false,
  label = "Machine specification YAML",
  onCursor,
}: {
  value: string;
  onChange: (value: string) => void;
  minHeight?: number;
  readOnly?: boolean;
  label?: string;
  onCursor?: (line: number, column: number) => void;
}) {
  const gutterRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const lines = value.split("\n");

  const reportCursor = () => {
    const el = areaRef.current;
    if (!el || !onCursor) return;
    const before = el.value.slice(0, el.selectionStart).split("\n");
    onCursor(before.length, before[before.length - 1].length + 1);
  };

  return (
    <div className="yaml-editor" style={{ minHeight }}>
      <div className="yaml-gutter" ref={gutterRef} aria-hidden="true">
        {lines.map((_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={areaRef}
        className="yaml-area"
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
        onClick={reportCursor}
        onKeyUp={reportCursor}
        onSelect={reportCursor}
        onScroll={() => {
          if (gutterRef.current && areaRef.current) {
            gutterRef.current.scrollTop = areaRef.current.scrollTop;
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab" && !readOnly) {
            e.preventDefault();
            const el = e.currentTarget;
            const start = el.selectionStart;
            const end = el.selectionEnd;
            const next = `${value.slice(0, start)}  ${value.slice(end)}`;
            onChange(next);
            requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = start + 2;
            });
          }
        }}
      />
    </div>
  );
}
