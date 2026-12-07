import k8s from "@kubernetes/client-node";
import { executeAndGet } from "./CommandLine";
import * as yaml from "js-yaml";

export interface ClusterConfig {
    apps: App[];
    additionalVolumes: Volume[];
}

interface AppMap {
    [name: string]: App;
}

export interface App {
    name: string;
    resources: Resource[];
    configMapData: string;
    volumes: Volume[];
}

interface Volume {
    hostPath: string;
    claim: VolumeClaim;
    shouldBeIncludedIntoBackup: boolean;
    excludePattern?: string;
}

interface VolumeClaim {
    namespace: string;
    name: string;
    metadata?: {
        annotations?: {
            [key: string]: string;
        };
    };
}

interface Resource {
    apiVersion: string;
    kind: string;
    metadata: Metadata;
    [index: string]: any;
}

interface Metadata {
    name: string;
    namespace: string;
}

interface ApiList<TItem> {
    items: TItem[];
}

/**
 * receives the namespaces from the cluster in order to figure out
 * - what to backup
 * - where to put SQL dumps
 * - where to put volume backups
 *
 * @param k8sApi api client to the cluster
 * @returns the information from the cluster relevant for the backup
 */
export async function getClusterConfig(
    k8sApi: k8s.CoreV1Api
): Promise<ClusterConfig> {
    const apps: AppMap = (await k8sApi.listNamespace()).items
        .map(n => n.metadata?.name || "")
        .filter(n => n)
        .reduce((acc: AppMap, a: string) => {
            acc[a] = {
                name: a,
                resources: [],
                configMapData: "",
                volumes: [],
            };
            return acc;
        }, {});

    apps["GLOBAL"] = {
        name: "GLOBAL",
        resources: [],
        configMapData: "",
        volumes: [],
    };

    await addConfigMaps(k8sApi, apps);
    await addResources(apps);
    const additionalVolumes = await addVolumes(k8sApi, apps);
    if (additionalVolumes.length > 0) {
        console.log("WARN Backup contains volumes without claims: ");
        additionalVolumes.forEach((v) => console.log(v.hostPath));
    }

    return {
        apps: Object.keys(apps).map((k) => apps[k]),
        additionalVolumes,
    };
}

async function addConfigMaps(
    k8sApi: k8s.CoreV1Api,
    apps: AppMap
): Promise<void> {
    const configMaps = (await k8sApi.listConfigMapForAllNamespaces()).items
        .filter(c => c.metadata)
        .filter((c) => apps[c.metadata?.namespace || "none"])
        .filter((c) => c.data);
    for (const configMap of configMaps) {
        const ns = configMap.metadata?.namespace;
        if (ns) {
            // we do not add the config map itself here, as we do this in addResources.
            apps[ns].configMapData += JSON.stringify(configMap.data);
        }
    }
}

async function addResources(apps: AppMap): Promise<void> {
    const res = await executeAndGet(
        "kubectl api-resources --namespaced --verbs list -o name"
    );
    const namespacedResourceTypes = res.stdout
        .split("\n")
        .map((str) => str.trim())
        .filter((str) => !str.includes("events")) // string should not include events
        .filter((str) => str); // string is non-emptyish
    const res2 = await executeAndGet(
        "kubectl api-resources --namespaced=false --verbs list -o name"
    );
    const nonNamespacedResourceTypes = res2.stdout
        .split("\n")
        .map((str) => str.trim())
        .filter((str) => !str.includes("events")) // string should not include events
        .filter((str) => str); // string is non-emptyish

    const resourceTypes = [
        ...namespacedResourceTypes,
        ...nonNamespacedResourceTypes,
    ].join(",");

    console.log("Resource types: " + resourceTypes);

    // surprisingly loading custom resouces via the client-node is hard
    // so we use kubectl
    const { stdout, stderr } = await executeAndGet(
        "kubectl get --all-namespaces " + resourceTypes + " -o yaml "
    )
        // we convert the error into a successful promise, as we expect a "permission denied" error here.
        .catch((errorAndStdout) => errorAndStdout);
    console.log("STDERR out: ", stderr);
    // @ts-ignore
    const response: ApiList<Resource> = yaml.load(stdout);
    for (const resource of response.items) {
        // we include the full resource to not loose any data here.
        if (resource && resource.metadata && resource.metadata.namespace) {
            const ns = resource.metadata.namespace;
            apps[ns].resources.push(resource);
        } else if (resource && resource.kind === "Namespace") {
            const ns = resource.metadata.name;
            apps[ns].resources.push(resource);
        } else {
            apps["GLOBAL"].resources.push(resource);
        }
    }
}

/**
 * Fetches volumes of the cluster and adds the ones with claims to the
 * given AppMap. Returns the volumes for which no claim were found and
 * therefore do not belong to a namespace.
 *
 * @param k8sApi the kubernetes API for retrieving volumes and claims
 * @param apps the object holding app information to which we add the volumes
 */
async function addVolumes(
    k8sApi: k8s.CoreV1Api,
    apps: AppMap
): Promise<Volume[]> {
    // get volumes
    const volumes: Volume[] = (await k8sApi.listPersistentVolume()).items
        // Ignore non-hostPath volumes (e.g. longhorn)
        .filter((v) => v && v.spec && v.spec.hostPath && v.spec.hostPath.path)
        .map((v) => ({
            name: v.metadata?.name || "",
            hostPath: v.spec?.hostPath?.path|| "",
            claim: {
                namespace: v.spec?.claimRef?.namespace|| "",
                name: v.spec?.claimRef?.name|| "",
            },
            shouldBeIncludedIntoBackup: true,
        }))
        .filter((v) => v.name && v.hostPath && v.claim.namespace && v.claim.name);
    // get claims
    const claims: VolumeClaim[] = (await k8sApi.listPersistentVolumeClaimForAllNamespaces()).items
        .filter((c) => c.metadata?.namespace && apps[c.metadata?.namespace])
        .map((c) => ({
            namespace: String(c.metadata?.namespace),
            name: String(c.metadata?.name),
            metadata: c.metadata,
        }));
    // add volumes of claims
    for (const claim of claims) {
        const ns = claim.namespace;
        const volume = volumes.find(
            (v) =>
                v.claim.namespace === claim.namespace &&
                v.claim.name === claim.name
        );
        if (volume) {
            if (claim.metadata && claim.metadata.annotations) {
                if (claim.metadata.annotations["sandstorm-skip-backup"]) {
                    volume.shouldBeIncludedIntoBackup = false;
                }
                if (
                    claim.metadata.annotations[
                        "sandstorm-backup-exclude-pattern"
                    ]
                ) {
                    volume.excludePattern =
                        claim.metadata.annotations[
                            "sandstorm-backup-exclude-pattern"
                        ];
                }
            }
            apps[ns].volumes.push(volume);
        }
    }
    // return additional volumes (without claims)
    return volumes.filter(
        (v) =>
            !claims.find(
                (c) =>
                    v.claim.namespace === c.namespace && v.claim.name === c.name
            )
    );
}
