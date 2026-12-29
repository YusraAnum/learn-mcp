// A job that takes a while: which steps are done, or how many rows, and a timer
// that asks the server for news until the job has ended.
import { useEffect, useState } from "react";

export function Steps({ steps, done }: { steps: string[]; done: number }) {
  return (
    <ol className="steps">
      {steps.map((step, index) => (
        <li key={step} className={index < done ? "done" : undefined} aria-current={index === done ? "step" : undefined}>
          <span aria-hidden="true">{index < done ? "✓" : index === done ? "●" : "○"}</span> {step}
          {index < done && <span className="hidden"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}

export function Progress({ title, done, of }: { title: string; done: number; of: number }) {
  return <progress aria-label={title} value={done} max={Math.max(of, 1)} />;
}

/** Then it stops by itself: a chat left open must not call the server for days. */
const MAX_CHECKS = 200;

/**
 * Calls `check` again and again while `active`. One at a time: the next is
 * planned only after the last one answered. `paused` means it gave up waiting.
 */
export function useChecks(active: boolean, everyMs: number, check: () => Promise<void>) {
  const [checks, setChecks] = useState(0);
  const paused = checks >= MAX_CHECKS;
  useEffect(() => {
    if (!active || paused) return;
    const timer = setTimeout(() => void check().finally(() => setChecks((n) => n + 1)), everyMs);
    return () => clearTimeout(timer);
    // `check` is new on every render; the count is what plans the next one.
  }, [active, paused, everyMs, checks]);
  return {
    paused,
    again() {
      setChecks(0);
      void check();
    },
  };
}
