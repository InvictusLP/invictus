// Loaded with `node --import`, as a process loads its telemetry: starts the real SDK with in-memory exporters.

import { startTelemetry } from '../../src/telemetry.ts';
import { createTestTelemetry } from '../fakes/telemetry.ts';

const harness = createTestTelemetry();
startTelemetry({ service: 'api', role: 'api', version: '0', env: 'local', ...harness.options });
(globalThis as { harness?: typeof harness }).harness = harness;
