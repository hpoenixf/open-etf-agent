import tsParser from '@typescript-eslint/parser';

const commonRules = {
  'no-debugger': 'error',
  'no-dupe-keys': 'error',
  'no-unreachable': 'error'
};
const controlFlowRules = {
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'no-constant-condition': ['error', { checkLoops: 'allExceptWhileTrue' }]
};

// The stricter server rule set is scoped to the four core modules and extracted
// runtime validators. Browser code does not inherit Node globals.
export default [
  { ignores: ['src/gui/vendor/**'] },
  {
    files: ['src/**/*.{mjs,cjs,js}', 'test/**/*.{mjs,cjs,js}'],
    rules: commonRules
  },
  {
    files: ['src/**/*.mts'],
    languageOptions: { parser: tsParser, sourceType: 'module' },
    rules: { ...commonRules, ...controlFlowRules }
  },
  {
    files: [
      'src/runtime.mjs',
      'src/session.mjs',
      'src/research-project.mjs',
      'src/tools.mjs',
      'src/runtime/**/*.mjs'
    ],
    languageOptions: {
      globals: {
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        Buffer: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        structuredClone: 'readonly',
        TextDecoder: 'readonly',
        clearInterval: 'readonly',
        setInterval: 'readonly',
        performance: 'readonly',
        URL: 'readonly'
      }
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': [
        'error',
        {
          args: 'after-used',
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],
      ...controlFlowRules
    }
  }
];
