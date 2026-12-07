// see https://2ality.com/2018/05/child-process-streams.html
import { exec, spawn } from 'child_process';

export interface ProcessOutput {
    stdout: string
    stderr: string
}

/**
 * Executes the given command and captures std_out and std_err.
 * Fails if exit code is not zero or output exceeds 10 MB.
 *
 * @param cmd command to execute
 */
export function executeAndGet(cmd: string, env?: {[key: string]: string | undefined;}): Promise<ProcessOutput> {
    return new Promise(function (resolve, reject) {
        // Increase buffer since responses might be large in size.
        exec(cmd, { maxBuffer: 1_000_000_000, env: {...process.env, ...env} }, (err, stdout, stderr) => {
            if (err) {
                reject({err, stdout, stderr});
            } else {
                resolve({ stdout, stderr });
            }
        });
    });
}

/**
 * Executes the given command and redirects std_out and std_err
 * to console.log and console.error.
 * Fails if exit code is not zero.
 *
 * @param cmd command to execute
 */
export function execute(cmd: string, args: string[], env?: {[key: string]: string | undefined;}): Promise<null> {
    console.log(`starting ${cmd}`);
    const proc = spawn(cmd, args, {stdio: ['inherit', 'inherit', 'inherit'], env: {...process.env, ...env}});
    return new Promise((resolve, reject) => {
        proc.once('exit', (code: number) => {
            if (code != 0) {
                reject(`${cmd} failed with exit-code ${code}`);
            } else {
                resolve(null);
            }
        });
    });
}
