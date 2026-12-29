import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  base: '/',
  server: {
    port: 3002,
    strictPort: true,
    // ⚠️ 0.0.0.0 使开发服务器在所有网络接口上可访问，公共网络下有安全风险
    // 仅在 devcontainer 或受信网络中使用，生产构建不受影响
    host: '0.0.0.0',
  },
})