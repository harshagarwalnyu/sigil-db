import { useCallback, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { ReasonDialog } from "../components/ReasonDialog";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { useApi } from "../useApi";

type Directory = "students" | "instructors";
interface Profile {
  id: number;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  archived_at: string | null;
  user_id: number | null;
  username: string | null;
  date_of_birth?: string;
  netid?: string | null;
  department?: string | null;
}
type DirectoryPage = Partial<Record<Directory, Profile[]>> & { nextCursor: number | null };

function name(profile: Profile) {
  return [profile.first_name, profile.last_name].filter(Boolean).join(" ") || `Profile ${profile.id}`;
}

function EditProfile({ path, student, onCancel, onSave }: {
  path: string;
  student: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const result = useApi<{ profile: Profile }>(path);
  const action = useAction();
  const focusHeading = useCallback((heading: HTMLHeadingElement | null) => heading?.focus(), []);

  async function submit(event: FormEvent<HTMLFormElement>, initial: Record<string, string>) {
    event.preventDefault();
    const fields = [...new FormData(event.currentTarget)].filter(([key, value]) => value !== initial[key]);
    if (!fields.length) {
      onCancel();
      return;
    }
    const body = Object.fromEntries(fields.map(([key, value]) => [key, value || null]));
    if (await action.run(() => api(path, { method: "PATCH", body }))) onSave();
  }

  return (
    <div className="card stack">
      <PageState loading={result.loading} error={result.apiError} data={result.data} onRetry={result.reload} skeleton="card">
        {({ profile }) => {
          const initial = {
            firstName: profile.first_name ?? "",
            lastName: profile.last_name ?? "",
            email: profile.email ?? "",
            dateOfBirth: profile.date_of_birth ?? "",
            netid: profile.netid ?? "",
            department: profile.department ?? "",
          };
          return (
            <form className="stack" onSubmit={(event) => void submit(event, initial)}>
              <h2 ref={focusHeading} tabIndex={-1}>Edit {name(profile)}</h2>
              {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
              <fieldset className="stack" disabled={action.busy || profile.archived_at !== null}>
                <label>First name<input name="firstName" maxLength={student ? 25 : 100}
                  required={student || !!profile.first_name} defaultValue={initial.firstName} /></label>
                <label>Last name<input name="lastName" maxLength={student ? 25 : 100}
                  required={student || !!profile.last_name} defaultValue={initial.lastName} /></label>
                <label>Email<input name="email" type="email" maxLength={student ? 50 : 255} required={student} defaultValue={initial.email} /></label>
                {student ? (
                  <>
                    <label>Date of birth<input name="dateOfBirth" type="date" required defaultValue={initial.dateOfBirth} /></label>
                    <label>NetID<input name="netid" maxLength={25} defaultValue={initial.netid} /></label>
                  </>
                ) : <label>Department<input name="department" maxLength={255} defaultValue={initial.department} /></label>}
              </fieldset>
              {profile.archived_at === null && <button type="submit" disabled={action.busy}>Save changes</button>}
            </form>
          );
        }}
      </PageState>
      <div><button type="button" className="btn-secondary" disabled={action.busy} onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function PeopleDirectory({ directory }: { directory: Directory }) {
  const [search, setSearch] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [cursors, setCursors] = useState<number[]>([]);
  const [edit, setEdit] = useState<number | null>(null);
  const [archive, setArchive] = useState<Profile | null>(null);
  const [message, setMessage] = useState("");
  const student = directory === "students";
  const label = student ? "student" : "instructor";
  const path = `/registrar/${directory}`;
  const params = new URLSearchParams({ q: search.trim(), includeArchived: String(includeArchived) });
  const cursor = cursors.at(-1);
  if (cursor !== undefined) params.set("cursor", String(cursor));
  const result = useApi<DirectoryPage>(`${path}?${params}`);

  function saved(text: string) {
    setEdit(null);
    setArchive(null);
    setMessage(text);
    result.reload();
  }

  return (
    <>
      {message && <StatusBanner kind="success" onDismiss={() => setMessage("")}>{message}</StatusBanner>}
      {edit !== null && <EditProfile key={edit} path={`${path}/${edit}`} student={student}
        onCancel={() => setEdit(null)} onSave={() => saved("Saved the profile.")} />}
      {archive && <ReasonDialog title={`Archive ${name(archive)}`}
        message={`Archive this ${label}? This also turns off their account if they have one.`}
        confirmLabel={`Archive ${label}`} path={`${path}/${archive.id}/archive`}
        onCancel={() => setArchive(null)} onSuccess={() => saved(`Archived ${name(archive)}.`)} />}
      <div className="toolbar">
        <label>Search {directory}
          <input type="search" value={search} maxLength={255} onChange={(event) => {
            setSearch(event.target.value);
            setCursors([]);
          }} />
        </label>
        <label>
          <input type="checkbox" checked={includeArchived} onChange={(event) => {
            setIncludeArchived(event.target.checked);
            setCursors([]);
          }} />{" "}Include archived
        </label>
      </div>
      <PageState loading={result.loading} error={result.apiError} data={result.data} onRetry={result.reload}>
        {(page) => {
          const rows = page[directory] ?? [];
          return (
            <>
              {rows.length === 0 ? <p className="muted">No {directory} found.</p> : (
                <DataTable caption={student ? "Students" : "Instructors"} columns={["Name", "Email", student ? "NetID" : "Department", "Status", "Account", "Actions"]}>
                  {rows.map((profile) => (
                    <tr key={profile.id}>
                      <td>{name(profile)}</td>
                      <td>{profile.email ?? "-"}</td>
                      <td>{(student ? profile.netid : profile.department) ?? "-"}</td>
                      <td>{profile.archived_at ? "Archived" : "Active"}</td>
                      <td>{profile.user_id === null ? "-" :
                        <Link to={`/registrar/accounts/${profile.user_id}`}>{profile.username}</Link>}</td>
                      <td className="table-actions">
                        {profile.archived_at === null && <>
                          <button type="button" className="btn-secondary" disabled={result.refreshing}
                            aria-label={`Edit ${name(profile)}`} onClick={() => setEdit(profile.id)}>Edit</button>
                          <button type="button" className="btn-secondary btn-danger-outline" disabled={result.refreshing}
                            aria-label={`Archive ${name(profile)}`} onClick={() => setArchive(profile)}>Archive</button>
                        </>}
                      </td>
                    </tr>
                  ))}
                </DataTable>
              )}
              {(cursors.length > 0 || page.nextCursor !== null) && (
                <div className="form-actions">
                  <button type="button" className="btn-secondary" disabled={!cursors.length}
                    onClick={() => setCursors(cursors.slice(0, -1))}>Previous page</button>
                  <button type="button" className="btn-secondary" disabled={page.nextCursor === null}
                    onClick={() => { if (page.nextCursor !== null) setCursors([...cursors, page.nextCursor]); }}>Next page</button>
                </div>
              )}
            </>
          );
        }}
      </PageState>
    </>
  );
}

export function RegistrarPeople() {
  const [params] = useSearchParams();
  const directory = params.get("tab") === "instructors" ? "instructors" : "students";

  return (
    <section className="stack">
      <PageHeader title="People" subtitle="Manage students and instructors at your university." />
      <nav className="form-actions" aria-label="People directories">
        <Link className={directory === "students" ? "btn" : "btn-secondary"} to="?tab=students"
          aria-current={directory === "students" ? "page" : undefined}>Students</Link>
        <Link className={directory === "instructors" ? "btn" : "btn-secondary"} to="?tab=instructors"
          aria-current={directory === "instructors" ? "page" : undefined}>Instructors</Link>
      </nav>
      <PeopleDirectory key={directory} directory={directory} />
    </section>
  );
}
