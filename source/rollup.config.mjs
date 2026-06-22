import typescript from "@rollup/plugin-typescript";
import nodeResolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import terser from "@rollup/plugin-terser";

const sdPlugin = "com.kevinmccomas.streamdeck-sync.sdPlugin";

export default {
  input: "src/plugin.ts",
  output: {
    file: `${sdPlugin}/bin/plugin.js`,
    sourcemap: true,
    sourcemapPathTransform: (rel) => rel.replace(/^(\.\.\/)+/, ""),
  },
  plugins: [
    typescript({ mapRoot: `./${sdPlugin}/bin/` }),
    nodeResolve({ browser: false, exportConditions: ["node"], preferBuiltins: true }),
    commonjs(),
    terser(),
    {
      name: "emit-module-package",
      generateBundle() {
        this.emitFile({
          fileName: "package.json",
          source: `{"type":"module"}`,
          type: "asset",
        });
      },
    },
  ],
};
