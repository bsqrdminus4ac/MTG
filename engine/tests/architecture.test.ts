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

describe("module layering", () => {
    test("rules do not import flow, and model does not import rules or flow", () => {
        const testDirectory = dirname(fileURLToPath(import.meta.url));
        const sourceDirectory = resolve(testDirectory, "../src");
        const violations: string[] = [];

        for (const path of sourceFiles(sourceDirectory)) {
            const relativePath = relative(sourceDirectory, path).replaceAll("\\", "/");
            const layer = relativePath.split("/")[0];
            if (layer !== "rules" && layer !== "model") continue;

            const source = readFileSync(path, "utf8");
            const imports = source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g);
            for (const match of imports) {
                const specifier = match[1];
                if (!specifier) continue;

                const importsForbiddenLayer =
                    /(?:^|\/)flow(?:\/|$)/.test(specifier) ||
                    (layer === "model" && /(?:^|\/)rules(?:\/|$)/.test(specifier));
                if (importsForbiddenLayer) violations.push(`${relativePath} imports "${specifier}"`);
            }
        }

        expect(violations).toEqual([]);
    });
});
