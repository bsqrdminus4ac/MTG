import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
    });
}

describe("zone change architecture", () => {
    test("only rules/zoneChange.ts and model/zones.ts call moveObject", () => {
        const testDirectory = dirname(fileURLToPath(import.meta.url));
        const sourceDirectory = resolve(testDirectory, "../../src");
        const allowed = new Set([
            resolve(sourceDirectory, "rules/zoneChange.ts"),
            resolve(sourceDirectory, "model/zones.ts"),
        ]);

        const violations = sourceFiles(sourceDirectory).filter((path) => {
            if (allowed.has(path)) return false;
            return /moveObject\s*\(/.test(readFileSync(path, "utf8"));
        });

        expect(violations.map((path) => relative(sourceDirectory, path).replaceAll("\\", "/"))).toEqual([]);
    });
});
