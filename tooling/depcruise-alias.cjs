// Read only by dependency-cruiser (`webpackConfig`): the web's `@/` alias, as in apps/web/tsconfig.json `paths`.
const path = require('node:path');

module.exports = { resolve: { alias: { '@': path.resolve(__dirname, '../apps/web/src') } } };
