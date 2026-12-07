import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatUtc } from "../format";
import { useApi } from "../useApi";

const coursesPath = "/registrar/courses";

interface Course {
  course_id: number;
  instructor_id: number;
  instructor: string;
  course_code: string;
  title: string;
  credit_hours: number;
  term: string;
  section: string;
  submission_deadline: string | null;
  archived_at: string | null;
  open: number;
  has_final: number;
  has_enrollment: number;
}

interface Catalog {
  courses: Course[];
  terms: string[];
  nextCursor: number | null;
}

interface Enrollment {
  student_id: number;
  first_name: string;
  last_name: string;
  netid: string | null;
  enrolled_at: string;
  dropped_at: string | null;
  has_draft: number;
  has_final: number;
}

interface ProfilePage {
  profiles: { id: number; name: string; email: string | null }[];
  hasMore: boolean;
}

function ProfilePicker({ role, current, disabled }: {
  role: "instructor" | "student";
  current?: { id: number; name: string };
  disabled?: boolean;
}) {
  const [search, setSearch] = useState("");
  const params = new URLSearchParams({ role, q: search });
  const { data, apiError, loading, reload } = useApi<ProfilePage>(disabled ? null : `${coursesPath}/profiles?${params}`);
  const label = role === "instructor" ? "Instructor" : "Student";
  return (
    <>
      {!disabled && (
        <label>
          Find a {role} by name, email, or ID
          <input type="search" value={search} maxLength={255} onChange={(event) => setSearch(event.target.value)} />
        </label>
      )}
      {apiError && <ErrorBanner error={apiError} onRetry={reload} />}
      <label>
        {label}
        <select key={search} name="profileId" defaultValue={current?.id ?? ""} required disabled={disabled}>
          <option value="">{loading ? "Loading…" : `Select a ${role}`}</option>
          {current && <option value={current.id}>{current.name || `ID ${current.id}`}</option>}
          {data?.profiles.filter(({ id }) => id !== current?.id).map((profile) => (
            <option key={profile.id} value={profile.id}>
              {[profile.name, profile.email, `ID ${profile.id}`].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
      </label>
      {data?.profiles.length === 0 && <p className="muted">No matching {role}s.</p>}
      {data?.hasMore && <p className="muted">Use a more specific search to see other {role}s.</p>}
    </>
  );
}

function CourseForm({ course, onChange, onCancel }: {
  course?: Course;
  onChange: (message: string) => void;
  onCancel?: () => void;
}) {
  const action = useAction();
  const frozen = Boolean(course?.has_final);
  const fixedInstructor = Boolean(course?.has_enrollment || frozen);
  const previous = {
    instructorId: course?.instructor_id,
    courseCode: course?.course_code,
    title: course?.title,
    creditHours: course?.credit_hours,
    term: course?.term,
    section: course?.section,
    submissionDeadline: course?.submission_deadline ? course.submission_deadline.replace(" ", "T") : "",
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const input = {
      instructorId: fixedInstructor ? previous.instructorId : Number(fields.get("profileId")),
      courseCode: frozen ? previous.courseCode : String(fields.get("courseCode")).trim(),
      title: frozen ? previous.title : String(fields.get("title")).trim(),
      creditHours: frozen ? previous.creditHours : Number(fields.get("creditHours")),
      term: frozen ? previous.term : String(fields.get("term")).trim(),
      section: frozen ? previous.section : String(fields.get("section")).trim(),
      submissionDeadline: String(fields.get("submissionDeadline")).replace(/T(\d\d:\d\d)$/, "T$1:00"),
    };
    const changed = Object.entries(input).filter(([key, value]) => value !== previous[key as keyof typeof previous]);
    const payload: Record<string, unknown> = Object.fromEntries(course ? changed : Object.entries(input));
    if ("submissionDeadline" in payload) {
      payload.submissionDeadline = input.submissionDeadline ? `${input.submissionDeadline}Z` : null;
    }
    if (course && !changed.length) {
      onCancel?.();
      return;
    }

    const title = course ? `Saved changes to ${input.courseCode}.` : `Created ${input.courseCode}.`;
    const saved = await action.run(
      () => api(course ? `${coursesPath}/${course.course_id}` : coursesPath, { method: course ? "PATCH" : "POST", body: payload }),
      title,
    );
    if (saved) {
      if (!course) form.reset();
      onChange(title);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      <fieldset disabled={action.busy} className="stack">
        {frozen && <p className="muted">This course has final grades. You can only change the deadline to a past date.</p>}
        <ProfilePicker role="instructor" current={course && { id: course.instructor_id, name: course.instructor }} disabled={fixedInstructor} />
        <label>Course code<input name="courseCode" required maxLength={50} defaultValue={previous.courseCode} disabled={frozen} /></label>
        <label>Title<input name="title" required maxLength={255} defaultValue={previous.title} disabled={frozen} /></label>
        <label>Credits<input name="creditHours" type="number" min={1} max={2147483647} required defaultValue={previous.creditHours} disabled={frozen} /></label>
        <label>Term<input name="term" required maxLength={50} placeholder="Fall 2026" defaultValue={previous.term} disabled={frozen} /></label>
        <label>Section<input name="section" required maxLength={10} defaultValue={previous.section ?? "001"} disabled={frozen} /></label>
        <label>
          Submission deadline (UTC)
          <input name="submissionDeadline" type="datetime-local" step={1} defaultValue={previous.submissionDeadline} />
          {!frozen && <span className="small muted">Leave blank for no deadline.</span>}
        </label>
        <div className="form-actions">
          <button type="submit">{action.busy ? "Saving…" : course ? "Save changes" : "Create course"}</button>
          {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>}
        </div>
      </fieldset>
    </form>
  );
}

function ReasonForm({ heading, actionLabel, path, message, enrolledAt, clearsDraft, onConflict, onChange, onCancel }: {
  heading: string;
  actionLabel: string;
  path: string;
  message: string;
  enrolledAt?: string;
  clearsDraft?: boolean;
  onConflict?: (error: ApiError) => void;
  onChange: (message: string) => void;
  onCancel: () => void;
}) {
  const action = useAction();
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { reasonInput.current?.focus(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    const saved = await action.run(async () => {
      try {
        await api(path, { method: "POST", body: { reason, enrolledAt } });
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) onConflict?.(error);
        throw error;
      }
    }, message);
    if (saved) onChange(message);
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h2>{heading}</h2>
      {enrolledAt && <p>{clearsDraft
        ? "Dropping this enrollment will clear its saved draft grade."
        : "Dropping this enrollment clears any saved draft grade."}</p>}
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      <fieldset className="stack" disabled={action.busy}>
        <label>Reason<textarea ref={reasonInput} name="reason" required maxLength={500} /></label>
        <div className="form-actions">
          <button type="submit">{action.busy ? "Saving…" : actionLabel}</button>
          <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}

export function RegistrarCourses() {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [cursors, setCursors] = useState<number[]>([]);
  const [edit, setEdit] = useState<Course | null>(null);
  const [archive, setArchive] = useState<Course | null>(null);
  const [message, setMessage] = useState("");
  const archiveButton = useRef<HTMLButtonElement>(null);
  const catalogHeading = useRef<HTMLDivElement>(null);
  const params = new URLSearchParams({ q: search.trim(), includeArchived: String(includeArchived) });
  const cursor = cursors.at(-1);
  if (term) params.set("term", term);
  if (cursor !== undefined) params.set("cursor", String(cursor));
  const { data, apiError, loading, refreshing, reload } = useApi<Catalog>(`${coursesPath}?${params}`);

  function saved(text: string) {
    if (archive) catalogHeading.current?.focus();
    setMessage(text);
    setEdit(null);
    setArchive(null);
    reload();
  }

  return (
    <section className="stack">
      <div ref={catalogHeading} tabIndex={-1}>
        <PageHeader title="Courses" subtitle="Manage courses at your university." />
      </div>
      <details className="card">
        <summary>Create course</summary>
        <CourseForm onChange={(text) => { setCursors([]); saved(text); }} />
      </details>
      {message && <StatusBanner kind="success" onDismiss={() => setMessage("")}>{message}</StatusBanner>}
      {edit && (
        <div className="card stack">
          <h2>Edit {edit.course_code}</h2>
          <CourseForm key={edit.course_id} course={edit} onChange={saved} onCancel={() => setEdit(null)} />
        </div>
      )}
      {archive && (
        <ReasonForm key={archive.course_id} heading={`Archive ${archive.course_code}`} actionLabel="Archive course"
          path={`${coursesPath}/${archive.course_id}/archive`} message={`Archived ${archive.course_code}.`}
          onChange={saved} onCancel={() => {
            setArchive(null);
            requestAnimationFrame(() => (archiveButton.current ?? catalogHeading.current)?.focus());
          }} />
      )}
      <div className="toolbar">
        <label>
          Search courses by code, title, or instructor
          <input type="search" value={search} maxLength={255} onChange={(event) => { setSearch(event.target.value); setCursors([]); }} />
        </label>
        <label>
          Term
          <select value={term} onChange={(event) => { setTerm(event.target.value); setCursors([]); }}>
            <option value="">All terms</option>
            {term && !data?.terms.includes(term) && <option value={term}>{term}</option>}
            {data?.terms.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label>
          <span>
            <input type="checkbox" checked={includeArchived} onChange={(event) => { setIncludeArchived(event.target.checked); setCursors([]); }} />{" "}
            Include archived courses
          </span>
        </label>
      </div>
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {({ courses, nextCursor }) => (
          <>
            {courses.length === 0 ? <p className="muted">No courses match your search.</p> : (
              <DataTable caption="University courses" columns={["Course", "Term", "Section", "Instructor", "Deadline", "Status", "Actions"]}>
                {courses.map((course) => (
                  <tr key={course.course_id}>
                    <th scope="row">{course.course_code}<div className="small">{course.title}</div></th>
                    <td>{course.term}</td>
                    <td>{course.section}</td>
                    <td>{course.instructor}</td>
                    <td>{course.submission_deadline ? formatUtc(course.submission_deadline) : "None"}</td>
                    <td>{course.archived_at ? "Archived" : course.open ? "Open" : "Closed"}</td>
                    <td className="table-actions">
                      <Link to={`${coursesPath}/${course.course_id}/roster`} aria-label={`Roster for ${course.course_code}`}>Roster</Link>
                      <button type="button" className="btn-secondary" disabled={refreshing || Boolean(edit || archive)}
                        aria-label={`Edit ${course.course_code}`} onClick={() => setEdit(course)}>Edit</button>
                      {!course.archived_at && (
                        <button type="button" className="btn-secondary" disabled={refreshing || Boolean(edit || archive)}
                          aria-label={`Archive ${course.course_code}`} onClick={(event) => {
                            archiveButton.current = event.currentTarget;
                            setArchive(course);
                          }}>Archive</button>
                      )}
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
            {(cursors.length > 0 || nextCursor !== null) && (
              <div className="form-actions">
                <button type="button" className="btn-secondary" disabled={cursors.length === 0}
                  onClick={() => setCursors(cursors.slice(0, -1))}>Previous page</button>
                <button type="button" className="btn-secondary" disabled={nextCursor === null}
                  onClick={() => { if (nextCursor !== null) setCursors([...cursors, nextCursor]); }}>Next page</button>
              </div>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}

function EnrollForm({ path, onChange }: { path: string; onChange: (message: string) => void }) {
  const action = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const studentId = Number(new FormData(form).get("profileId"));
    const message = "Student enrolled.";
    const saved = await action.run(() => api(path, { method: "POST", body: { studentId } }), message);
    if (saved) {
      form.reset();
      onChange(message);
    }
  }

  return (
    <details className="card">
      <summary>Enroll a student</summary>
      <form onSubmit={submit}>
        {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
        <fieldset className="stack" disabled={action.busy}>
          <ProfilePicker role="student" />
          <div><button type="submit">{action.busy ? "Enrolling…" : "Enroll"}</button></div>
        </fieldset>
      </form>
    </details>
  );
}

export function RegistrarCourseRoster() {
  const { courseId } = useParams();
  const path = `${coursesPath}/${courseId}/enrollments`;
  const [drop, setDrop] = useState<Enrollment | null>(null);
  const [message, setMessage] = useState("");
  const [dropError, setDropError] = useState<ApiError | null>(null);
  const dropButton = useRef<HTMLButtonElement>(null);
  const rosterHeading = useRef<HTMLDivElement>(null);
  const action = useAction();
  const { data, apiError, loading, refreshing, reload } = useApi<{ course: Course; enrollments: Enrollment[] }>(path);

  function saved(text: string) {
    if (drop) rosterHeading.current?.focus();
    setDrop(null);
    setMessage(text);
    reload();
  }

  function cancelDrop() {
    setDrop(null);
    requestAnimationFrame(() => (dropButton.current ?? rosterHeading.current)?.focus());
  }

  async function reenroll(row: Enrollment) {
    const message = `Re-enrolled ${row.first_name} ${row.last_name}.`;
    const enrolled = await action.run(() => api(path, { method: "POST", body: { studentId: row.student_id } }), message);
    if (enrolled) saved(message);
  }

  return (
    <section className="stack">
      <Link to={coursesPath}>Back to courses</Link>
      <div ref={rosterHeading} tabIndex={-1}>
        <PageHeader title={data ? `Roster for ${data.course.course_code}` : "Course roster"}
          subtitle={data && `${data.course.title} · ${data.course.term} · Section ${data.course.section}`} />
      </div>
      {message && <StatusBanner kind="success" onDismiss={() => setMessage("")}>{message}</StatusBanner>}
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      {dropError && <ErrorBanner error={dropError} onDismiss={() => setDropError(null)} />}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {({ course, enrollments }) => (
          <>
            {course.open ? <EnrollForm path={path} onChange={saved} /> : (
              <StatusBanner kind="info">{course.archived_at ? "This course is archived." : "The enrollment deadline has passed."}</StatusBanner>
            )}
            {drop && (
              <ReasonForm key={drop.student_id} heading={`Drop ${drop.first_name} ${drop.last_name}`} actionLabel="Drop student"
                path={`${path}/${drop.student_id}/drop`} message={`Dropped ${drop.first_name} ${drop.last_name}.`}
                enrolledAt={drop.enrolled_at} clearsDraft={!!drop.has_draft} onChange={saved} onCancel={cancelDrop}
                onConflict={(error) => {
                  rosterHeading.current?.focus();
                  setDropError(error);
                  setDrop(null);
                  reload();
                }} />
            )}
            {!enrollments.length ? <p className="muted">No students have enrolled in this course.</p> : (
              <DataTable caption="Course roster" columns={["Student", "NetID", "Status", "Enrolled", "Grade", "Actions"]}>
                {enrollments.map((row) => (
                  <tr key={row.student_id}>
                    <th scope="row">{row.first_name} {row.last_name}</th>
                    <td>{row.netid || "—"}</td>
                    <td>{row.dropped_at ? `Dropped · ${formatUtc(row.dropped_at)}` : "Enrolled"}</td>
                    <td>{formatUtc(row.enrolled_at)}</td>
                    <td>{row.has_final ? "Final" : row.has_draft ? "Draft" : "—"}</td>
                    <td className="table-actions">
                      {Boolean(course.open && !row.dropped_at && !row.has_final) && (
                        <button type="button" className="btn-secondary" disabled={refreshing || action.busy || drop !== null}
                          aria-label={`Drop ${row.first_name} ${row.last_name}`} onClick={(event) => {
                            dropButton.current = event.currentTarget;
                            setDropError(null);
                            setDrop(row);
                          }}>Drop</button>
                      )}
                      {Boolean(course.open && row.dropped_at && !row.has_final) && (
                        <button type="button" className="btn-secondary" disabled={refreshing || action.busy || drop !== null}
                          aria-label={`Re-enroll ${row.first_name} ${row.last_name}`} onClick={() => reenroll(row)}>Re-enroll</button>
                      )}
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
