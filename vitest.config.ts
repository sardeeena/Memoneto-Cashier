import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      '@momento/domain': path.resolve(__dirname, 'packages/domain/src/index.ts'),
      '@momento/validation': path.resolve(__dirname, 'packages/validation/src/index.ts'),
      '@momento/database': path.resolve(__dirname, 'packages/database/src/index.ts'),
      '@momento/auth': path.resolve(__dirname, 'packages/auth/src/index.ts'),
      '@momento/printing': path.resolve(__dirname, 'packages/printing/src/index.ts'),
      '@momento/sync': path.resolve(__dirname, 'packages/sync/src/index.ts'),
      '@momento/reporting': path.resolve(__dirname, 'packages/reporting/src/index.ts'),
      '@momento/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
    },
  },
});
