// Screen 5 (Khalid's area): the student's proof links, with status, views and revoke.
import { Link } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatUtc } from "../format";
import { useApi } from "../useApi";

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

export function StudentProofs() {
  const { data, apiError, loading, reload } = useApi<{ proofs: Proof[] }>("/student/proofs");
  const action = useAction();

  async function revoke(id: number) {
    const ok = await action.run(() => api(`/student/proofs/${id}/revoke`, { method: "POST" }), "Proof link revoked. A person who opens it sees that it is withdrawn.");
    if (ok) reload();
  }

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
      {action.done && <StatusBanner kind="success">{action.done}</StatusBanner>}
      {action.error && <ErrorBanner error={action.error} />}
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
            <DataTable caption="Your proof links" columns={["Shared with", "Grades", "Status", "Expires", "Opened", ""]}>
              {d.proofs.map((p) => (
                <tr key={p.proof_id}>
                  <td>
                    {p.organization_name}
                    <div className="muted small">Created {formatUtc(p.created_at)}</div>
                  </td>
                  <td>{p.courses ?? "-"}</td>
                  <td>
                    <span className={`status ${statusClass[p.link_status]}`}>{p.link_status}</span>
                  </td>
                  <td>{p.link_status === "Revoked" ? `Revoked ${formatUtc(p.revoked_at)}` : formatUtc(p.expires_at)}</td>
                  <td>{Number(p.views) === 1 ? "1 time" : `${p.views} times`}</td>
                  <td>
                    {p.link_status !== "Revoked" && (
                      <ConfirmButton
                        label="Revoke"
                        confirmLabel="Yes, revoke"
                        busyLabel="Revoking…"
                        question="Stop this proof link? You cannot undo this action."
                        danger
                        onConfirm={() => revoke(p.proof_id)}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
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
