// Bundles React + React Bits' Folder into public/vendor/folder.js (+ folder.css).
import { build } from "esbuild";
await build({
  entryPoints: ["src/reactbits/folder-entry.jsx"],
  bundle: true, format: "esm", minify: true, target: "es2020",
  jsx: "automatic", loader: { ".jsx": "jsx" },
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: "public/vendor/folder.js", logLevel: "warning",
});
console.log("vendored folder");
