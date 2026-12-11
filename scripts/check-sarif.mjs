import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = process.argv[2];
const reports = readdirSync(directory).filter((file) => file.endsWith('.sarif'));
if (!reports.length) throw new Error('CodeQL produced no SARIF report.');

let findings = 0;
for (const file of reports) {
  const { runs } = JSON.parse(readFileSync(join(directory, file), 'utf8'));
  if (!runs?.length) throw new Error('CodeQL produced no analysis run.');
  for (const run of runs) findings += run.results?.length ?? 0;
}
if (findings) throw new Error(`CodeQL reported ${findings} finding(s). Review them under Security.`);
console.log('CodeQL analysis completed without findings.');
