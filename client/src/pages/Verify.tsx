// Screens 13-14 (Harsh): a verifier pastes a share link/token and sees the result.
import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useApi } from "../useApi";

interface Result {
  proof: { organization: string; createdAt: string; expiresAt: string; status: string };
  grades: {
    course_code: string;
    title: string;
    credit_hours: number;
    term: string;
    letter_grade: string;
    version_no: number;
    university_name: string;
  }[];
}

export function Verify() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(token ?? "");
  const { data, error, loading } = useApi<Result>(token ? `/public/proofs/${encodeURIComponent(token)}` : null);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Accept a full share link or just the token at the end of it.
    const value = input.trim().split("/").pop();
    if (value) navigate(`/verify/${encodeURIComponent(value)}`);
  }

  return (
    <section>
      <h1>Verify a proof</h1>
      <form className="row" onSubmit={onSubmit}>
        <input placeholder="Paste the share link or token" value={input} onChange={(e) => setInput(e.target.value)} />
        <button>Verify</button>
      </form>
      {loading && <p className="muted">Checking…</p>}
      {error && <p className="error">{error}</p>}
      {data && (
        <div className="card">
          <h2 className={data.proof.status === "Valid" ? "ok" : "error"}>{data.proof.status}</h2>
          <p className="muted">
            Shared with {data.proof.organization} · expires {data.proof.expiresAt}
          </p>
          {data.grades.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>University</th>
                  <th>Term</th>
                  <th>Course</th>
                  <th>Grade</th>
                  <th>Checkpoint</th>
                </tr>
              </thead>
              <tbody>
                {data.grades.map((g) => (
                  <tr key={`${g.term}-${g.course_code}`}>
                    <td>{g.university_name}</td>
                    <td>{g.term}</td>
                    <td>
                      {g.course_code}: {g.title}
                    </td>
                    <td>{g.letter_grade}</td>
                    <td>v{g.version_no}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
