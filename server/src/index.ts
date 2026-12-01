import { createApp } from "./app.js";
import { config } from "./config.js";
import { startJobs } from "./jobs.js";

createApp().listen(config.port, () => {
  console.log(`Sigil running on port ${config.port}`);
  startJobs();
});
