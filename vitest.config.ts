import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@loopos/shared': path.resolve(__dirname, 'packages/shared/src/types.ts'),
    },
  },
  test: {
    include: ['apps/**/*.test.ts', 'eval/**/*.test.ts'],
  },
});
