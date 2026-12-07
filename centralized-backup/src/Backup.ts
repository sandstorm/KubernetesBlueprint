import { App } from "./ClusterConfig";
import { writeYaml, mkdirs } from "./Files";
import * as fs from "fs";
import { getDatabases, mysqldump, pg_dump } from "./Databases";
import { execute } from "./CommandLine";
import { basename } from "path";

/**
 * writes the YAML config of the given apps to disk, namely
 * - ConfigMaps
 * - Secrets
 * - TODO: OCOPs
 *
 * @param apps apps to backup
 */
export function dumpClusterConfig(apps: App[]) {
    for (const app of apps) {
        const target = `${process.env.TARGET_PATH}/${app.name}/config`;
        for (const resource of app.resources) {
            if (resource && resource.metadata && resource.metadata.name) {
                writeYaml(
                    resource,
                    `${target}/${resource.kind}-${resource.metadata.name}.yaml`
                );
            } else {
                console.log(
                    "!!!! resource does not have name (skipping export): " +
                        JSON.stringify(resource)
                );
            }
        }
    }
}

/**
 * Directory in which the local-path-provisioner stores the volumes on the host.
 * Must be mounted into the container at the same path.
 */
const LOCAL_PATH_DIR = process.env.LOCAL_PATH_DIR || "/var/lib/rancher/k3s/storage";

/**
 * bind-mounts all existing local volumes at LOCAL_PATH_DIR to the backup
 * sorting them into the apps
 *
 * @param apps existing apps to sort volumes
 */
export async function copyVolumes(apps: App[]) {
    const nonOrphanVolumes: { [index: string]: boolean } = {};
    for (const app of apps) {
        console.log(`processing volumes of ${app.name}`);
        for (const volume of app.volumes) {
            const volumeDir = basename(volume.hostPath);
            // mark volume as processed even if it is skipped due to an annotation
            nonOrphanVolumes[volumeDir] = true;
            if (!volume.shouldBeIncludedIntoBackup) {
                console.log(` -> skipping volume ${volumeDir} (shouldBeIncludedIntoBackup is false)`);
                continue;
            }
            if (!fs.existsSync(volume.hostPath)) {
                console.log(` -> skipping volume ${volumeDir} (missing ${volume.hostPath})`);
                continue;
            }
            console.log(` -> including volume ${volumeDir}`);
            const target = `${process.env.TARGET_PATH}/${app.name}/volumes`;
            mkdirs(`${target}/${volumeDir}`);
            await execute("mount", [
                "--bind",
                volume.hostPath,
                `${target}/${volumeDir}`,
            ]);

        }
    }
    const dataPath = LOCAL_PATH_DIR;
    const volumeDirs = fs.existsSync(dataPath) ? fs.readdirSync(dataPath) : [];
    console.log(`searching for orphan volumes`);
    const skipOrphanVolumes = Boolean(process.env.SKIP_VOLUME_ORPHANS)
    for (const volumeDir of volumeDirs) {
        if (nonOrphanVolumes[volumeDir]) {
            console.log(` -> skipping ${volumeDir} (not an orphan)`);
            continue;
        }
        if (skipOrphanVolumes) {
            console.log(` -> skipping ${volumeDir} (since SKIP_VOLUME_ORPHANS is set)`);
            continue;
        }
        const target = `${process.env.TARGET_PATH}/orphans/volumes`;
        console.log(` -> including orphan ${volumeDir}`);
        mkdirs(`${target}/${volumeDir}`);
        await execute("mount", [
            "--bind",
            `${dataPath}/${volumeDir}`,
            `${target}/${volumeDir}`,
        ]);
    }
}

/**
 * dumps all existing local databases sorting them into the apps
 *
 * @param apps existing apps to sort dumps
 */
export async function dumpDatabases(apps: App[]) {
    console.log(`searching for databases…`);
    const dbs = await getDatabases();
    console.log(`found databases: ${JSON.stringify(dbs, null, 2)}`);

    await _dumpDatabases(apps, dbs.mariadb, mysqldump);
    await _dumpDatabases(apps, dbs.postgres, pg_dump);
}

async function _dumpDatabases(
    apps: App[],
    databases: string[],
    dump: (database: string, folders: string[]) => Promise<void>
) {
    for (const database of databases) {
        const targets = apps
            .filter((a) => a.configMapData.includes(database))
            .map((a) => `${process.env.TARGET_PATH}/${a.name}/sql`);
        // TODO: remove orphans after successful backup
        console.log(`dumping ${database}`);
        await dump(
            database,
            targets.length > 0
                ? targets
                : [`${process.env.TARGET_PATH}/orphans/sql`]
        );
    }
}
