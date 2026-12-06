import {buildSync} from "esbuild";
buildSync({
  entryPoints: ["comparison.tsx"], outfile: "../../web/research-comparison.js",
  minify:true, bundle:true, legalComments:"eof", define:{"process.env.NODE_ENV":'"production"'}
});
