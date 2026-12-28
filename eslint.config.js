/**
 * Lint with the rules every Shyden Labs project shares (@shyden-labs/eslint-config, shyden-labs/repo-template#391),
 * adding only the folders this repository did not write. A finding or an unused disable comment fails
 * `npm run lint`, which allows no warnings.
 */
import shyden from '@shyden-labs/eslint-config';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  { ignores: ['coverage/', 'dist/', 'node_modules/', 'test-results/', '.superpowers/'] },
  shyden({ tsconfigRootDir: import.meta.dirname }),
);
