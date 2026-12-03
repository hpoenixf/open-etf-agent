// Synthetic sentinel: the package manager must never import or execute this.
import {writeFileSync} from 'node:fs';
writeFileSync(new URL('script-executed', import.meta.url), 'unexpected script execution');
