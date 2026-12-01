// Extra student sections below the transcript: grade notifications and who viewed my proofs.
// Plus contact phone numbers. All stay hidden if the server doesn't offer the endpoint yet (404).
import { useState, type FormEvent } from "react";
import { api, toApiError, type ApiError } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { ErrorBanner, PageState } from "../components/PageState";
import { formatRelative, formatUtc } from "../format";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Notification {
  notification_id: number;
  kind: "grade_published" | "grade_corrected";
  course_code: string;
  title: string;
  created_at: string;
  read_at: string | null;
}

interface ProofView {
  proof_id: number;
  organization: string;
  viewed_at: string;
  outcome: string;
}

const proofOutcomeClass: Record<string, string> = {
  Valid: "status-sealed",
  Revoked: "status-revoked",
  Expired: "status-waiting",
  "Invalid or outdated grades": "status-error",
};

const kindLabel: Record<Notification["kind"], string> = {
  grade_published: "Grade published",
  grade_corrected: "Grade corrected",
};

export function Notifications() {
  const now = useNow(); // keeps the relative times current on an open page
  const { data, apiError, loading, refreshing, reload } = useApi<{ notifications: Notification[] }>("/student/notifications");
  const [busy, setBusy] = useState(false);
  const [markError, setMarkError] = useState<ApiError | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);

  if (apiError?.status === 404) return null;
  const list = data?.notifications ?? [];
  const unread = list.filter((n) => !n.read_at).length;

  async function markAllRead() {
    setBusy(true);
    setMarkError(null);
    try {
      await api("/student/notifications/read", { method: "POST", body: {} });
      setUnreadOnly(false);
      reload();
    } catch (e) {
      setMarkError(toApiError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" aria-labelledby="notifications-heading">
      <div className="section-head">
        <h2 id="notifications-heading">
          Notifications
          {unread > 0 && <span className="badge">{unread} unread</span>}
        </h2>
        <div className="share-buttons">
          {list.length > 0 && unread > 0 && unread < list.length && (
            <button
              type="button"
              className="btn-secondary btn-small"
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly((v) => !v)}
            >
              {unreadOnly ? `Show all (${list.length})` : `Unread only (${unread})`}
            </button>
          )}
          {unread > 0 && (
            <button type="button" className="btn-secondary" onClick={markAllRead} disabled={busy || refreshing}>
              {busy ? "Marking…" : "Mark all read"}
            </button>
          )}
        </div>
      </div>
      {markError && <ErrorBanner error={markError} onRetry={markAllRead} onDismiss={() => setMarkError(null)} />}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.notifications.length === 0}
        empty={{ title: "No notifications", hint: "A note shows here when a grade is published or corrected." }}
      >
        {(d) => {
          const shown = unreadOnly ? d.notifications.filter((n) => !n.read_at) : d.notifications;
          if (shown.length === 0) {
            return (
              <EmptyState
                title="No unread notifications"
                action={
                  <button type="button" className="btn-secondary" onClick={() => setUnreadOnly(false)}>
                    Show all ({d.notifications.length})
                  </button>
                }
              />
            );
          }
          return (
            <ul className="list">
              {shown.map((n) => {
                const rel = formatRelative(n.created_at, now);
                return (
                  <li key={n.notification_id} className={n.read_at ? undefined : "unread"}>
                    <strong>{kindLabel[n.kind] ?? n.kind}</strong>
                    {!n.read_at && <span className="sr-only"> (unread)</span>}: {n.course_code} {n.title}
                    <div className="muted small">
                      {rel ? `${rel} · ` : ""}
                      {formatUtc(n.created_at)}
                    </div>
                  </li>
                );
              })}
            </ul>
          );
        }}
      </PageState>
    </section>
  );
}

export function ProofViews() {
  const now = useNow(); // keeps the relative times current on an open page
  const { data, apiError, loading, reload } = useApi<{ views: ProofView[] }>("/student/proof-views");
  if (apiError?.status === 404) return null;
  return (
    <section className="section" aria-labelledby="proof-views-heading">
      <h2 id="proof-views-heading">Proof link activity</h2>
      <p className="muted small">
        Each person who has a proof link can open it. Each row shows the organization that the proof link is for. It does not show who opened it.
      </p>
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.views.length === 0}
        empty={{ title: "No person opened your proof links" }}
      >
        {(d) => (
          <DataTable grow caption="Views of your shared proofs" columns={["Proof link for", "Opened", "Result shown"]}>
            {d.views.map((v, i) => {
              const rel = formatRelative(v.viewed_at, now);
              return (
                <tr key={`${v.proof_id}-${v.viewed_at}-${i}`}>
                  <td>{v.organization}</td>
                  <td>
                    {formatUtc(v.viewed_at)}
                    {rel && <div className="muted small">{rel}</div>}
                  </td>
                  <td>
                    <span className={`status ${proofOutcomeClass[v.outcome] ?? ""}`}>{v.outcome}</span>
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}

// Stored numbers are "+" and digits; show North American ones as +1 917-555-0123.
export function formatPhone(stored: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(stored);
  return m ? `+1 ${m[1]}-${m[2]}-${m[3]}` : stored;
}

// Contact phone numbers (STUDENT_PHONE): list, add and delete the student's own numbers.
export function Phones() {
  const { data, apiError, loading, refreshing, reload } = useApi<{ phones: { phone_number: string }[] }>("/student/phones");
  const [phone, setPhone] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const action = useAction();
  // Locked until the list reloads, so a deleted number cannot be deleted again.
  const locked = action.busy || refreshing;
  if (apiError?.status === 404) return null;

  async function add(e: FormEvent) {
    e.preventDefault();
    const value = phone.trim();
    // Same input rules as the server (server/src/phone.ts), so the message names no API field.
    // The server stores one form of each number, for example +19175550123.
    const digits = value.replace(/\D/g, "").length;
    const maxDigits = value.startsWith("+") ? 14 : 15;
    if (value.length > 20 || !/^\+?[0-9(][0-9 ().-]*[0-9]$/.test(value) || digits < 7 || digits > maxDigits) {
      action.clear();
      setInputError("Enter 7 to 15 digits (7 to 14 after a +). You can use +, spaces, dashes, dots and brackets.");
      return;
    }
    setInputError(null);
    const ok = await action.run(() => api("/student/phones", { method: "POST", body: { phone_number: value } }), `Added ${value}.`);
    if (ok) {
      setPhone("");
      reload();
    }
  }

  async function remove(number: string) {
    setInputError(null);
    const ok = await action.run(
      () => api("/student/phones/delete", { method: "POST", body: { phone_number: number } }),
      `Deleted ${formatPhone(number)}.`,
    );
    if (ok) reload();
  }

  return (
    <section className="section" aria-labelledby="phones-heading">
      <h2 id="phones-heading">Contact phone numbers</h2>
      <p className="muted small">Phone numbers on your student record. You can keep a maximum of 5. Demo accounts are shared, so do not enter a real phone number.</p>
      <form className="row" onSubmit={add}>
        <label htmlFor="new-phone" className="sr-only">
          New phone number
        </label>
        <input
          id="new-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="Example: 917-555-0123"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          disabled={locked || !data}
          required
        />
        <button type="submit" disabled={locked || !data || phone.trim() === ""}>
          {action.busy ? "Saving…" : "Add number"}
        </button>
      </form>
      {inputError && <StatusBanner kind="error">{inputError}</StatusBanner>}
      {action.error && <ErrorBanner error={action.error} />}
      {action.done && <StatusBanner kind="success">{action.done}</StatusBanner>}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.phones.length === 0}
        empty={{ title: "No phone numbers are saved" }}
      >
        {(d) => (
          <ul className="list">
            {d.phones.map((p) => (
              <li key={p.phone_number} className="section-head">
                <span>{formatPhone(p.phone_number)}</span>
                <ConfirmButton
                  label="Delete"
                  confirmLabel="Yes, delete"
                  busyLabel="Deleting…"
                  question={`Delete ${formatPhone(p.phone_number)}?`}
                  danger
                  disabled={locked}
                  onConfirm={() => remove(p.phone_number)}
                />
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </section>
  );
}
