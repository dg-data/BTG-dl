import fs from "fs";
import path from "path";

export function resolveApiAssetPath(...segments: string[]): string {
  const candidates = [
    path.resolve(process.cwd(), ...segments),
    path.resolve(process.cwd(), "artifacts/api-server", ...segments),
  ];
  const existingPath = candidates.find((candidate) => fs.existsSync(candidate));

  if (!existingPath) {
    throw new Error(`API asset not found. Checked: ${candidates.join(", ")}`);
  }

  return existingPath;
}
