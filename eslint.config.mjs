// Prettier owns formatting. Keep the first lint gate focused on clear defects;
// stricter rules can be adopted as individual module boundaries stabilize.
export default [
  { ignores: ['src/gui/vendor/**'] },
  {
    files: ['src/**/*.{mjs,cjs,js}', 'test/**/*.{mjs,cjs,js}'],
    rules: {
      'no-debugger': 'error',
      'no-dupe-keys': 'error',
      'no-unreachable': 'error'
    }
  }
];
