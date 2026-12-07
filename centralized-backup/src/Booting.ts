import * as fs from 'fs';
import { mkdirs } from './Files';

type EnvDescriptions = { [name: string]: string };

export function assertEnvironments(): void {
    const required: EnvDescriptions = {
        TARGET_PATH: 'local path to stage the backup in',
    };
    if (!process.env.MARIADB_DISABLED) {
        Object.assign(required, {
            MARIADB_USER: 'user able to list and dump all databases',
            MARIADB_PASSWORD: 'password to connect to MariaDB',
            MARIADB_HOST: 'MariaDB host',
            MARIADB_PORT: 'MariaDB port',
        });
    }
    if (!process.env.POSTGRES_DISABLED) {
        Object.assign(required, {
            PG_HOST: 'PostgreSQL host',
            PG_USER: 'user able to list and dump all databases',
            PG_DATABASE: 'database to connect to for listing databases',
            PG_PASSWORD: 'password to connect to PostgreSQL',
            PG_PORT: 'PostgreSQL port',
        });
    }

    const errors = Object.keys(required)
        // an explicitly empty value is allowed (e.g. empty password in local dev)
        .filter(k => process.env[k] === undefined)
        .map(k => `${k}: ${required[k]}`);

    if (!process.env.BORG_REPO && !process.env.RESTIC_REPOSITORY) {
        errors.push('BORG_REPO or RESTIC_REPOSITORY: at least one backup target must be configured');
    }
    if (process.env.BORG_REPO && !process.env.BORG_PASSPHRASE && !process.env.BORG_PASSCOMMAND) {
        errors.push('BORG_PASSPHRASE or BORG_PASSCOMMAND: required when BORG_REPO is set');
    }

    if (errors.length > 0) {
        console.error('invalid environment\n    * ' + errors.join('\n    * '));
        process.exit(1);
    }
}

export function prepareTarget() {
    const target = process.env.TARGET_PATH!!;
    if (!fs.existsSync(target)) {
        mkdirs(target);
    } else {
        console.error(`target ${target} already exists`);
        process.exit(1);
    }
}
