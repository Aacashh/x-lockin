import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import models from './cpu-models.json' with { type: 'json' };

const selected = process.argv.slice(2);
for (const name of selected.length ? selected : ['l6']) {
  const model = models[name];
  if (!model) throw new Error('Choose a model from ' + Object.keys(models).join(', '));
  const directory = join('.model-cache', name);
  await mkdir(directory, { recursive: true });
  for (const [file, asset] of Object.entries(model.files)) {
    const target = join(directory, file);
    const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const cached = await readFile(target).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (cached && hash(cached) === asset.sha256) continue;
    const url = 'https://huggingface.co/' + model.repository + '/resolve/' + model.revision + '/' + asset.path;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error('Could not download ' + url + ' (' + response.status + ')');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (hash(bytes) !== asset.sha256) throw new Error('Unexpected checksum for ' + url);
    await writeFile(target + '.partial', bytes);
    await rename(target + '.partial', target);
  }
  console.log(name + ' is ready.');
}
