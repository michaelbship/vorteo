import { OWNER_ONLY_FILES } from "../project/claims.js";

const ownerFiles = new Set([...OWNER_ONLY_FILES, ".github/vorteo-factory.json"]);

export function protectedChanges(
  paths: readonly string[],
  recipeFiles: readonly string[],
): string[] {
  return paths.filter(
    (path) =>
      ownerFiles.has(path) || path.startsWith(".github/workflows/") || recipeFiles.includes(path),
  );
}
