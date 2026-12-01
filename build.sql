-- Rebuilds the whole database from scratch. Run from the repo root:
--   mysql -u <user> -p < build.sql
-- 04_queries is NOT run here (those are the app's queries, run them by hand to test).

DROP DATABASE IF EXISTS sigil;
CREATE DATABASE sigil;
USE sigil;
SET SESSION time_zone = '+00:00';

-- 1. Tables (order matters: referenced tables first)
SOURCE sql/01_create/1_khalid.sql;
SOURCE sql/01_create/2_mohammad.sql;
SOURCE sql/01_create/3_pratyush.sql;
SOURCE sql/01_create/4_ui_support.sql;
SOURCE sql/01_create/5_views.sql;
SOURCE sql/01_create/6_app_user.sql;
SOURCE sql/01_create/7_platform.sql;
CREATE TABLE sessions (
    session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
    expires INT UNSIGNED NOT NULL,
    data MEDIUMTEXT COLLATE utf8mb4_bin
) DEFAULT CHARACTER SET utf8mb4;

-- 2. Advanced commands (before data, so triggers/checks validate the seed rows)
SOURCE sql/02_advanced/harsh.sql;
SOURCE sql/02_advanced/ui_workflows.sql;
SOURCE sql/02_advanced/platform.sql;
SOURCE sql/02_advanced/checkpoint_recovery.sql;

-- 3. Seed data
SOURCE sql/03_seed/1_khalid.sql;
SOURCE sql/03_seed/2_mohammad.sql;
SOURCE sql/03_seed/3_pratyush.sql;
SOURCE sql/03_seed/4_ui_support.sql;
SOURCE sql/03_seed/5_app_user.sql;
SOURCE sql/03_seed/public_verifiers.sql;
