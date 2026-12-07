import { useEffect, useId, useRef, type FormEvent } from "react";
import { api } from "../api";
import { ErrorBanner } from "./PageState";
import { useAction } from "./useAction";

interface Props {
  title: string;
  message: string;
  confirmLabel: string;
  path: string;
  onCancel: () => void;
  onSuccess: () => void;
}

export function ReasonDialog({ title, message, confirmLabel, path, onCancel, onSuccess }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const action = useAction();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    if (await action.run(() => api(path, { method: "POST", body: { reason } }))) onSuccess();
  }

  return (
    <dialog className="card reason-dialog" ref={dialog} aria-labelledby={titleId} onCancel={(event) => {
      event.preventDefault();
      if (!action.busy) onCancel();
    }}>
      <form className="stack" onSubmit={submit}>
        <h2 id={titleId}>{title}</h2>
        <p>{message}</p>
        {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
        <label>Reason<textarea name="reason" required maxLength={500} disabled={action.busy} /></label>
        <div className="form-actions">
          <button type="submit" className="btn-danger" disabled={action.busy}>{action.busy ? "Saving…" : confirmLabel}</button>
          <button type="button" className="btn-secondary" disabled={action.busy} onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
