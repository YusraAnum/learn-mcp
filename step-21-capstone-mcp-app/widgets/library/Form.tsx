// What the user fills in, and the question before something is saved.
import type { InputHTMLAttributes, ReactNode } from "react";

export function Field({ title, ...input }: { title: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="field">
      <span className="muted">{title}</span>
      <input {...input} />
    </label>
  );
}

/**
 * The server's own question, word for word, with a way back. The screen never
 * writes this question itself: the server knows what is about to happen.
 */
export function Confirm({ title, question, yes, no = "Go back", onYes, onBack }: { title: string; question: string; yes: string; no?: string; onYes: () => void; onBack: () => void }) {
  return (
    <div role="alertdialog" aria-label={title}>
      <p className="question">{question}</p>
      <div className="footer">
        <button type="button" onClick={onBack}>{no}</button>
        <button type="button" className="primary" onClick={onYes}>{yes}</button>
      </div>
    </div>
  );
}

/** The bottom line of a screen: a note on the left, buttons on the right. */
export function Footer({ note, children }: { note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="footer">
      <span className="muted" role="status">{note}</span>
      {children && <span className="buttons">{children}</span>}
    </div>
  );
}
