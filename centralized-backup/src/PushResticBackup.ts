import { execute, executeAndGet } from "./CommandLine";

/**
 * Pushes the already-staged TARGET_PATH to restic, in parallel to the borg backup.
 *
 * Restic is opt-in: it runs iff RESTIC_REPOSITORY is set. restic reads the repository,
 * password (RESTIC_PASSWORD) and S3 credentials (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)
 * natively from the environment, so we never pass them as flags or write them to files.
 *
 * Retention is hardcoded.
 */
export async function pushResticBackup(): Promise<void> {
    const repo = process.env.RESTIC_REPOSITORY;
    if (!repo) {
        console.log("restic disabled (RESTIC_REPOSITORY unset), skipping");
        return;
    }
    const host = process.env.RESTIC_HOST;
    if (!host) {
        // restic is enabled but misconfigured: the deployment must inject a stable RESTIC_HOST
        // (e.g. the node name; the pod hostname is random per run). Fail loudly so it is noticed.
        throw new Error("RESTIC_REPOSITORY is set but RESTIC_HOST is missing");
    }
    const targetPath = process.env.TARGET_PATH!!;

    // Initialise the repo on first use. The quiet probe avoids noisy errors and the
    // "already initialized" case. 'cat config' also fails on an unreachable/bad-credentials
    // repo, in which case the following init fails too and we throw -> the job fails.
    try {
        await executeAndGet("restic cat config");
    } catch (e) {
        await execute("restic", ["init"]);
    }

    await execute("restic", [
        "backup",
        targetPath,
        "--host",
        host,
        "--tag",
        "centralized-backup",
    ]);

    // Several nodes may share one repository: only prune snapshots of this host, and wait for
    // the exclusive lock instead of failing when another node is pruning at the same time.
    await execute("restic", [
        "forget",
        "--prune",
        "--host",
        host,
        "--retry-lock",
        "30m",
        "--keep-daily",
        "7",
        "--keep-weekly",
        "4",
        "--keep-monthly",
        "6",
        "--keep-yearly",
        "1",
    ]);
}
