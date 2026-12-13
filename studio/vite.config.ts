import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// `vite --mode live` points Studio at the local AION host API (npm run serve)
// unless VITE_AION_API is set explicitly.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  define:
    mode === 'live' && !process.env.VITE_AION_API
      ? { 'import.meta.env.VITE_AION_API': JSON.stringify('http://127.0.0.1:8000') }
      : {},
}))
