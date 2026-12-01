import { createApp } from "./app.js";
import { config } from "./config.js";
import { startJobs } from "./jobs.js";

const sharedAccounts = [
  config.publisherDb ? null : "publisher (PUBLISHER_DATABASE_URL)",
  config.sessionDb ? null : "sessions (SESSION_DATABASE_URL)",
].filter(Boolean);
if (sharedAccounts.length) {
  console.warn(`Shared database account mode: ${sharedAccounts.join(" and ")} use the main account with reduced privilege isolation.`);
}

createApp().listen(config.port, () => {
  console.log(`Sigil running on port ${config.port}`);
  startJobs();
});
