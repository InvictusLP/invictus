import manifest from '../out/_shells.json' with { type: 'json' };
import { previewWorker } from './worker.mjs';

export default previewWorker(manifest);
