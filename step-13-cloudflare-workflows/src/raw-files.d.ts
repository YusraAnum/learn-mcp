// Vite's ?raw import: the file's text as a string (the screens and the shared skill).
declare module "*.html?raw" {
  const text: string;
  export default text;
}
declare module "*.md?raw" {
  const text: string;
  export default text;
}
