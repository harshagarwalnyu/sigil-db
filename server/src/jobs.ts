// Background work for the single web dyno:
// - every 10 minutes, mark proofs past their expiry as 'expired' (backs up the MySQL event)
// - every minute, deliver new student notifications (email when SMTP_URL is set, else log)
import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config.js";
import { pool, query } from "./db.js";

interface PendingNotification {
  notification_id: number;
  kind: "grade_published" | "grade_corrected";
  email: string;
  first_name: string | null;
  course_code: string;
  title: string;
  letter_grade: string;
}

let mailer: Transporter | null = null;

export async function expireProofs(): Promise<number> {
  const [sets] = await pool.execute("CALL expire_proofs()");
  const first = (sets as { expired: number }[][])[0];
  return Number(first?.[0]?.expired ?? 0);
}

export async function reapLoginAttempts(): Promise<number> {
  const [result] = await pool.execute(
    `DELETE FROM LOGIN_ATTEMPT
     WHERE reap_after <= NOW() AND (locked_until IS NULL OR locked_until <= NOW())
     ORDER BY reap_after LIMIT 500`,
  );
  return (result as { affectedRows: number }).affectedRows;
}

export async function deliverNotifications(limit = 20): Promise<number> {
  const pending = await query<PendingNotification>(
    `SELECT n.notification_id, n.kind, s.email, s.first_name, c.course_code, c.title, g.letter_grade
     FROM NOTIFICATION n
     JOIN STUDENT s ON s.student_id = n.student_id
     JOIN GRADE g ON g.grade_id = n.grade_id
     JOIN COURSE c ON c.course_id = g.course_id
     WHERE n.sent_at IS NULL
     ORDER BY n.notification_id
     LIMIT ?`,
    [limit],
  );
  let delivered = 0;
  for (const n of pending) {
    const channel = config.smtpUrl ? "email" : "log";
    // Claim the row first, so a notification is never sent twice.
    const [claim] = await pool.execute(
      "UPDATE NOTIFICATION SET sent_at = NOW(), channel = ? WHERE notification_id = ? AND sent_at IS NULL",
      [channel, n.notification_id],
    );
    if ((claim as { affectedRows: number }).affectedRows !== 1) continue;
    const subject =
      n.kind === "grade_published"
        ? `Your ${n.course_code} grade is published`
        : `Your ${n.course_code} grade was corrected`;
    if (config.smtpUrl) {
      mailer ??= nodemailer.createTransport(config.smtpUrl);
      try {
        // Generic on purpose: the grade itself is not emailed; the student signs in to see it.
        await mailer.sendMail({
          from: config.mailFrom,
          to: n.email,
          subject,
          text: `Hi ${n.first_name ?? "there"},\n\n${subject} (${n.course_code} ${n.title}). Sign in to Sigil to see it or share a proof.\n`,
        });
      } catch (err) {
        // Release the claim so the next run retries it.
        await pool.execute("UPDATE NOTIFICATION SET sent_at = NULL, channel = NULL WHERE notification_id = ?", [
          n.notification_id,
        ]);
        throw err;
      }
    } else {
      // No SMTP configured: note it in the log (without the email address).
      console.log(JSON.stringify({ level: "info", msg: "notification", id: n.notification_id, kind: n.kind }));
    }
    delivered++;
  }
  return delivered;
}

function every(ms: number, task: () => Promise<unknown>, name: string) {
  const run = () =>
    task().catch((err: Error) => console.error(JSON.stringify({ level: "error", job: name, message: err.message })));
  void run();
  setInterval(run, ms).unref();
}

export function startJobs(): void {
  every(10 * 60 * 1000, expireProofs, "expire_proofs");
  every(60 * 1000, deliverNotifications, "notifications");
  every(60 * 1000, reapLoginAttempts, "login_attempts");
}
