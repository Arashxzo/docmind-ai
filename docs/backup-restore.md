# Deployment, backup, restore, and upgrades

The production Docker Compose stack uses three services: `app`, `postgres`, and `rustfs`. PostgreSQL and RustFS data are stored in the named volumes `docmind_postgres_data` and `docmind_rustfs_data`; stopping or recreating a container does not remove these volumes. The app applies pending Drizzle migrations on startup after PostgreSQL is healthy.

The Compose database and RustFS images and the Dockerfile's Node.js base image are pinned by multi-platform image digest. Digest pinning makes deployments reproducible but does not automatically pick up upstream security updates; update the pinned digests deliberately after reviewing and testing new images.

## Production deployment

1. Copy `.env.example` to `.env`, replace every placeholder, and set `APP_URL` and `BETTER_AUTH_URL` to the canonical public origin. Use unique URL-safe random values for database and S3 passwords; keep `.env` private.
2. Build and start:

   ```sh
   docker compose up -d --build
   docker compose ps
   docker compose logs -f app
   ```

3. Configure an HTTPS reverse proxy to `127.0.0.1:3000`. PostgreSQL and RustFS ports are not published in the production Compose configuration. The app waits for PostgreSQL and the RustFS health endpoint, migrates the database, and then runs the production Next.js server.

To stop services without removing persistent data:

```sh
docker compose down
```

Do not use `docker compose down -v` for normal stopping or upgrades; it deletes the named data volumes.

## PostgreSQL backup

These commands use POSIX shell quoting and work with the Compose service name. They create the dump inside the Postgres container, then copy it to the host without passing binary dump data through shell redirection:

```sh
mkdir -p backups
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom -f /tmp/docmind.dump'
docker compose cp postgres:/tmp/docmind.dump ./backups/docmind.dump
docker compose exec -T postgres rm -f /tmp/docmind.dump
```

Keep the dump private and encrypt it at rest. For a database-consistent backup with corresponding object data, stop application writes first as described under [consistent backups](#consistent-database-and-object-backups).

## RustFS document-object backup

The RustFS data volume is not published to the host. For a portable offline archive, stop the app and RustFS, then archive the RustFS container's mounted volume. These commands use POSIX shell syntax and require a `busybox:1.36` image (pulled on first use):

```sh
mkdir -p backups
docker compose stop app rustfs
RUSTFS_CONTAINER="$(docker compose ps -a -q rustfs)"
docker run --rm --volumes-from "$RUSTFS_CONTAINER" \
  --mount "type=bind,source=$PWD/backups,target=/backup" \
  busybox:1.36 tar -czf /backup/rustfs-data.tar.gz -C /data .
docker compose start rustfs
```

Keep the RustFS archive private. This backs up RustFS's data volume; it is not a portable export between arbitrary S3 providers. For external S3-compatible storage, use that provider's supported bucket replication or backup tooling and retain its credentials separately.

## Consistent database and object backups

PostgreSQL rows refer to object keys in S3 storage. Back up both systems from the same quiet period:

1. Stop the app to prevent document or metadata writes: `docker compose stop app`.
2. Create the PostgreSQL dump using the commands above.
3. Stop RustFS and archive the object volume using the commands above.
4. Restart RustFS and the app: `docker compose start rustfs app`.

The app can be unavailable while these offline snapshots are made. Keep the database dump, object archive, `.env` secrets, and notes about the app/image version together in protected backup storage.

## Restore

Restore into a **separate, empty Compose project/database and object volume** first; validate it before switching users to it. Do not restore over a live volume or add `--clean` to `pg_restore`.

1. Start empty services under a separate Compose project name, for example:

   ```sh
   docker compose -p docmind-restore up -d postgres rustfs
   ```

   Compose will create separate project-prefixed data volumes. Ensure the restore project uses the intended `.env` file and credentials.

2. Copy the database dump into the new PostgreSQL container and restore it into the initially empty configured database:

   ```sh
   docker compose -p docmind-restore cp ./backups/docmind.dump postgres:/tmp/docmind.dump
   docker compose -p docmind-restore exec -T postgres pg_restore \
     --no-owner -U docmind -d docmind /tmp/docmind.dump
   docker compose -p docmind-restore exec -T postgres rm -f /tmp/docmind.dump
   ```

   Replace `docmind` with the configured `POSTGRES_USER`/`POSTGRES_DB` if they differ. If the dump was made with another database name, create an empty target database first.

3. Stop the restore project's RustFS container and extract the volume archive into its empty `/data` volume:

   ```sh
   docker compose -p docmind-restore stop rustfs
   RUSTFS_CONTAINER="$(docker compose -p docmind-restore ps -a -q rustfs)"
   docker run --rm --volumes-from "$RUSTFS_CONTAINER" \
     --mount "type=bind,source=$PWD/backups,target=/backup" \
     busybox:1.36 tar -xzf /backup/rustfs-data.tar.gz -C /data
   docker compose -p docmind-restore start rustfs
   ```

4. Start the app and validate sign-in, document listing, and file access. If the original app is still bound to host port `3000`, stop it while validating the restore or temporarily change the app port mapping in the Compose file:

   ```sh
   docker compose -p docmind-restore up -d --build app
   docker compose -p docmind-restore ps
   ```

The database and objects must come from matching backups. Retain the original `BETTER_AUTH_SECRET` and `CREDENTIAL_ENCRYPTION_KEY` (or the derived-key source secret); changing them can invalidate sessions or make encrypted provider credentials unreadable. Keep the original deployment untouched until the restored instance is verified.

## Upgrades and migrations

1. Read release notes and back up both PostgreSQL and object data.
2. Pull the intended source revision, then rebuild and start:

   ```sh
   git pull
   docker compose up -d --build
   docker compose ps
   docker compose logs -f app
   ```

3. The app waits for a healthy PostgreSQL service and runs `drizzle-kit migrate` before starting Next.js. Drizzle records applied migrations and skips them on later starts. Review migration changes and keep a tested backup before upgrading; do not run `drizzle-kit push` in production.

Changing the Postgres major version or RustFS storage format is a separate data migration and should not be done merely by changing an image tag. Follow the relevant upstream upgrade instructions and test against a copy of the data first.
