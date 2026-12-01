import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Download, type Locator, type Page, type Request } from "@playwright/test";
import { baseURL, lockoutThreshold } from "../environment";

const rosterCourse = "CS-UY 2124";
const correctionCourse = "MA-UY 2314";
const correctionTerm = "Spring 2026";
const correctionReason = "Final exam rubric points restored in Playwright review.";
const sampleProof = "/verify#t=demo-token-1";

const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name });
const mainNav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const transcript = (page: Page) => page.getByRole("table", { name: "Your courses and grades" });
const registry = (page: Page) => page.getByRole("table", { name: /Published Merkle checkpoints/ });
const roster = (page: Page) => page.getByRole("table", { name: `Roster for ${rosterCourse}` });
const ledger = (page: Page) => page.getByRole("table", { name: "Grade ledger" });

async function signIn(page: Page, username: "student1" | "instructor1" | "registrar1", homeHeading: string) {
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(`${username}-demo`);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(heading(page, homeHeading)).toBeVisible();
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(heading(page, "Sign in")).toBeVisible();
}

async function expectVerified(page: Page, courses: RegExp[]) {
  await expect(page.getByRole("heading", { level: 2, name: "Valid proof", exact: true })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(courses.length);
  for (const name of courses) {
    await expect(page.getByRole("article").getByRole("heading", { level: 3, name })).toBeVisible();
  }
}

async function readDownload(download: Download, filename: string) {
  expect(download.suggestedFilename()).toBe(filename);
  expect(await download.failure()).toBeNull();
  return readFile(await download.path(), "utf8");
}

test.describe("Landing and public", () => {
  test("landing links to a registry with published roots", async ({ page }) => {
    await page.goto("/");
    await expect(heading(page, "Grades anyone can verify")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open sample proof" })).toHaveAttribute("href", sampleProof);
    await page.getByRole("link", { name: "Browse registry" }).click();
    await expect(heading(page, "Checkpoint registry")).toBeVisible();
    await expect(registry(page).getByRole("columnheader", { name: "Root hash" })).toBeVisible();
    for (const term of ["Fall 2025", "Spring 2026"]) {
      const nyuCheckpoint = registry(page).getByRole("row")
        .filter({ has: page.getByRole("cell", { name: /New York University|NYU Tandon/ }) })
        .filter({ has: page.getByRole("cell", { name: term, exact: true }) })
        .filter({ has: page.getByRole("cell", { name: "v1", exact: true }) });
      await expect(nyuCheckpoint.getByRole("button", { name: /^Copy root hash [a-f0-9]{16}$/ })).toBeVisible();
    }
  });

  test("fragment proof verifies without including its token in request URLs", async ({ page }) => {
    const requestUrls: string[] = [];
    page.on("request", (request) => requestUrls.push(request.url()));
    await page.goto(sampleProof);
    await expectVerified(page, [/^CS-UY 1114:/, /^CS-UY 1134:/]);
    expect(requestUrls.some((url) => new URL(url).pathname === "/api/public/proofs/lookup")).toBe(true);
    expect(requestUrls.filter((url) => url.includes("demo-token-1"))).toEqual([]);
  });

  test("unknown proof token shows an error and no grades", async ({ page }) => {
    await page.goto("/verify#t=playwright-unknown-token");
    await expect(page.getByRole("alert")).toContainText("No proof found for this proof link");
    await expect(page.getByRole("article")).toHaveCount(0);
  });

  test("legacy proof path redirects to the fragment and verifies", async ({ page }) => {
    await page.goto("/verify/demo-token-1");
    await expect(page).toHaveURL(/\/verify#t=demo-token-1$/);
    await expectVerified(page, [/^CS-UY 1114:/, /^CS-UY 1134:/]);
  });
});

test.describe("Student", () => {
  test("signs in, sees CS-UY courses and GPA, and adds and deletes a phone number", async ({ page }, { retry }) => {
    await signIn(page, "student1", "My transcript");
    for (const code of ["CS-UY 1114", "CS-UY 1134", rosterCourse]) {
      await expect(transcript(page).getByRole("link", { name: new RegExp(`^${code}:`) })).toBeVisible();
    }
    await expect(page.getByRole("list", { name: "Summary" }).getByRole("listitem").filter({ hasText: /^\d+\.\d{2} GPA$/ })).toBeVisible();

    const phones = page.getByRole("region", { name: "Contact phone numbers" });
    const phone = retry ? "+1 202-555-0148" : "+1 202-555-0147";
    const entry = phones.getByRole("listitem").filter({ hasText: phone });
    await expect(entry).toHaveCount(0);
    await phones.getByLabel("New phone number").fill(phone);
    await phones.getByRole("button", { name: "Add number" }).click();
    await expect(entry).toBeVisible();
    await entry.getByRole("button", { name: "Delete", exact: true }).click();
    await entry.getByRole("button", { name: "Yes, delete" }).click();
    await expect(phones.getByRole("status")).toContainText(`Deleted ${phone}`);
    await expect(entry).toHaveCount(0);
  });

  test("shares a grade, verifies it in a signed-out context, revokes the link, and signs out", async ({ page, browser }) => {
    await signIn(page, "student1", "My transcript");
    await page.getByRole("link", { name: "Share grades", exact: true }).click();
    await page.getByRole("checkbox", { name: /^CS-UY 1134:/ }).check();
    const id = randomUUID();
    const organization = `Playwright verifier ${id}`;
    await page.getByRole("combobox", { name: "Organization", exact: true }).selectOption({ label: "Other organization…" });
    await page.getByLabel("Organization name").fill(organization);
    await page.getByLabel("Contact email").fill(`${id}@example.test`);
    await page.getByRole("button", { name: "Create proof link" }).click();
    await expect(heading(page, "Your proof link is ready")).toBeVisible();
    const link = page.getByRole("link", { name: "Open as a verifier" });
    await expect(link).toHaveAttribute("href", /\/verify#t=[\w-]+$/);
    const proofUrl = (await link.getAttribute("href"))!;
    expect(new URL(proofUrl).origin).toBe(baseURL);

    const guest = await browser.newContext();
    try {
      const verifier = await guest.newPage();
      await verifier.goto(proofUrl);
      await expect(verifier.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
      await expectVerified(verifier, [/^CS-UY 1134:/]);

      await page.getByRole("link", { name: "See all my proof links" }).click();
      await expect(heading(page, "My proof links")).toBeVisible();
      const row = page.getByRole("table", { name: "Your proof links" }).getByRole("row", { name: new RegExp(organization) });
      await row.getByRole("button", { name: "Revoke", exact: true }).click();
      await row.getByRole("button", { name: "Yes, revoke" }).click();
      await expect(row.getByRole("cell", { name: "Revoked", exact: true })).toBeVisible();

      await verifier.reload();
      await expect(verifier.getByRole("heading", { level: 2, name: "Proof link revoked" })).toBeVisible();
      await expect(verifier.getByRole("article")).toHaveCount(0);
    } finally {
      await guest.close();
    }
    await signOut(page);
  });
});

test.describe("Instructor", () => {
  test("saves a draft grade in an open roster and downloads the CSV template", async ({ page }) => {
    await signIn(page, "instructor1", "My courses");
    await expect(page.getByText("Salim Arfoui · Instructor", { exact: true })).toBeVisible();
    const course = page.getByRole("table", { name: /Courses you teach/ }).getByRole("row", { name: new RegExp(rosterCourse) });
    await expect(course.getByText("Open", { exact: true })).toBeVisible();
    await course.getByRole("link", { name: "Enter grades" }).click();
    const grade = roster(page).getByRole("combobox", { name: "Grade for Omar Haddad" });
    const letter = (await grade.inputValue()) === "B+" ? "A" : "B+";
    await grade.selectOption(letter);
    await page.getByRole("button", { name: "Save drafts", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Drafts saved. Students cannot see them." })).toBeVisible();
    await page.reload();
    await expect(grade).toHaveValue(letter);
    await expect(roster(page).getByRole("row", { name: /Haddad, Omar/ }).getByText("Draft", { exact: true })).toBeVisible();

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV template" }).click();
    const csv = await readDownload(await download, "CS-UY_2124-grades-template.csv");
    expect(csv.trim().split(/\r?\n/)).toEqual(["netid,letter_grade", "oh0001,"]);
  });
});

test.describe.serial("Instructor to registrar correction and publication", () => {
  // Approval and publication persist across attempts. A new suite run resets the database.
  test.describe.configure({ retries: 0 });

  test("instructor requests a correction to a sealed grade", async ({ page }) => {
    await signIn(page, "instructor1", "My courses");
    await mainNav(page).getByRole("link", { name: "Corrections" }).click();
    await expect(heading(page, "Grade corrections")).toBeVisible();
    await page.getByRole("combobox", { name: "Grade to correct" }).selectOption({ label: `${correctionCourse} (${correctionTerm}) · Haddad, Omar · B+` });
    await expect(page.getByLabel("Current grade")).toHaveValue("B+");
    await page.getByRole("combobox", { name: "Corrected grade" }).selectOption("A");
    await page.getByLabel(/^Reason/).fill(correctionReason);
    await page.getByRole("button", { name: "Send request" }).click();
    const request = page.getByRole("table", { name: "Your correction requests" }).getByRole("row").filter({ hasText: correctionReason });
    await expect(request.getByText("Waiting for registrar", { exact: true })).toBeVisible();
  });

  test("registrar approves the request", async ({ page }) => {
    await signIn(page, "registrar1", "Registrar dashboard");
    await mainNav(page).getByRole("link", { name: "Corrections" }).click();
    await expect(heading(page, "Correction requests")).toBeVisible();
    const request = page.getByRole("article").filter({ hasText: correctionReason });
    await expect(request.getByText(/Omar Haddad · requested by Salim Arfoui/)).toBeVisible();
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(`Approved. The ${correctionCourse} grade for Omar Haddad is now A.`);
    await expect(request).toHaveCount(0);
  });

  test("registrar publishes waiting grades and finds the new root in the registry", async ({ page }) => {
    await signIn(page, "registrar1", "Registrar dashboard");
    await mainNav(page).getByRole("link", { name: "Publish" }).click();
    const term = page.getByRole("table", { name: "Terms and their checkpoints" }).getByRole("row").filter({
      has: page.getByRole("cell", { name: correctionTerm, exact: true }),
    });
    await term.getByRole("button", { name: "Publish v2" }).click();
    const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/registrar/publish" && res.request().method() === "POST");
    await term.getByRole("button", { name: "Yes, seal and publish" }).click();
    const publishedResponse = await response;
    expect(publishedResponse.status()).toBe(201);
    const { root_hash: rootHash } = await publishedResponse.json();
    expect(rootHash).toMatch(/^[a-f0-9]{64}$/);
    const rootPrefix = rootHash.slice(0, 16);
    const published = page.getByRole("status").filter({ hasText: `Published ${correctionTerm} v2:` });
    await expect(published).toContainText(`root ${rootPrefix}…`);
    await published.getByRole("link", { name: "See it in the registry" }).click();
    const checkpoint = registry(page).getByRole("row").filter({ has: page.getByRole("cell", { name: "v2", exact: true }) });
    await expect(checkpoint.getByRole("cell", { name: correctionTerm })).toBeVisible();
    await checkpoint.getByText(`${rootPrefix}…`, { exact: true }).click();
    await expect(checkpoint.getByText(rootHash, { exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Term", exact: true })).toHaveValue(correctionTerm);
  });
});

test("Registrar searches and filters the ledger and downloads the filtered CSV", async ({ page }) => {
  await signIn(page, "registrar1", "Registrar dashboard");
  await mainNav(page).getByRole("link", { name: "Ledger", exact: true }).click();
  await expect(heading(page, "Grade ledger")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search", exact: true }).fill("CS-UY 1114");
  await expect(page.getByRole("status")).toContainText(/matching “CS-UY 1114”/);
  await expect(ledger(page).getByRole("row").filter({ hasText: "CS-UY 1114" })).toHaveCount(2);
  await page.getByRole("combobox", { name: "Term", exact: true }).selectOption("Fall 2025");
  await page.getByRole("combobox", { name: "Entry type" }).selectOption("Correction");
  await expect(page.getByRole("status")).toHaveText("1 entry matching “CS-UY 1114” in Fall 2025 (Correction)");
  const result = ledger(page).getByRole("row").filter({ hasText: "CS-UY 1114" });
  await expect(result).toHaveCount(1);
  await expect(result.getByRole("cell", { name: /Correction/ })).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  const csv = await readDownload(await download, "sigil-ledger-CS-UY_1114-Fall_2025.csv");
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  expect(header).toContain("course_code,term,letter_grade,entry_type");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain('"CS-UY 1114","Fall 2025","A","Correction"');
});

test.describe("Access control in the browser", () => {
  test("student is redirected from staff pages and staff APIs return 403", async ({ page }) => {
    await signIn(page, "student1", "My transcript");
    for (const { url, api, title, table } of [
      { url: "/registrar/ledger", api: "/api/registrar/ledger", title: "Grade ledger", table: "Grade ledger" },
      { url: "/instructor/courses/11", api: "/api/instructor/courses/11/roster", title: /^(Enter grades|CS-UY 2124:)/, table: `Roster for ${rosterCourse}` },
    ]) {
      const pageRequests: string[] = [];
      const listen = (request: Request) => pageRequests.push(new URL(request.url()).pathname);
      page.on("request", listen);
      await page.goto(url);
      await expect(page).toHaveURL(/\/student$/);
      await expect(transcript(page)).toBeVisible();
      await expect(heading(page, title)).toHaveCount(0);
      await expect(page.getByRole("table", { name: table, includeHidden: true })).toHaveCount(0);
      page.off("request", listen);
      expect(pageRequests.filter((path) => /^\/api\/(instructor|registrar)\//.test(path))).toEqual([]);

      const response = await page.request.get(api);
      expect(response.status()).toBe(403);
      expect(await response.json()).toMatchObject({ error: "You do not have access to this page" });
    }
  });

  test("signed-out visitor is redirected to sign-in", async ({ page }) => {
    await page.goto("/student");
    await expect(page).toHaveURL(/\/login$/);
    await expect(heading(page, "Sign in")).toBeVisible();
    await expect(transcript(page)).toHaveCount(0);
  });
});

test.describe("Session security", () => {
  test("repeated bad passwords lock a nonexistent throwaway username", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username", { exact: true }).fill(`e2e-ghost-${randomUUID()}`);
    await page.getByLabel("Password", { exact: true }).fill("wrong-password-for-playwright");
    for (let attempt = 1; attempt <= lockoutThreshold; attempt++) {
      const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/auth/login" && res.request().method() === "POST");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const locked = attempt === lockoutThreshold;
      expect((await response).status()).toBe(locked ? 423 : 401);
      await expect(page.getByRole("alert")).toContainText(locked ? /account is locked.+Try again in \d+ minutes?/ : "Wrong username or password");
    }
  });

  test("back navigation and reload after logout cannot show protected data", async ({ page }) => {
    await signIn(page, "student1", "My transcript");
    await expect(transcript(page)).toBeVisible();
    await signOut(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    await expect(heading(page, "Sign in")).toBeVisible();
    await expect(transcript(page)).toHaveCount(0);
    await page.reload();
    await expect(heading(page, "Sign in")).toBeVisible();
    await expect(transcript(page)).toHaveCount(0);
    expect((await page.request.get("/api/student/transcript")).status()).toBe(401);
  });
});

async function checkPageStructure(page: Page, url: string, title: string | RegExp, ready?: Locator) {
  await test.step(url, async () => {
    await page.goto(url);
    await expect(heading(page, title)).toBeVisible();
    if (ready) await expect(ready).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    const duplicateIds = await page.locator("[id]").evaluateAll((elements) => {
      const ids = elements.map((element) => element.id);
      return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    });
    expect(duplicateIds, `Duplicate IDs on ${url}`).toEqual([]);
  });
}

test.describe("Accessibility smoke", () => {
  test("public pages have one h1 and unique IDs", async ({ page }) => {
    await checkPageStructure(page, "/", "Grades anyone can verify");
    await checkPageStructure(page, "/login", "Sign in");
    await checkPageStructure(page, "/verify", "Verify a proof");
    await checkPageStructure(page, sampleProof, "Verify a proof", page.getByRole("heading", { level: 2, name: "Valid proof" }));
    await checkPageStructure(page, "/registry", "Checkpoint registry", registry(page));
  });

  test("student pages have one h1 and unique IDs", async ({ page }) => {
    await signIn(page, "student1", "My transcript");
    await checkPageStructure(page, "/student", "My transcript", transcript(page));
    await checkPageStructure(page, "/student/courses/1", "CS-UY 1114 grade history");
    await checkPageStructure(page, "/student/proofs", "My proof links", page.getByRole("table", { name: "Your proof links" }));
    await checkPageStructure(page, "/student/proofs/new", "Share grades", page.getByRole("combobox", { name: "Organization", exact: true }));
  });

  test("instructor pages have one h1 and unique IDs", async ({ page }) => {
    await signIn(page, "instructor1", "My courses");
    await checkPageStructure(page, "/instructor", "My courses", page.getByRole("table", { name: /Courses you teach/ }));
    await checkPageStructure(page, "/instructor/courses/11", /^CS-UY 2124:/, roster(page));
    await checkPageStructure(page, "/instructor/corrections", "Grade corrections", page.getByRole("combobox", { name: "Grade to correct" }));
  });

  test("registrar pages have one h1 and unique IDs", async ({ page }) => {
    await signIn(page, "registrar1", "Registrar dashboard");
    await checkPageStructure(page, "/registrar", "Registrar dashboard", page.getByRole("table", { name: "Grades by term" }));
    await checkPageStructure(page, "/registrar/corrections", "Correction requests", page.getByRole("heading", { name: /Waiting for your decision/ }));
    await checkPageStructure(page, "/registrar/publish", "Publish a checkpoint", page.getByRole("table", { name: "Terms and their checkpoints" }));
    await checkPageStructure(page, "/registrar/ledger", "Grade ledger", ledger(page));
  });
});
