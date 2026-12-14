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

// TypeScript checks undefined names and unused declarations in .mts implementations.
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
  }
];
