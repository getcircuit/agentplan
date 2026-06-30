import { defineConfig } from 'oxlint'

import baseConfig from '@example-org/oxlint-config'

export default defineConfig({
  $schema: './node_modules/oxlint/configuration_schema.json',
  plugins: baseConfig.plugins,
  jsPlugins: baseConfig.jsPlugins,
  settings: baseConfig.settings,
  ignorePatterns: [
    'dist/',
    'coverage/',
    'state/',
    'artifacts/',
    // Built UI bundle baked into src/ for the agentplan UI server.
    'src/ui-dist/',
    // Vendored copies of upstream libraries: not authored here.
    'src/vendor/',
    // Svelte single-file components; oxlint cannot parse them. The Svelte
    // compiler and tsc handle correctness via build:ui / typecheck.
    'ui/**/*.svelte',
  ],
  rules: {
    ...baseConfig.rules,
    'import/default': 'off',
    // agentplan is a Node CLI; the confusing-browser-globals list collides
    // with everyday local identifiers and fires on local reads rather than
    // actual global access.
    'no-restricted-globals': 'off',
    // agentplan processes literal `${...}` placeholders in agent-config and
    // skill output paths; flagging them as missed template literals is noise.
    'no-template-curly-in-string': 'off',
  },
  overrides: [
    ...(baseConfig.overrides ?? []),
    {
      files: ['test/**/*.ts', '**/*.test.ts'],
      rules: {
        'import/first': 'off',
        'ts-eslint-js/no-shadow': 'off',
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
    {
      files: ['**/*'],
      rules: {
        'no-shadow': 'warn',
        'ts-eslint-js/no-shadow': 'warn',
        'no-use-before-define': 'off',
        'ts-eslint-js/no-use-before-define': 'off',
        'no-await-in-loop': 'warn',
        'no-loop-func': 'warn',
        'no-unused-vars': 'warn',
        'ts-eslint-js/no-unused-vars': 'warn',
        'default-case': 'warn',
      },
    },
  ],
})
