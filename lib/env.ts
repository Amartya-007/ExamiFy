// Reads a required environment variable.
export function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing configuration: " + name);
  return value;
}
// Resolves an application path to an absolute URL.
export function appUrl(path: string) {
  return new URL(path, required("APP_URL")).toString();
}
