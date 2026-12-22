#!/bin/sh
# Runs once, when the PostgreSQL container starts with an empty data directory
# (docker-entrypoint-initdb.d). Creates the role and database Lidmaat uses: the role owns its
# own database and nothing else. No superuser, so a bug or a compromised package in the app
# cannot read other databases, change server settings or run programs on the server.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres --set=password="$LIDMAAT_DB_PASSWORD" <<'SQL'
CREATE ROLE lidmaat LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'password';
CREATE DATABASE lidmaat OWNER lidmaat;
REVOKE ALL ON DATABASE lidmaat FROM PUBLIC;
SQL
