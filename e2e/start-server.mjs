import { createApp } from "../server/dist/app.js";
import { config } from "../server/dist/config.js";
import { startJobs } from "../server/dist/jobs.js";

createApp().listen(config.port, "127.0.0.1").once("listening", () => {
  startJobs();
  process.send("listening");
});
