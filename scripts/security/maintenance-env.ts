// Never let a shell override silently pair an on-disk keyring with another project.
export function maintenanceEnv(
  files: ReadonlyMap<string, string>,
  shell: Record<string, string | undefined>,
  args: readonly string[],
) {
  for (const name of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "EXAMIFY_CRYPTO_PROVIDER",
    "EXAMIFY_DATA_KEYRING_JSON",
    "EXAMIFY_DATA_ACTIVE_KID",
    "EXAMIFY_BLIND_INDEX_KEYRING_JSON",
    "EXAMIFY_BLIND_INDEX_ACTIVE_KID",
  ]) {
    if (files.get(name) && shell[name] !== undefined && files.get(name) !== shell[name])
      throw Error("Conflicting maintenance targets.");
  }
  const production = ["NODE_ENV", "VERCEL_ENV"].some(
    (k) => shell[k] === "production" || files.get(k) === "production",
  );
  if (
    production &&
    args.includes("--apply") &&
    !(args.includes("--allow-production") && args.includes("--approve"))
  )
    throw Error("Explicit production approval required.");
  return { ...Object.fromEntries(files), ...shell };
}
