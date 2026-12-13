import type { ButtonHTMLAttributes, ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "info" | "neutral" | "accent";
export type ChipTone = Tone | "success" | "warning" | "danger";

/* ============================================================
   Button
   ============================================================ */

type ButtonVariant = "primary" | "secondary" | "ghost" | "icon";
type ButtonSize = "md" | "sm";

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  children,
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}) {
  const variantClass =
    variant === "primary"
      ? "btn-primary"
      : variant === "ghost"
        ? "btn-ghost"
        : variant === "icon"
          ? "btn-icon"
          : "";
  return (
    <button
      type={type}
      className={`btn ${variantClass} ${size === "sm" ? "btn-sm" : ""} ${className}`.trim()}
      {...rest}
    >
      {icon && <span className="btn-icon" aria-hidden="true">{icon}</span>}
      {children}
    </button>
  );
}

/* ============================================================
   Badge / Chip
   ============================================================ */

export function Badge({
  tone = "neutral",
  children,
  icon,
  title,
}: {
  tone?: ChipTone;
  children: ReactNode;
  icon?: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {icon && <span className="badge-icon" aria-hidden="true">{icon}</span>}
      {children}
    </span>
  );
}

export const Chip = Badge;

/* ============================================================
   Panel
   ============================================================ */

export function Panel({
  title,
  meta,
  subtitle,
  actions,
  children,
  className = "",
  bodyClassName = "",
  flush = false,
  id,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  flush?: boolean;
  id?: string;
}) {
  const sub = subtitle ?? meta;
  return (
    <section className={`panel ${className}`.trim()} id={id}>
      {(title || actions) && (
        <header className="panel-head">
          <div className="panel-title-wrap">
            {title && <h2 className="panel-title">{title}</h2>}
            {sub && <div className="panel-meta">{sub}</div>}
          </div>
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      <div className={flush ? "panel-body panel-body-flush" : "panel-body"}>
        {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
      </div>
    </section>
  );
}

/* ============================================================
   PageHeader
   ============================================================ */

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-heading">
        <h1>{title}</h1>
        {description && <p className="page-desc">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/* ============================================================
   Inline status
   ============================================================ */

const TONE_ICON: Record<string, ReactNode> = {
  ok: <CheckIcon />,
  success: <CheckIcon />,
  accent: <CheckIcon />,
  warn: <WarnIcon />,
  warning: <WarnIcon />,
  bad: <XIcon />,
  danger: <XIcon />,
  info: <InfoIcon />,
  neutral: <DotIcon />,
};

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
      <path d="m8.4 12.3 2.4 2.4 4.8-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function WarnIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 4 21 19H3L12 4Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M12 10v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" />
    </svg>
  );
}
function XIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
      <path d="m9 9 6 6m0-6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
function InfoIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 11v5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="8" r="1.1" fill="currentColor" />
    </svg>
  );
}
function DotIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function StatusDot({ tone, label }: { tone: ChipTone; label: string }) {
  return (
    <span className={`status status-${tone}`}>
      <span className="status-icon" aria-hidden="true">{TONE_ICON[tone]}</span>
      {label && <span>{label}</span>}
    </span>
  );
}

/* ============================================================
   Metric
   ============================================================ */

export function Metric({
  label,
  value,
  unit,
  hint,
  tone = "neutral",
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  tone?: ChipTone;
}) {
  return (
    <div className={`metric metric-${tone}`}>
      <div className="metric-label">{label}</div>
      <div className="metric-value tnum">
        {value}
        {unit && <span className="metric-unit">{unit}</span>}
      </div>
      {hint && <div className="metric-hint">{hint}</div>}
    </div>
  );
}

/* ============================================================
   Key / value
   ============================================================ */

export function KeyValue({ label, children, stack = false }: { label: ReactNode; children: ReactNode; stack?: boolean }) {
  return (
    <div className={stack ? "kv kv-stack" : "kv"}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/* ============================================================
   Tabs
   ============================================================ */

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  items: { id: T; label: ReactNode; count?: number }[];
  label: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.id}
          role="tab"
          aria-selected={value === item.id}
          className={`tab ${value === item.id ? "is-active" : ""}`}
          onClick={() => onChange(item.id)}
          type="button"
        >
          {item.label}
          {item.count !== undefined && <span className="tab-count tnum">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ============================================================
   Segmented control
   ============================================================ */

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { id: T; label: string }[];
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className={value === o.id ? "is-active" : ""}
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ============================================================
   Empty state
   ============================================================ */

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon?: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon" aria-hidden="true">{icon}</div>}
      <h3>{title}</h3>
      <p>{body}</p>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/* ============================================================
   Table
   ============================================================ */

export interface Column<T> {
  key: string;
  header: ReactNode;
  align?: "left" | "right";
  render: (row: T) => ReactNode;
  className?: string;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
  className = "",
  selectedKey,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  className?: string;
  selectedKey?: string;
}) {
  if (rows.length === 0 && empty) {
    return <div className="table-empty">{empty}</div>;
  }
  return (
    <div className="table-wrap">
      <table className={`table ${className}`.trim()}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === "right" ? "num" : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={[
                onRowClick ? "is-clickable" : "",
                selectedKey !== undefined && rowKey(row) === selectedKey ? "is-selected" : "",
              ]
                .join(" ")
                .trim()}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={
                onRowClick
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onRowClick(row);
                      }
                    }
                  : undefined
              }
            >
              {columns.map((c) => (
                <td key={c.key} className={`${c.align === "right" ? "num" : ""} ${c.className ?? ""}`.trim()}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
