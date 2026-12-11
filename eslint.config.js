import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const lines = (max) => ({ max, skipBlankLines: true, skipComments: true })

// File size limits as in rathboma/db2-node: aim for 300 lines, never over 500.
export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'research/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.generated.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'max-lines': ['error', lines(500)],
      'max-lines-per-function': ['error', lines(100)],
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      'max-lines': ['error', lines(800)],
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  prettier,
)
