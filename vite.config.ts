import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      // Point to the pre-built ESM bundle to avoid Vite wrapping the CJS bundle
      'mediabunny': path.resolve(__dirname, 'node_modules/mediabunny/dist/bundles/mediabunny.mjs'),
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: true,
  },
})
