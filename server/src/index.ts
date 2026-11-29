import { createApp } from "./app.js";
import { config, DEMO_SIGNING_SECRET } from "./config.js";
import { startJobs } from "./jobs.js";

if (config.isProduction && config.signingSecret === DEMO_SIGNING_SECRET) {
  console.warn("SIGNING_SECRET is not set: checkpoints are signed with the public demo key.");
}

createApp().listen(config.port, () => {
  console.log(`Sigil running on port ${config.port}`);
  startJobs();
});
