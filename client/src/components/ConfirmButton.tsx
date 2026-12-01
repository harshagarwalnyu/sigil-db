import { useEffect, useId, useRef, useState, type ReactNode } from "react";

interface Props {
  label: string; // the first button
  confirmLabel: string; // the button that really does it
  question: ReactNode; // shown between the two steps, e.g. "Revoke this link? This can't be undone."
  onConfirm: () => Promise<void> | void;
  danger?: boolean;
  disabled?: boolean;
  busyLabel?: string;
  modal?: boolean;
}

// Two-step button for actions that can't be undone: the first click asks, the second does it.
// Focus moves to the confirm button so keyboard users land on the choice.
export function ConfirmButton({ label, confirmLabel, question, onConfirm, danger, disabled, busyLabel, modal = false }: Props) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const questionId = useId();
  useEffect(() => {
    if (asking && modal) {
      const dialog = dialogRef.current;
      if (dialog && !dialog.open) dialog.showModal();
      cancelRef.current?.focus();
    } else if (asking) {
      confirmRef.current?.focus();
    }
  }, [asking, modal]);

  function close() {
    dialogRef.current?.close();
    setAsking(false);
  }

  const trigger = (
    <button type="button" className={danger ? "btn-secondary btn-danger-outline" : "btn-secondary"} onClick={() => setAsking(true)} disabled={disabled} aria-haspopup={modal ? "dialog" : undefined}>
      {label}
    </button>
  );

  const confirmation = (
    <span className="confirm" role="group" aria-label={label}>
      <span id={questionId} className="confirm-question">{question}</span>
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
            close();
          }
        }}
      >
        {busy ? (busyLabel ?? "Working…") : confirmLabel}
      </button>
      <button ref={cancelRef} type="button" className="btn-secondary" onClick={close} disabled={busy}>
        Cancel
      </button>
    </span>
  );

  if (!modal) return asking ? confirmation : trigger;
  return (
    <>
      {trigger}
      <dialog ref={dialogRef} className="card confirm-dialog" aria-label={label} aria-describedby={questionId} onClose={() => setAsking(false)} onCancel={(e) => { if (busy) e.preventDefault(); }}>
        {confirmation}
      </dialog>
    </>
  );
}
