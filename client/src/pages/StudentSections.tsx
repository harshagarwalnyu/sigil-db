// Extra student sections below the transcript: grade notifications and who viewed my proofs.
// Both stay hidden if the server doesn't offer the endpoint yet (404).
import { useState } from "react";
import { api, toApiError, type ApiError } from "../api";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { ErrorBanner, PageState } from "../components/PageState";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";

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

const kindLabel: Record<Notification["kind"], string> = {
  grade_published: "Grade published",
  grade_corrected: "Grade corrected",
};

export function Notifications() {
  const { data, apiError, loading, reload } = useApi<{ notifications: Notification[] }>("/student/notifications");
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
            <button type="button" className="btn-secondary" onClick={markAllRead} disabled={busy}>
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
        empty={{ title: "No notifications", hint: "You'll see a note here when a grade is published or corrected." }}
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
                const rel = formatRelative(n.created_at);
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
  const { data, apiError, loading, reload } = useApi<{ views: ProofView[] }>("/student/proof-views");
  if (apiError?.status === 404) return null;
  return (
    <section className="section" aria-labelledby="proof-views-heading">
      <h2 id="proof-views-heading">Proof link activity</h2>
      <p className="muted small">
        Anyone with a link can open it, so each row shows who the link was made for, not proof of who opened it.
      </p>
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.views.length === 0}
        empty={{ title: "None of your proof links have been opened yet" }}
      >
        {(d) => (
          <DataTable caption="Views of your shared proofs" columns={["Link made for", "Opened", "Result shown"]}>
            {d.views.map((v, i) => {
              const rel = formatRelative(v.viewed_at);
              return (
                <tr key={`${v.proof_id}-${v.viewed_at}-${i}`}>
                  <td>{v.organization}</td>
                  <td>
                    {formatUtc(v.viewed_at)}
                    {rel && <div className="muted small">{rel}</div>}
                  </td>
                  <td>{v.outcome}</td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}
