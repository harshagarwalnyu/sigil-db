// Screen 5 (Khalid's area): the student's proof links, with status tabs, search, views and revoke.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Proof {
  proof_id: number;
  organization_name: string;
  created_at: string;
  expires_at: string;
  seconds_left: number | null; // until expiry, by the database clock
  revoked_at: string | null;
  link_status: "Active" | "Expired" | "Revoked" | "Outdated";
  courses: string | null;
  grade_count: number;
  views: number;
}

const statusClass: Record<Proof["link_status"], string> = {
  Active: "status-sealed",
  Expired: "status-waiting",
  Revoked: "status-revoked",
  Outdated: "status-waiting",
};

export function formatProofActivity(views: number): string {
  return Number(views) === 1 ? "1 event" : `${views} events`;
}

const MAX_RECHECKS = 10;
const RECHECK_SPACING_MS = 30_000; // a failed recheck waits this long, so a short outage cannot use up every retry

const TABS: ("All" | Proof["link_status"])[] = ["All", "Active", "Outdated", "Expired", "Revoked"];

export function StudentProofs() {
  const { data, apiError, loading, refreshing, refreshError, reload, refreshInBackground } = useApi<{ proofs: Proof[] }>("/student/proofs");
  const [tab, setTab] = useState<"All" | Proof["link_status"]>("All");
  const [search, setSearch] = useState("");
  const action = useAction();
  const now = useNow();
  // The server owns the link status. seconds_left comes from the database clock; counted from
  // when this list arrived, it gives the real expiry time without trusting the browser clock or
  // time zone. When that time passes, ask the server again. If it still says the link is live
  // (a few seconds of network delay), ask again at the next clock tick (30 s), at most
  // MAX_RECHECKS times per link.
  // Stamped during render when a new list arrives, so the check below never pairs a new
  // list with an old arrival time. performance.now() is monotonic, so a browser clock
  // correction cannot delay or hurry the recheck; `now` only drives the 30 s tick.
  const [arrival, setArrival] = useState<{ data: typeof data; at: number }>({ data: null, at: 0 });
  if (arrival.data !== data) setArrival({ data, at: performance.now() });
  const receivedAt = arrival.at;
  const rechecks = useRef(new Map<number, { count: number; at: number }>());
  useEffect(() => {
    if (!data || refreshing) return;
    const t = performance.now();
    const due = data.proofs.filter((p) => {
      if (p.link_status !== "Active" && p.link_status !== "Outdated") return false;
      if (p.seconds_left === null || receivedAt + Number(p.seconds_left) * 1000 > t) return false;
      const seen = rechecks.current.get(p.proof_id);
      return !seen || (seen.count < MAX_RECHECKS && t - seen.at >= RECHECK_SPACING_MS);
    });
    if (due.length === 0) return;
    for (const p of due) {
      const seen = rechecks.current.get(p.proof_id);
      rechecks.current.set(p.proof_id, { count: (seen?.count ?? 0) + 1, at: t });
    }
    refreshInBackground(); // a failure keeps the list; the next tick tries again
  }, [data, now, receivedAt, refreshing, refreshInBackground]);

  async function revoke(id: number) {
    const ok = await action.run(
      () => api(`/student/proofs/${id}/revoke`, { method: "POST" }),
      "Proof link revoked. A person who opens it sees that it is withdrawn.",
    );
    if (ok) reload();
  }

  const counts = useMemo(() => {
    const map: Record<string, number> = { All: 0, Active: 0, Outdated: 0, Expired: 0, Revoked: 0 };
    for (const p of data?.proofs ?? []) {
      map.All++;
      map[p.link_status] = (map[p.link_status] ?? 0) + 1;
    }
    return map;
  }, [data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.proofs ?? []).filter(
      (p) =>
        (tab === "All" || p.link_status === tab) &&
        (!q || p.organization_name.toLowerCase().includes(q) || (p.courses ?? "").toLowerCase().includes(q)),
    );
  }, [data, tab, search]);

  return (
    <section>
      <PageHeader
        title="My proof links"
        subtitle="Each proof link shows only the grades that you selected. Revoke a proof link to stop it."
        actions={
          <Link className="btn" to="/student/proofs/new">
            Share grades
          </Link>
        }
      />
      {action.done && (
        <StatusBanner kind="success" onDismiss={action.clear}>
          {action.done}
        </StatusBanner>
      )}
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      {refreshError && (
        <StatusBanner kind="warning" action={<button type="button" className="btn-secondary" onClick={refreshInBackground}>Try again</button>}>
          Sigil could not update the link status. The list can be out of date.
        </StatusBanner>
      )}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.proofs.length === 0}
        empty={{
          title: "No proof links",
          hint: "Create a proof link. An employer can then check your grades.",
          action: (
            <Link className="btn" to="/student/proofs/new">
              Share grades
            </Link>
          ),
        }}
      >
        {(d) => (
          <>
            <div className="tab-bar" role="group" aria-label="Filter by link status">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`tab-btn${tab === t ? " active" : ""}`}
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                >
                  {t} ({counts[t] ?? 0})
                </button>
              ))}
            </div>
            <div className="toolbar">
              <div className="toolbar-group">
                <label>
                  Search proof links
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Organization or course code"
                  />
                </label>
              </div>
              {(tab !== "All" || search.trim() !== "") && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setTab("All");
                    setSearch("");
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                title="No proof links match this filter"
                hint={`No ${tab === "All" ? "" : `${tab.toLowerCase()} `}proof links match your search.`}
                action={
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setTab("All");
                      setSearch("");
                    }}
                  >
                    Show all ({d.proofs.length})
                  </button>
                }
              />
            ) : (
              <DataTable caption="Opens with the same result are grouped within one minute." captionHidden={false} columns={["Shared with", "Grades", "Status", "Expires", "Recorded activity", ""]} numericColumns={[1, 4]}>
                {filtered.map((p) => {
                  const status = p.link_status;
                  const expiryRel = status === "Revoked" ? formatRelative(p.revoked_at, now) : formatRelative(p.expires_at, now);
                  return (
                    <tr key={p.proof_id}>
                      <td>
                        {p.organization_name}
                        <div className="muted small">Created {formatUtc(p.created_at)}</div>
                      </td>
                      <td className="number">{p.courses ?? "-"}</td>
                      <td>
                        <span className={`status ${statusClass[status]}`}>{status}</span>
                      </td>
                      <td>
                        {status === "Revoked" ? `Revoked ${formatUtc(p.revoked_at)}` : formatUtc(p.expires_at)}
                        {expiryRel && <div className="muted small">{expiryRel}</div>}
                      </td>
                      <td className="number">{formatProofActivity(p.views)}</td>
                      <td className="table-actions">
                        <div className="share-buttons">
                          {(status === "Outdated" || status === "Expired") && (
                            <Link className="btn-secondary btn-small" to="/student/proofs/new">
                              New link
                            </Link>
                          )}
                          {status !== "Revoked" && (
                            <ConfirmButton
                              label="Revoke"
                              confirmLabel="Yes, revoke"
                              busyLabel="Revoking…"
                              question="Stop this proof link? You cannot undo this action."
                              danger
                              disabled={action.busy || refreshing}
                              onConfirm={() => revoke(p.proof_id)}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
            <p className="muted small">
              Outdated: a grade in the proof link was corrected after you created it, so it does not verify. Create a new
              proof link. For security, Sigil keeps only a fingerprint of each proof link. You can copy a proof link only
              when you create it.
            </p>
          </>
        )}
      </PageState>
    </section>
  );
}
