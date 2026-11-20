import { defineConfig } from 'oxlint'

export default defineConfig({
  $schema: './node_modules/oxlint/configuration_schema.json',
  plugins: ['typescript', 'unicorn', 'oxc', 'import'],
  ignorePatterns: [
    'dist/',
    'coverage/',
    'state/',
    'artifacts/',
    // Vendored copies of upstream libraries: not authored here.
    'src/vendor/',
    // Svelte files are checked by the Svelte compiler during build:ui.
    'ui/**/*.svelte',
  ],
  rules: {
    'import/default': 'off',
    'no-restricted-globals': 'off',
    // Configuration templates contain literal environment placeholders.
    'no-template-curly-in-string': 'off',
    'no-shadow': 'warn',
    'no-use-before-define': 'off',
    'no-await-in-loop': 'warn',
    'no-loop-func': 'warn',
    'no-unused-vars': 'warn',
    'default-case': 'warn',
  },
  overrides: [
    {
      files: ['test/**/*.ts', '**/*.test.ts'],
      rules: {
        'import/first': 'off',
        'no-shadow': 'off',
      },
    },
    {
      files: ['scripts/**/*.{ts,mjs,cjs,js}'],
      rules: {
        'no-await-in-loop': 'off',
        'max-params': 'off',
      },
    },
  ],
})
