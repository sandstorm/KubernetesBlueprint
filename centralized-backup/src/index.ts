// !!! need '* as' since it is a ES6 lib, see https://github.com/Microsoft/TypeScript/issues/27293
import * as k8s from "@kubernetes/client-node";
import { getClusterConfig } from "./ClusterConfig";
import { assertEnvironments, prepareTarget } from "./Booting";
import { dumpClusterConfig, copyVolumes, dumpDatabases } from "./Backup";
import { execute } from "./CommandLine";
import { pushResticBackup } from "./PushResticBackup";
import { pushBorgBackup } from "./PushBorgBackup";

async function performBackup(k8sApi: k8s.CoreV1Api) {
    console.log("booting…");
    const before = new Date().getTime();
    assertEnvironments();
    prepareTarget();

    console.log("gathering information…");
    const clusterConfig = await getClusterConfig(k8sApi);
    console.log("dumping resources…");
    dumpClusterConfig(clusterConfig.apps);
    console.log("copying volumes…");
    await copyVolumes(clusterConfig.apps);
    console.log("dumping databases…");
    await dumpDatabases(clusterConfig.apps);
    console.log("pushing backups…");
    // Run both targets even if one fails so a broken target doesn't mask the other, then
    // reject if either failed. Rejecting keeps SUCCESS_COMMAND from firing and exits non-zero.
    const failures: string[] = [];
    try {
        await pushBorgBackup(clusterConfig.apps); // borg — no-op when BORG_REPO is unset
    } catch (e) {
        console.error("borg backup failed", e);
        failures.push("borg");
    }
    try {
        await pushResticBackup(); // restic — no-op when RESTIC_REPOSITORY is unset
    } catch (e) {
        console.error("restic backup failed", e);
        failures.push("restic");
    }
    if (failures.length > 0) {
        throw new Error(`backup failed for: ${failures.join(", ")}`);
    }

    console.log(
        `backup complete (took ${Math.round(new Date().getTime() - before)} ms)`
    );
}

const kc = new k8s.KubeConfig();
kc.loadFromDefault();
const k8sApi = kc.makeApiClient(k8s.CoreV1Api);
performBackup(k8sApi)
    .then(() => {
        if (process.env.SUCCESS_COMMAND) {
            const [firstCommandPart, ...args] =
                process.env.SUCCESS_COMMAND.split(" ");
            return execute(firstCommandPart, args);
        }
        return Promise.resolve(null);
    })
    .then(() => console.log("bye"))
    .catch((e) => {
        if (e.response) {
            console.log(
                `${e.response.statusCode} ${e.response.statusMessage}`,
                e.response.body.message
            );
        } else {
            console.error("backup failed", e);
        }
        process.exit(1);
    });
