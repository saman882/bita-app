import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Served at the site root. Vendor libraries are split into their own long-lived chunks so a new
// release only re-downloads the app code, not React/Supabase again.
export default defineConfig({
  base: process.env.BASE || '/',
  plugins: [react()],
  define: { __BUILD__: JSON.stringify(process.env.BUILD_ID || 'dev') },
  build: {
    target: 'es2020',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react'
          if (/[\\/]node_modules[\\/]@supabase[\\/]/.test(id)) return 'vendor-supabase'
          if (/[\\/]node_modules[\\/]jalaali-js[\\/]/.test(id)) return 'vendor-react'
        },
      },
    },
  },
})
