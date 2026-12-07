# Centralized Backup

Nightly backup of everything that lives on a node of the cluster:

* **Kubernetes resources**: every namespaced and cluster-wide resource as YAML, **including Secrets**
* **Persistent volumes**: the directories of the `local-path` storage class
* **Databases**: SQL dumps of all MariaDB and PostgreSQL databases running on the node

The staged backup is encrypted and pushed to one or both of these targets:

| Target | Works with | Enabled by |
|---|---|---|
| [borg](https://www.borgbackup.org/) via [borgmatic](https://torsion.org/borgmatic/) | any borg repository reachable via SSH | `BORG_REPO` |
| [restic](https://restic.net/) | any restic backend, e.g. S3-compatible object storage, SFTP, REST server | `RESTIC_REPOSITORY` |

If both are configured, both run, even if one of them fails. The job exits non-zero if any target
fails, and `BACKUP_SUCCESS_COMMAND` only runs when all targets succeeded.

## How it works

Volumes and databases are local to a node, so there is **one CronJob per node**, pinned to it via
`nodeName`.

```mermaid
%%{init: {"flowchart": {"curve": "basis", "nodeSpacing": 24, "rankSpacing": 70}}}%%
flowchart LR
    subgraph node["Every node — nightly CronJob"]
        direction LR
        subgraph sources[" "]
            direction TB
            api["Kubernetes resources<br/>incl. Secrets"]
            pv[("Volumes<br/>local-path")]
            maria[("MariaDB")]
            pg[("PostgreSQL")]
        end
        job["backup-{node}<br/>stages everything<br/>per namespace"]
    end

    subgraph targets["Targets — opt-in, both possible"]
        direction TB
        borg[("borg<br/>via SSH")]
        restic[("restic<br/>S3 · SFTP · …")]
    end

    ping(["Monitoring ping<br/>optional"])

    api -->|"① kubectl"| job
    pv -->|"② bind-mount"| job
    maria -->|"③ dump"| job
    pg -->|"③ dump"| job
    job -->|"④ push"| borg
    job -->|"④ push"| restic
    job -.->|"⑤ on success"| ping

    classDef source fill:#e8f0fe,stroke:#4a6fa5,color:#1a2b45
    classDef worker fill:#fff4e0,stroke:#c77d1a,color:#3d2600,font-weight:bold
    classDef target fill:#e6f4ea,stroke:#3d8b5a,color:#123d22
    classDef muted fill:#f4f4f4,stroke:#999,color:#444
    class api,pv,maria,pg source
    class job worker
    class borg,restic target
    class ping muted
    style node fill:none,stroke:#999,stroke-dasharray:5 4
    style sources fill:none,stroke:none
    style targets fill:none,stroke:#999,stroke-dasharray:5 4
```

Each node runs its own job (privileged, host network). It reads the volumes from
`/var/lib/rancher/k3s/storage`, reaches the databases on `127.0.0.1`, and stages everything in an `emptyDir`
before pushing. Credentials come from the `centralized-backup` Secret.

Each run:

1. lists all resources via `kubectl` and writes them to `<namespace>/config/`
2. bind-mounts each PV directory into `<namespace>/volumes/` (needs a privileged container)
3. dumps each database into `<namespace>/sql/`. A database belongs to a namespace if a ConfigMap
   in that namespace mentions its name, which is what the database operator does via `DB_NAME`.
4. pushes the result to borg and/or restic

Things that belong to no namespace end up in `orphans/`:

```
<backup root>/
  <namespace>/
    config/     Kubernetes resources (YAML, incl. Secrets)
    volumes/    PV directories of this namespace
    sql/        database dumps of this namespace
  GLOBAL/
    config/     cluster-wide resources
  orphans/
    volumes/    PV directories without a claim
    sql/        databases not referenced by any namespace
```

The job uses the host network and reaches the databases on `127.0.0.1` as `operator-database-admin`.
The deploy task copies that user's password from the Secrets created by `server-setup`.

## Setup

1. Configure at least one target in `.cluster.env` (see `.cluster.env.example`):

   ```bash
   # borg: each node needs its OWN repository
   BORG_REPO="ssh://user@backup.example.com/./repo"
   BORG_PASSPHRASE="..."
   BORG_SSH_KEY_FILE="~/.ssh/backup_ed25519"

   # restic: one repository can be shared by all nodes (snapshots are tagged by node)
   RESTIC_REPOSITORY="s3:https://s3.example.com/my-bucket"
   RESTIC_PASSWORD="..."
   AWS_ACCESS_KEY_ID="..."
   AWS_SECRET_ACCESS_KEY="..."
   ```

   With more than one node, set one borg repository per node:
   `BORG_REPO__<node name with non-alphanumerics replaced by _>="..."`.

2. Deploy (requires `mise run cluster-setup:operators` first if databases are enabled):

   ```bash
   mise run cluster-setup:backup
   ```

3. Test it right away instead of waiting for the night:

   ```bash
   mise run centralized-backup:run-now
   ```

**Keep the passphrases somewhere outside the cluster.** Without them the backups cannot be decrypted.

### Options

| `.cluster.env` | Default | Meaning |
|---|---|---|
| `BACKUP_SCHEDULE` | `19 1 * * *` | Cron schedule of all backup jobs |
| `BACKUP_SUCCESS_COMMAND` | (none) | Runs after a fully successful backup, e.g. `curl -fsS https://<monitoring ping URL>` |
| `BACKUP_PG_EXCLUDE_DATABASES` | (none) | Comma-separated PostgreSQL databases to skip |
| `BACKUP_MARIADB_EXCLUDE_DATABASES` | (none) | Comma-separated MariaDB databases to skip |
| `BACKUP_IMAGE` | `ghcr.io/sandstorm/kubernetesblueprint/centralized-backup:latest` | Image to run |
| `MARIADB_ENABLED` / `POSTGRES_ENABLED` | | Database dumps are skipped if the database is not enabled |

### Per-volume settings

Annotations on a `PersistentVolumeClaim`:

```yaml
metadata:
  annotations:
    # skip this volume entirely
    sandstorm-skip-backup: "true"
    # or: skip a path inside the volume (relative to the volume root, globs allowed,
    # see `borg help patterns`). Applies to borg only.
    sandstorm-backup-exclude-pattern: "cache/*"
```

## Retention

| | borg (`borgmatic-config.yaml`) | restic (`src/PushResticBackup.ts`) |
|---|---|---|
| daily | 30 | 7 |
| weekly | 26 | 4 |
| monthly | 24 | 6 |
| yearly | | 1 |

## Restore

There is no automated restore. Fetch the files you need and apply or import them by hand.

**borg**

```bash
export BORG_REPO="ssh://user@backup.example.com/./repo" BORG_PASSPHRASE="..."
borg list                                   # archives (named <node>-<timestamp>)
borg extract ::<archive> backup/data/<namespace>
```

**restic**

```bash
export RESTIC_REPOSITORY=... RESTIC_PASSWORD=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
restic snapshots --tag centralized-backup
restic restore latest --host <node> --include /backup/data/<namespace> --target ./restore
```

Then, depending on what you need:
* resources: `kubectl apply -f <namespace>/config/<Kind>-<name>.yaml` (strip `status`, `uid` and `resourceVersion` first)
* volumes: copy the directory back to `/var/lib/rancher/k3s/storage/<pv dir>` on the node
* databases: `mariadb <db> < <db>.mariadb.sql` or `psql <db> < <db>.postgres.sql`

## Troubleshooting

```bash
mise run kubectl -- -n centralized-backup get cronjobs,jobs,pods
mise run kubectl -- -n centralized-backup logs job/<job>
```

* **`pg_dump: permission denied`**: the backup connects as the superuser `operator-database-admin`,
  so this should not happen. Check that the PostgreSQL password in `operator-database-system` is still correct.
* **Row-level security errors** (`query would be affected by row-level security policy`): superusers
  bypass RLS. Same check as above.
* **borg: `Failed to create/acquire the lock`**: an earlier run was killed. The job breaks the lock
  automatically on the next run. Never point two nodes at the same borg repository.

## Development

```bash
mise run centralized-backup:build   # npm ci + typecheck + bundle
```

The image is built by `.github/workflows/build-centralized-backup.yaml` on every push to `main`
that touches `centralized-backup/`. Tool versions (borg, borgmatic, restic, kubectl) are pinned in the `Dockerfile`.
