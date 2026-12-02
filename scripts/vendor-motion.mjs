// Bundles the parts of Motion the app uses into public/vendor/motion.js (an ES module
// the browser can import without a CDN).
import { build } from "esbuild";
await build({
  stdin: { contents: 'export { animate, animateLayout, arc, stagger } from "motion";', resolveDir: process.cwd() },
  bundle: true, format: "esm", minify: true, target: "es2020",
  outfile: "public/vendor/motion.js", logLevel: "warning",
});
console.log("vendored motion");
