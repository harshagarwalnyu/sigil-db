# Sigil browser tests

Run from the repository root with Node 26, npm, Chromium installed through Playwright, and a disposable MySQL 8.4 instance listening on `127.0.0.1:3403`. The suite connects as `root` with an empty password and resets the `sigil` schema on every run. Use a dedicated instance for the suite and leave app port `3471` free.

```sh
npm ci
npx playwright install chromium
docker run --rm -d --name sigil-e2e-mysql -p 127.0.0.1:3403:3306 \
  -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=sigil \
  mysql:8.4 --log-bin-trust-function-creators=1
```

The Docker command is an example for a POSIX shell. If MySQL is already running on port `3403`, use that instance. Wait for the database to accept TCP connections. With Docker, check readiness with `docker exec sigil-e2e-mysql mysqladmin ping -h 127.0.0.1 --protocol=tcp -uroot`.

```sh
npm run test:e2e
npx playwright show-report e2e/playwright-report
```

Playwright builds and starts the real Express app, which serves the built React client. To run a subset with the same fresh reset, use `npm run test:e2e -- --grep "Session security"`. The instructor-to-registrar correction and publication tests share state, so select that entire group when filtering.

CI installs Chromium and its OS dependencies and uploads the HTML report on failure. The suite runs separately from `npm test`. If you started the example database, stop it with `docker stop sigil-e2e-mysql`.
