import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const outsideServices = ['fetch', 'XMLHttpRequest', 'GmailApp', 'MailApp', 'UrlFetchApp'];
const browserOnly = ['window', 'document', 'localStorage', 'sessionStorage'];

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'reports', '.tools', '.stryker-tmp', '**/*.cjs'] },
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      eqeqeq: 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_', argsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-expect-error': 'allow-with-description', minimumDescriptionLength: 10 },
      ],
    },
  },
  { files: ['src/**/*.tsx'], ...reactHooks.configs.flat.recommended },
  {
    files: ['src/modules/**', 'src/shared/**'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[...outsideServices, ...browserOnly].map((name) => ({
          name,
          message: 'Business logic must not do this directly. Pass in an adapter instead.',
        })),
      ],
    },
  },
);
