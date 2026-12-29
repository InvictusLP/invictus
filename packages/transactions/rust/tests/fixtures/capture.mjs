import { appendFileSync } from 'node:fs';

const entries = new WeakMap();
function save(row) {
  appendFileSync(
    'rust/tests/fixtures/vectors.jsonl',
    `${JSON.stringify(row, (_, v) => {
      if (typeof v === 'bigint') return String(v);
      if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
      return entries.get(v) ?? v;
    })}\n`,
  );
}
export function record(name, fn) {
  return (...args) => {
    if (name === 'createRegistry' || name === 'createSolanaRegistry') {
      const result = fn(...args);
      entries.set(
        result,
        args[0].map((e) => (e.selectors ? [e.chain, e.address, Object.keys(e.selectors)] : e.address)),
      );
      return result;
    }
    if (name === 'ethSimulatePort' || name === 'createSolanaSimulationPort') {
      return {
        simulate: async (request) => {
          const reads = [];
          const trace =
            (f) =>
            async (...params) => {
              const answer = await f(...params);
              reads.push([params, answer]);
              return answer;
            };
          const raw = args[0];
          const port = fn(
            typeof raw === 'function' ? trace(raw) : { before: trace(raw.before), after: trace(raw.after) },
          );
          try {
            const value = await port.simulate(request);
            save([name, [request, reads], value]);
            return value;
          } catch (error) {
            save([name, [request, reads], { error: 'unreadable' }]);
            throw error;
          }
        },
      };
    }
    const inputs = [...args];
    if (name === 'positionIntent' || name === 'swapIntent') {
      inputs[2] = args[0].map((l) => args[2](l.chain, l.to));
      if (args[3])
        inputs[3] = args[0].map((l) =>
          l.name === 'increaseLiquidity' ? args[3](l.chain, l.to, l.args.tokenId) : null,
        );
    }
    if (args[0]?.simulate) {
      const port = args[0];
      inputs[0] = {};
      args[0] = {
        simulate: async (request) => {
          inputs[0].request = request;
          inputs[0].answer = await port.simulate(request);
          return inputs[0].answer;
        },
      };
    }
    const done = (value) => {
      save([name, inputs, value]);
      return value;
    };
    const fail = (error) => {
      save([name, inputs, { error: error.message }]);
      throw error;
    };
    try {
      const result = fn(...args);
      return result instanceof Promise ? result.then(done, fail) : done(result);
    } catch (error) {
      return fail(error);
    }
  };
}
