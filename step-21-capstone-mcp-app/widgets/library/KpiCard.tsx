// One headline number, and what to compare it with.
import type { ReactNode } from "react";

export function KpiCard({ title, value, note }: { title: string; value: string; note?: ReactNode }) {
  return (
    <div className="kpi">
      <dt className="muted">{title}</dt>
      <dd>
        <strong>{value}</strong>
        {note && <span className="muted">{note}</span>}
      </dd>
    </div>
  );
}

/** Cards side by side, as many as fit. */
export function KpiRow({ children }: { children: ReactNode }) {
  return <dl className="kpis">{children}</dl>;
}
