import { execute } from "./CommandLine";
import { App } from "./ClusterConfig";
import * as fs from "fs";
import * as yaml from "js-yaml";
import { basename } from "path";

/**
 * uploads the local backup to a borg repository.
 * Borg is opt-in: it runs iff BORG_REPO is set.
 */
export async function pushBorgBackup(apps: App[]) {
    if (!process.env.BORG_REPO) {
        console.log("borg disabled (BORG_REPO unset), skipping");
        return;
    }
    updateBorgmaticConfig(apps);
    try {
        await execute("borgmatic", ["repo-create", "--encryption", "repokey-blake2"]);
    } catch (e) {
        // if the init failed, we explicitely clear the lock and re-init from scratch.
        await execute("borg", ["break-lock", "::"]);

        try {
            await execute("borgmatic", ["repo-create", "--encryption", "repokey-blake2"]);
        } catch (e) {
            // older repos may use "repokey" instead of "repokey-blake2"; so we try this as well
            await execute("borgmatic", ["repo-create", "--encryption", "repokey"]);
        }
    }

    await execute("borgmatic", ["--verbosity", "1", "--files"]);
}

/**
 * Completes the existing borgmatic YAML config (/etc/borgmatic/config.yaml).
 *
 * 1) Adds the repository from the environment 'BORG_REPO'.
 *
 * 2) Disable checks for BORG_REPO
 *
 * 3) Add exclude_patterns.
 * @param excludePatterns
 */
function updateBorgmaticConfig(apps: App[]) {
    const fileExists = fs.existsSync("/etc/borgmatic/config.yaml");
    const fileContent =
        fileExists && fs.readFileSync("/etc/borgmatic/config.yaml", "utf8");
    // @ts-ignore
    let config: object = fileContent ? yaml.load(fileContent) : {};

    const borgRepo = process.env.BORG_REPO;
    config = {
        ...config,
        repositories: [
            {
                path: borgRepo,
                label: borgRepo
            }
        ]
    };

    const excludePatterns = getExcludePatterns(apps);
    if (excludePatterns.length > 0) {
        config = {
            ...config,
            // see https://torsion.org/borgmatic/docs/reference/configuration/
            exclude_patterns: excludePatterns,
        };
    }

    const updatedConfigString = yaml.dump(config);
    console.log("Updating borgmatic config to: " + updatedConfigString);
    if (!fs.existsSync("/etc/borgmatic")) {
        fs.mkdirSync("/etc/borgmatic");
    }
    fs.writeFileSync("/etc/borgmatic/config.yaml", updatedConfigString, "utf8");
}

/**
 * Via metadata annotation it is possible to exclude patterns in a volume.
 * We need to determine the absolute paths in our backup to give them as option to borgmatic.
 *
 * @param apps the cluster configuration
 */
function getExcludePatterns(apps: App[]): string[] {
    return (
        apps
            .map((app) => {
                return (
                    app.volumes
                        // for the path see Backup.ts line 42 and 43
                        .map((v) =>
                            v.excludePattern
                                ? `${process.env.TARGET_PATH}/${
                                      app.name
                                  }/volumes/${basename(v.hostPath)}/${
                                      v.excludePattern
                                  }`
                                : undefined
                        )
                        .filter((pattern) => pattern !== undefined) as string[]
                );
            })
            // flatMap not supported for es2015, we would need es2019 or at least the lib es2019.array
            .reduce((acc, val) => acc.concat(val), [])
    );
}
