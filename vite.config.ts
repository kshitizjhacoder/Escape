import { defineConfig } from "vite";

// base "./" keeps asset paths relative, so the same build works
// on GitHub Pages subpaths and from the local game server later.
export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
