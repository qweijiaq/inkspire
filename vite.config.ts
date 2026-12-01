import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    // 不手工合并 mermaid 的子 chunk：mermaid 12 内部按图类型懒加载，
    // elk（约 1.5MB）、cynefin（约 650KB）只在真的画对应图时才下载；
    // 用 manualChunks 捆在一起会让第一次画图多拉几 MB。
    // KaTeX、JSZip 已由业务代码动态 import，rollup 会自动拆成独立 chunk，无需额外配置。
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        pet: resolve(__dirname, 'pet.html'),
      },
    },
  },
})
