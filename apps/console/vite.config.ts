import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 独立用户控制台 Vite 配置（开发端口 3001）
export default defineConfig({
  plugins: [vue({ template: { transformAssetUrls: false } })],
  base: '/',
  server: {
    port: 3001,
    strictPort: true,
    host: '0.0.0.0',
  },
})
