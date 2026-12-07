import * as fs from 'fs';
import * as yaml from 'js-yaml';

/**
 * create the entire path just as `mkdir -p`
 *
 * @param path path to create, e.g. _hello/world_
 * @returns true if the path has been created, false if it already existed
 */
export function mkdirs(path: string): boolean {
    const segments = path.split('/');
    const isAbsolute = path.startsWith('/');
    let current = isAbsolute ? '' : '.';
    let hasBeenCreated = false;
    for (const segment of segments) {
        current += `/${segment}`;
        if (!fs.existsSync(current)) {
            fs.mkdirSync(current);
            hasBeenCreated = true;
        }
    }
    return hasBeenCreated;
}

/**
 * creates a copy of the given file or directory
 * and creates all missing parent folders of the target
 *
 * @param source source file
 * @param target target file
 */
export function copy(source: string, target: string) {
    mkdirs(getParent(target));
    const sourceExists = fs.existsSync(source);
    if (sourceExists) {
        const isDirectory = fs.statSync(source).isDirectory();
        if (isDirectory) {
            mkdirs(target);
            const children = fs.readdirSync(source);
            for (const child of children) {
                copy(`${source}/${child}`, `${target}/${child}`);
            }
        } else {
            if (fs.statSync(source).isFile()) {
                fs.copyFileSync(source, target);
            } else {
                console.log('Skipping file "' + source + '" because it is no regular file');
                console.log(fs.statSync(source));
            }
        }
    } else {
        console.log('Skipping "' + source + '" because it does not exist on disk');
    }
}

/**
 * serializes the given content to a YAML file
 *
 * @param content content to serialize to YAML file
 * @param target target file to write
 */
export function writeYaml(content: any, target: string) {
    writeText(
        yaml.dump(
            content,
            {
                sortKeys: (a, b) => {
                    const customOrdering = [
                        'kind',
                        'metadata',
                        'appName',
                        'description',
                        'hostNames',
                        'stagingCertificates',
                        'worker',
                        'image',
                        'port',
                        'env',
                        'envFromConfigMaps',
                        'envFromSecrets',
                        'volumes',
                        'sso',
                        'stopped',
                        'nginxIngressAnnotations'
                    ];
                    const aIndex = customOrdering.indexOf(a);
                    const bIndex = customOrdering.indexOf(b);
                    if (aIndex < 0 && bIndex < 0) {
                        return a.localeCompare(b);
                    } else {
                        const aWeight = aIndex < 0 ? 1_000_000 : aIndex;
                        const bWeight = bIndex < 0 ? 1_000_000 : bIndex;
                        return aWeight - bWeight;
                    }
                }
            }
        ),
        target
    );
}

type WriteFileOptions = { mode?: number | string }

/**
 * writes the given text to a file with the given target path
 *
 * @param content content of the target file
 * @param target path to the target file
 */
export function writeText(content: string, target: string, options?: WriteFileOptions) {
    mkdirs(getParent(target));
    fs.writeFileSync(target, content, options);
}

function getParent(path: string) {
    const segments = path.split('/');
    if (segments.length === 1) {
        return '.';
    } else {
        return segments.slice(0, -1).join('/');
    }
}
