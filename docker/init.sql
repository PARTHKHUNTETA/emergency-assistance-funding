-- Runs once, when the data volume is first initialised.
-- POSTGRES_DB already creates `eaf` (dev and demo); this adds the separate test database.
CREATE DATABASE eaf_test OWNER eaf;
