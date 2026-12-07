# Sigil browser tests

Run from the repository root with Node 26, npm, Chromium installed through Playwright, and a dedicated local MySQL 8.4 instance. The suite connects as `root` with an empty password on port `3400` by default. Set `E2E_DB_PORT` to use another port. The host defaults to `127.0.0.1` and can be selected with `E2E_DB_HOST` or `DB_HOST`. The suite accepts only `127.0.0.1`, `localhost`, and `::1`. Leave app port `3471` free.

Each run creates its own `sigil_e2e_<timestamp>_<random>` schema, seeds it before starting Express, and drops it during Playwright's global teardown. Both `db:setup` and Express receive the generated name through `DB_NAME`. The setup uses the same SQL loader as JawsDB, which skips the database-level statements in `build.sql`. The separate grants script hardcodes `sigil.*` and is unnecessary for the E2E root account.

```sh
npm ci
npx playwright install chromium
docker run --rm -d --name sigil-e2e-mysql -p 127.0.0.1:3400:3306 \
  -e MYSQL_ALLOW_EMPTY_PASSWORD=yes \
  mysql:8.4 --log-bin-trust-function-creators=1
```

The Docker command is an example for a POSIX shell. Wait for the database to accept TCP connections. With Docker, check readiness with `docker exec sigil-e2e-mysql mysqladmin ping -h 127.0.0.1 --protocol=tcp -uroot`.

```sh
npm run test:e2e
npx playwright show-report e2e/playwright-report
```

Express serves the built React client. A filtered run also provisions a fresh schema. For example, run publication on its own with `npm run test:e2e -- --grep "registrar publishes waiting grades"`.

CI sets `E2E_DB_PORT` to the published MySQL service port, installs Chromium and its OS dependencies, and uploads the HTML report on failure. The suite runs separately from `npm test`. If you started the example database, stop it with `docker stop sigil-e2e-mysql`.
