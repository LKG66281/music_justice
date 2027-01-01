import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'base_repos/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
