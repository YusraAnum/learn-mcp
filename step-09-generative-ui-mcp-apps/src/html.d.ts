// Vite's ?raw import: the file's text as a string.
declare module "*.html?raw" {
  const text: string;
  export default text;
}
