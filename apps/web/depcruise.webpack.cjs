// The `@/` alias of tsconfig.json, for dependency-cruiser (it cannot read paths without the TypeScript API).
const path = require('node:path');

module.exports = { resolve: { alias: { '@': path.resolve(__dirname, 'src') } } };
