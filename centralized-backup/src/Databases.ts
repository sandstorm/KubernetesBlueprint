import mariadb from 'mariadb';
import { connect } from 'ts-postgres';
import { execute, executeAndGet } from './CommandLine';
import { copy, mkdirs } from './Files';

export interface Databases {
    mariadb: string[],
    postgres: string[]
}

/**
 * Databases to skip (e.g. huge DBs with unimportant content), as comma-separated list in the given env variable.
 */
function excludedDatabases(envName: string): string[] {
    return (process.env[envName] || '')
        .split(',')
        .map(db => db.trim())
        .filter(db => db);
}

export async function getDatabases(): Promise<Databases> {
    return {
        mariadb: (await fetchMariadbDatabases()),
        postgres: (await fetchPostgresDatabases())
    };
}

async function fetchMariadbDatabases() : Promise<string[]> {
    if (process.env.MARIADB_DISABLED) {
        console.log("!!! MARIADB_DISABLED - not dumping databases.");
        return Promise.resolve([]);
    }
    const mariadbHandle = await mariadb.createConnection({
        user: process.env.MARIADB_USER,
        host: process.env.MARIADB_HOST,
        port: Number(process.env.MARIADB_PORT),
        password: process.env.MARIADB_PASSWORD
    });
    const mariaDatabases = (await mariadbHandle.query('SHOW DATABASES;'))
        .map((i: { Database: String }) => i.Database)
        .filter((db: string) => !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(db))
        .filter((db: string) => !excludedDatabases('MARIADB_EXCLUDE_DATABASES').includes(db));
    mariadbHandle.destroy();
    return mariaDatabases;
}

export async function mysqldump(database: string, folders: string[]) {
    if (folders.length > 0) {
        const fileName = `${database}.mariadb.sql`;
        const leader = folders[0];
        mkdirs(leader);
        const {stdout, stderr} = await executeAndGet('mariadb-dump' +
            ' --add-drop-table' +
            ' --extended-insert' +
            ' --no-create-db' +
            ' --quick' +
            ' --quote-names' +
            ' --single-transaction' +
            ' --skip-ssl' +
            ` -h ${process.env.MARIADB_HOST}` +
            ` -P ${process.env.MARIADB_PORT}` +
            ` -u ${process.env.MARIADB_USER}` +
            ` ${database}` +
            ` > ${leader}/${fileName}`,
            // pass the password via env, so it does not show up in the process list
            { MYSQL_PWD: process.env.MARIADB_PASSWORD }
        );
        if (`${stdout}${stderr}` !== '') {
            console.log(stdout, stderr);
        }
        const followers = folders.slice(1);
        for (const follower of followers) {
            copy(`${leader}/${fileName}`, `${follower}/${fileName}`);
        }
    }
}

async function fetchPostgresDatabases() : Promise<string[]> {
    if (process.env.POSTGRES_DISABLED) {
        console.log("!!! POSTGRES_DISABLED - not dumping databases.");
        return Promise.resolve([]);
    }
    console.log(`Connecting to postgresql://${process.env.PG_HOST}:${process.env.PG_PORT}/${process.env.PG_DATABASE} as ${process.env.PG_USER}...`);
    const pgClient = await connect({
        host: process.env.PG_HOST,
        port: Number(process.env.PG_PORT),
        user: process.env.PG_USER,
        password: process.env.PG_PASSWORD,
        database: process.env.PG_DATABASE
    });
    console.log(`Querying databases...`)
    const pgDatabases = (await pgClient.query<{ datname: string }>("SELECT datname FROM pg_database"))
        .rows
        .map(row => String(row.get('datname')))
        .filter((db: string) => !['postgres', 'template1', 'template0'].includes(db))
        .filter((db: string) => !excludedDatabases('PG_EXCLUDE_DATABASES').includes(db));
    console.log(`Found ${pgDatabases.length} databases: ${pgDatabases.join(', ')}`);
    await pgClient.end();
    console.log(`Disconnected`);
    return pgDatabases;
}

export async function pg_dump(database: string, folders: string[]) {
    if (folders.length > 0) {
        const fileName = `${database}.postgres.sql`;
        const leader = folders[0];
        mkdirs(leader);
        await execute('pg_dump', [
            '-h', process.env.PG_HOST || '',
            '-p', process.env.PG_PORT || '',
            '-U', process.env.PG_USER || '',
            '-f', `${leader}/${fileName}`,
            '--format=plain',
            '--no-owner',
            '--no-privileges',
            database
        ], {
            PGPASSWORD: process.env.PG_PASSWORD
        });
        const followers = folders.slice(1);
        for (const follower of followers) {
            copy(`${leader}/${fileName}`, `${follower}/${fileName}`);
        }
    }
}
