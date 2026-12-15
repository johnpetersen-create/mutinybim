# Optional browser session deletion journal

Self-hosts using PostgreSQL can record browser session deletions for a
trusted operator to reconcile after downtime. The regular web migrations
do not install this journal. SQLite, model data and editor behavior stay
unchanged when it is absent.

## Install

Apply the regular web migrations first. Run [install.sql](install.sql) once
as the trusted database owner, with a clean database connection and error
stopping enabled. For example, from this directory, use
`psql -X -v ON_ERROR_STOP=1 -f install.sql`. A pre-existing schema of the
same name stops installation. No new app privileges are required.

The trigger records each row deleted from `public.sessions`, including
sign-out, credential revocation, password reset and account deletion.
The deletion and event commit together. A failed insert rolls back the
deletion, so monitor storage and journal growth. There is no backfill.
Expiration by time alone, activity in other session stores and table
truncation do not produce events.

## Interpret records

Each row of `web_session_events.ended_sessions` has a random UUID
`event_id`, the exact native text `session_id` and `user_id`, and the
database timestamp `ended_at` recorded during deletion. It contains no
credential or hash. Treat account and login IDs as sensitive. Keep access
restricted to the trusted operator and define a retention policy before
enabling capture.

Use the event ID to deduplicate retries. The timestamp and event ID index
helps find pending work, but transactions can commit in another order.
Never skip older rows based on the last timestamp or ID processed.
Revisit all unacknowledged events. Acknowledge each only after durable
processing. The journal provides no delivery service or automatic pruning.

## Verify and remove

Run [test.sql](test.sql) only as the owner of a fresh disposable database
after installation. It exercises the ordinary application role, checks
rollback and sibling logins and rolls back the fixtures.

Run [uninstall.sql](uninstall.sql) as owner to detach the trigger and
function. The table, index and schema remain for processing outstanding
events. This prevents rerunning the one-time install as written. Before
a fresh installation, finish processing and retaining required records,
then explicitly remove the old table and empty schema. Events during the
gap cannot be reconstructed from this journal.
