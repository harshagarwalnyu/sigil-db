import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { ReasonDialog } from "../components/ReasonDialog";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatUtc } from "../format";
import { useApi } from "../useApi";

const accountsPath = "/registrar/accounts";
type AccountRole = "student" | "instructor";

interface Account {
  user_id: number;
  username: string;
  role: AccountRole;
  display_name: string;
  last_login_at: string | null;
  disabled_at: string | null;
  profile_archived_at: string | null;
  failed_logins: number;
  locked: number;
}

interface AccountPage {
  accounts: Account[];
  nextCursor: number | null;
}

interface ProfilePage {
  profiles: { id: number; name: string; email: string | null }[];
  hasMore: boolean;
}

function ProfilePicker({ role }: { role: AccountRole }) {
  const [search, setSearch] = useState("");
  const params = new URLSearchParams({ role, q: search });
  const { data, apiError, loading, reload } = useApi<ProfilePage>(`${accountsPath}/profiles?${params}`);
  return (
    <>
      <label>
        Find a profile by name, email, or ID
        <input type="search" value={search} maxLength={255} onChange={(event) => setSearch(event.target.value)} />
      </label>
      {apiError && <ErrorBanner error={apiError} onRetry={reload} />}
      <label>
        Profile
        <select key={search} name="profileId" required>
          <option value="">{loading ? "Loading profiles…" : "Select a profile"}</option>
          {data?.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {[profile.name, profile.email, `ID ${profile.id}`].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
      </label>
      {data?.profiles.length === 0 && <p className="muted">No profiles match your search.</p>}
      {data?.hasMore && <p className="muted">Use a more specific search to see other profiles.</p>}
    </>
  );
}

function PasswordInput({ label, disabled }: { label: string; disabled?: boolean }) {
  return (
    <label>
      {label}
      <input name="password" type="password" autoComplete="new-password" required disabled={disabled} />
      <span className="small muted">Use 12 to 72 bytes. Some characters use more than one byte.</span>
    </label>
  );
}

function takePassword(form: HTMLFormElement) {
  const input = form.elements.namedItem("password") as HTMLInputElement;
  const password = input.value;
  const bytes = new TextEncoder().encode(password).length;
  if (bytes < 12 || bytes > 72) throw new ApiError(400, "Enter a password of 12 to 72 bytes.");
  input.value = "";
  return password;
}

function CreateAccount({ onChange }: { onChange: () => void }) {
  const [role, setRole] = useState<AccountRole>("student");
  const [source, setSource] = useState("new");
  const action = useAction();
  const maxName = role === "student" ? 25 : 100;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    fields.delete("password");
    const username = fields.get("username");
    const netid = fields.get("netid");
    const profile = source === "existing"
      ? { id: Number(fields.get("profileId")) }
      : { create: {
          firstName: fields.get("firstName"),
          lastName: fields.get("lastName"),
          email: fields.get("email"),
          ...(role === "student" ? {
            dateOfBirth: fields.get("dateOfBirth"),
            ...(netid ? { netid } : {}),
          } : {}),
        } };
    const saved = await action.run(
      () => {
        const password = takePassword(form);
        return api(accountsPath, { method: "POST", body: { username, password, role, profile } });
      },
      `Created the account for ${username}.`,
    );
    if (saved) {
      form.reset();
      setRole("student");
      setSource("new");
      onChange();
    }
  }

  return (
    <details className="card">
      <summary>Create account</summary>
      <form onSubmit={submit}>
        {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
        {action.done && <StatusBanner kind="success" onDismiss={action.clear}>{action.done}</StatusBanner>}
        <fieldset disabled={action.busy} className="stack">
          <label>
            Role
            <select value={role} onChange={(event) => setRole(event.target.value as AccountRole)}>
              <option value="student">Student</option>
              <option value="instructor">Instructor</option>
            </select>
          </label>
          <label>
            Profile source
            <select value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="new">Create a profile</option>
              <option value="existing">Link an existing profile</option>
            </select>
          </label>
          {source === "existing" ? <ProfilePicker key={role} role={role} /> : (
            <>
              <label>First name<input name="firstName" required maxLength={maxName} /></label>
              <label>Last name<input name="lastName" required maxLength={maxName} /></label>
              <label>Email<input name="email" type="email" required maxLength={role === "student" ? 50 : 255} /></label>
              {role === "student" && (
                <>
                  <label>Date of birth<input name="dateOfBirth" type="date" required /></label>
                  <label>
                    NetID (optional)
                    <input name="netid" autoCapitalize="none" spellCheck={false} pattern="[a-z]{2}[0-9]{4}" />
                    <span className="small muted">Use two lowercase letters followed by four digits.</span>
                  </label>
                </>
              )}
            </>
          )}
          <label>
            Username
            <input name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} pattern="[a-z0-9_]{3,50}" maxLength={50} required />
            <span className="small muted">Use 3 to 50 lowercase letters, digits, or underscores.</span>
          </label>
          <PasswordInput label="Initial password" />
          <div><button type="submit">{action.busy ? "Creating…" : "Create account"}</button></div>
        </fieldset>
      </form>
    </details>
  );
}

export function RegistrarAccounts() {
  const { userId } = useParams();
  const [statusAccount, setStatusAccount] = useState<Account | null>(null);
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<number[]>([]);
  const [reset, setReset] = useState<Account | null>(null);
  const resetTitle = useRef<HTMLHeadingElement>(null);
  const resetTrigger = useRef<HTMLButtonElement>(null);
  const action = useAction();
  const params = new URLSearchParams({ q: search.trim() });
  const cursor = cursors.at(-1);
  if (cursor !== undefined) params.set("cursor", String(cursor));
  const { data, apiError, loading, refreshing, reload } = useApi<AccountPage | { account: Account }>(userId ? `${accountsPath}/${userId}` : `${accountsPath}?${params}`);
  const page = data && ("account" in data ? { accounts: [data.account], nextCursor: null } : data);
  const disabled = action.busy || refreshing;

  useEffect(() => {
    if (reset) resetTitle.current?.focus();
    else if (!disabled && resetTrigger.current) {
      resetTrigger.current.focus();
      resetTrigger.current = null;
    }
  }, [reset, disabled]);

  async function saveReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reset) return;
    const form = event.currentTarget;
    const saved = await action.run(
      () => {
        const password = takePassword(form);
        return api(`${accountsPath}/${reset.user_id}/password`, { method: "POST", body: { password } });
      },
      `Changed the password for ${reset.username}. The user must sign in again.`,
    );
    if (saved) {
      setReset(null);
      reload();
    }
  }

  async function unlock(account: Account) {
    const saved = await action.run(
      () => api(`${accountsPath}/${account.user_id}/unlock`, { method: "POST", body: {} }),
      `Cleared failed sign-in attempts for ${account.username}.`,
    );
    if (saved) reload();
  }

  async function reactivate(account: Account) {
    const saved = await action.run(
      () => api(`${accountsPath}/${account.user_id}/reactivate`, { method: "POST", body: {} }),
      `Reactivated ${account.username}.`,
    );
    if (saved) reload();
  }

  return (
    <section className="stack">
      <PageHeader title="Accounts" subtitle="Manage student and instructor accounts at your university." />
      {userId ? <Link to={accountsPath}>All accounts</Link> : <CreateAccount onChange={() => { setCursors([]); reload(); }} />}
      {action.done && <StatusBanner kind="success" onDismiss={action.clear}>{action.done}</StatusBanner>}
      {!reset && action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      {reset && (
        <form className="card stack" onSubmit={saveReset}>
          <h2 ref={resetTitle} tabIndex={-1}>Reset password for {reset.username}</h2>
          <p>This ends the user's active sessions.</p>
          {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
          <PasswordInput label="New password" disabled={action.busy} />
          <div className="form-actions">
            <button type="submit" disabled={disabled}>{action.busy ? "Saving…" : "Reset password"}</button>
            <button type="button" className="btn-secondary" disabled={action.busy} onClick={() => { action.clear(); setReset(null); }}>Cancel</button>
          </div>
        </form>
      )}
      {statusAccount && (
        <ReasonDialog
          title={`Deactivate ${statusAccount.username}`}
          message="Turn off this account and end the user's sessions?"
          confirmLabel="Deactivate account"
          path={`${accountsPath}/${statusAccount.user_id}/deactivate`}
          onCancel={() => setStatusAccount(null)}
          onSuccess={() => { setStatusAccount(null); reload(); }}
        />
      )}
      {!userId && (
        <div className="toolbar">
          <label>
            Search accounts by name or username
            <input type="search" value={search} maxLength={201} onChange={(event) => { setSearch(event.target.value); setCursors([]); }} />
          </label>
        </div>
      )}
      <PageState loading={loading} error={apiError} data={page} onRetry={reload}>
        {({ accounts, nextCursor }) => (
          <>
            {accounts.length === 0 ? <p className="muted">No accounts match your search.</p> : (
              <DataTable caption="University accounts" columns={["Username", "Name", "Role", "Status", "Last sign-in", "Actions"]}>
                {accounts.map((account) => (
                  <tr key={account.user_id}>
                    <th scope="row">{account.username}</th>
                    <td>{account.display_name || "—"}</td>
                    <td>{account.role === "student" ? "Student" : "Instructor"}</td>
                    <td>{account.disabled_at ? "Deactivated" : account.locked ? "Locked" : "Active"}</td>
                    <td>{formatUtc(account.last_login_at)}</td>
                    <td className="table-actions">
                      {account.profile_archived_at && <span className="muted">Profile archived</span>}
                      {account.disabled_at && !account.profile_archived_at && (
                        <ConfirmButton label="Reactivate" confirmLabel="Reactivate account"
                          question={`Allow ${account.username} to sign in again?`}
                          onConfirm={() => reactivate(account)} disabled={disabled || reset !== null} />
                      )}
                      {!account.disabled_at && (
                        <button type="button" className="btn-secondary" disabled={disabled || reset !== null}
                          aria-label={`Deactivate ${account.username}`}
                          onClick={() => { action.clear(); setStatusAccount(account); }}>
                          Deactivate
                        </button>
                      )}
                      {!account.disabled_at && <button
                        type="button"
                        className="btn-secondary"
                        disabled={disabled || reset !== null}
                        aria-label={`Reset password for ${account.username}`}
                        onClick={(event) => {
                          resetTrigger.current = event.currentTarget;
                          action.clear();
                          setReset(account);
                        }}
                      >
                        Reset password
                      </button>}
                      {!account.disabled_at && (account.locked !== 0 || account.failed_logins > 0) && (
                        <ConfirmButton
                          label="Unlock"
                          confirmLabel="Unlock account"
                          question={`Clear failed sign-in attempts for ${account.username}?`}
                          onConfirm={() => unlock(account)}
                          disabled={disabled || reset !== null}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
            {!userId && (cursors.length > 0 || nextCursor !== null) && (
              <div className="form-actions">
                <button type="button" className="btn-secondary" disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
                  Previous page
                </button>
                <button type="button" className="btn-secondary" disabled={nextCursor === null}
                  onClick={() => { if (nextCursor !== null) setCursors([...cursors, nextCursor]); }}>
                  Next page
                </button>
              </div>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
