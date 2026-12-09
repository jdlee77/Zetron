import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// One self-contained index.html: works on GitHub Pages and when opened
// straight from a downloaded folder (file://), where separate module
// scripts and worker files would be blocked.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  worker: { format: 'es' },
});
