import { useEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  label: string; // the first button
  confirmLabel: string; // the button that really does it
  question: ReactNode; // shown between the two steps, e.g. "Revoke this link? This can't be undone."
  onConfirm: () => Promise<void> | void;
  danger?: boolean;
  disabled?: boolean;
  busyLabel?: string;
}

// Two-step button for actions that can't be undone: the first click asks, the second does it.
// Focus moves to the confirm button so keyboard users land on the choice.
export function ConfirmButton({ label, confirmLabel, question, onConfirm, danger, disabled, busyLabel }: Props) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) confirmRef.current?.focus();
  }, [asking]);

  if (!asking) {
    return (
      <button type="button" className={danger ? "btn-secondary btn-danger-outline" : "btn-secondary"} onClick={() => setAsking(true)} disabled={disabled}>
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={label}>
      <span className="confirm-question">{question}</span>
      <button
        ref={confirmRef}
        type="button"
        className={danger ? "btn-danger" : undefined}
        disabled={busy || disabled}
        onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
          } finally {
            setBusy(false);
            setAsking(false);
          }
        }}
      >
        {busy ? (busyLabel ?? "Working…") : confirmLabel}
      </button>
      <button type="button" className="btn-secondary" onClick={() => setAsking(false)} disabled={busy}>
        Cancel
      </button>
    </span>
  );
}
