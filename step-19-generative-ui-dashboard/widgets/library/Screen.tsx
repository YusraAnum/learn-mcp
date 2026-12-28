// The frame around the parts of a screen: its heading, and what it says while
// there is nothing to show yet.
import type { ReactNode } from "react";

export function Screen({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <main className="widget">
      <h1>{title}</h1>
      {note && <p className="note muted">{note}</p>}
      {children}
    </main>
  );
}

/** Instead of a screen: loading (a status), a problem (an alert) or nothing to show. */
export function Message({ kind = "empty", children }: { kind?: "loading" | "error" | "empty"; children: ReactNode }) {
  if (kind === "error") return <p className="widget error" role="alert">{children}</p>;
  if (kind === "loading") return <p className="widget muted" role="status">{children}</p>;
  return <p className="widget muted">{children}</p>;
}
