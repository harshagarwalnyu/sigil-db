// Screen 5 (Khalid's area): the student's proof links, with status tabs, search, views and revoke.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatRelative, formatUtc, parseUtcMs } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Proof {
  proof_id: number;
  organization_name: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  link_status: "Active" | "Expired" | "Revoked" | "Outdated";
  courses: string | null;
  grade_count: number;
  views: number;
}

const statusClass: Record<Proof["link_status"], string> = {
  Active: "status-sealed",
  Expired: "status-open",
  Revoked: "status-open",
  Outdated: "status-waiting",
};

// The server's status, with links that expired while this page is open shown as Expired
// (same order as the API: revoked first, then expired).
function effectiveStatus(p: Proof, now: number): Proof["link_status"] {
  if (p.link_status === "Revoked" || p.link_status === "Expired") return p.link_status;
  const expires = parseUtcMs(p.expires_at);
  return expires !== null && expires <= now ? "Expired" : p.link_status;
}

const TABS: ("All" | Proof["link_status"])[] = ["All", "Active", "Outdated", "Expired", "Revoked"];

export function StudentProofs() {
  const { data, apiError, loading, refreshing, reload } = useApi<{ proofs: Proof[] }>("/student/proofs");
  const [tab, setTab] = useState<"All" | Proof["link_status"]>("All");
  const [search, setSearch] = useState("");
  const action = useAction();
  const now = useNow();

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
      const st = effectiveStatus(p, now);
      map[st] = (map[st] ?? 0) + 1;
    }
    return map;
  }, [data, now]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.proofs ?? []).filter(
      (p) =>
        (tab === "All" || effectiveStatus(p, now) === tab) &&
        (!q || p.organization_name.toLowerCase().includes(q) || (p.courses ?? "").toLowerCase().includes(q)),
    );
  }, [data, tab, search, now]);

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
              <DataTable caption="Your proof links" columns={["Shared with", "Grades", "Status", "Expires", "Opened", ""]}>
                {filtered.map((p) => {
                  const status = effectiveStatus(p, now);
                  const expiryRel = status === "Revoked" ? formatRelative(p.revoked_at, now) : formatRelative(p.expires_at, now);
                  return (
                    <tr key={p.proof_id}>
                      <td>
                        {p.organization_name}
                        <div className="muted small">Created {formatUtc(p.created_at)}</div>
                      </td>
                      <td>{p.courses ?? "-"}</td>
                      <td>
                        <span className={`status ${statusClass[status]}`}>{status}</span>
                      </td>
                      <td>
                        {status === "Revoked" ? `Revoked ${formatUtc(p.revoked_at)}` : formatUtc(p.expires_at)}
                        {expiryRel && <div className="muted small">{expiryRel}</div>}
                      </td>
                      <td>{Number(p.views) === 1 ? "1 time" : `${p.views} times`}</td>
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
