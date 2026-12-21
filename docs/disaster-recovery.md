# Disaster Recovery

1. Declare the incident and freeze new run creation.
2. Provision the approved production image by immutable digest.
3. Restore PostgreSQL from the latest verified backup and apply migrations with `pnpm db:migrate`.
4. Validate the backup manifest checksum before restoring object storage.
5. Restore evidence objects, then verify content hashes and retention metadata.
6. Restore Temporal namespace configuration and resume workers only after database readiness is green.
7. Run tenant-isolation, health, and contract checks against the restored environment.
8. Resume traffic gradually and monitor failed runs, webhook retries, and database error rates.

## Point-in-time restore rehearsal

`PointInTimeRestoreRehearsal` (`packages/platform/src/operations/recovery.ts`)
rehearses a PostgreSQL restore to a selected timestamp in an isolated target.
The repository ships no database driver: supply a `PointInTimeRestoreDriver`
that calls your platform's restore, inspection, and removal operations.

1. Record a validation checkpoint for the chosen timestamp: the schema
   version and exact row counts for up to 200 tables.
2. Call `run` as an `owner` or `admin` with the base backups, the latest
   archived WAL timestamp, the timestamp to recover to, the checkpoint, and an
   isolated target name. Timestamps need an explicit time zone.
3. The newest base backup completed at or before the timestamp is restored,
   compared with the checkpoint, and removed, even after a failure.
4. Keep the report as exercise evidence. `rehearsalId` is the same whenever
   the backup, timestamp, target, and checkpoint are the same.

Timestamps outside the backup and WAL window, targets whose name contains
`prod` or `live`, and a second rehearsal of a target already in use in this
process are refused before the driver is called. A failed report lists
`restore_failed`, `inspect_failed`, `checkpoint_mismatch`, `timed_out`, or
`cleanup_failed`. After `cleanup_failed`, remove the target by hand. Each
completed rehearsal writes a `recovery.rehearsal` audit event and increments
`restore_rehearsals_total{status}`.

## Rollback

Rollback if checksum validation fails, readiness remains false, or any cross-tenant read is observed. Preserve the failed environment and audit records for investigation.
