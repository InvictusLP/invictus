// The package ships its types as `register-hooks.d.ts`, which TypeScript does not pair with the `.mjs` specifier.
declare module 'import-in-the-middle/register-hooks.mjs' {
  export function register(): void;
}
