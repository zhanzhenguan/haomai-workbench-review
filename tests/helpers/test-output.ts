import {resolve} from 'node:path';
import {mkdirSync} from 'node:fs';

// A caller can keep all fixtures and evidence on its task storage volume.
export const testOutput = resolve(process.env.HAOMAI_TASK_ARTIFACTS || 'artifacts');
mkdirSync(testOutput,{recursive:true});
