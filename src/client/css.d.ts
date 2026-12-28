// CSS imports are bundled by esbuild into public/dist/*.css (PRD v1.1 7.4).
declare module "*.css" {
  const css: string;
  export default css;
}
