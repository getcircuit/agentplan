import fs from "node:fs";
import path from "node:path";

import {
  GENERATED_HEADER,
  HARNESSES,
  resolveHarnesses,
  type HarnessResolution,
} from "./harnesses.ts";
import { parseJsonc } from "./jsonc.ts";
import { siblingGeneratedPath } from "./paths.ts";
import {
  skillPreferenceKeyPatternSource,
  skillPreferenceValues,
  userConfigSchemaPath,
} from "./user-config-contract.ts";

// Types

type GeneratorOptions = {
  configPath: string;
  dryRun?: boolean;
};

type GeneratorContext = {
  rootDir: string;
  userConfigPath: string;
};

/** Structured output from instruction generation for the CLI to write. */
type GenerateResult = {
  dryRun: boolean;
  warnings: string[];
  /** AGENTS.md content. Null on dry run. */
  agentsContent: string | null;
  /** Lock data. Null on dry run. */
  lock: Lock | null;
  /** Schema data. Null on dry run. */
  schema: Record<string, unknown> | null;
  /** Harness resolution for the CLI to materialize bridges. */
  harnesses: Record<string, HarnessResolution>;
  /** Whether the user config file was created because it was missing. */
  configCreated: boolean;
  /** Default config content when configCreated is true. */
  defaultConfigContent: string | null;
};

/** Sources section shape — shared between base and user configs. */
type SourcesConfig = {
  instructions?: string[];
  skills?: {
    global?: string[];
    scoped?: string[];
  };
};

/** Base config shape (loaded via `extends`). */
type BaseConfig = {
  sources?: SourcesConfig;
  skills?: Record<string, string>;
  harnesses?: Record<string, boolean>;
};

/** User config shape after JSONC parsing. */
type UserConfig = {
  $schema?: string;
  extends?: string;
  sources?: SourcesConfig;
  skills?: Record<string, string>;
  harnesses?: Record<string, boolean>;
};

/** One resolved instruction source in the lock. */
type ResolvedInstructionSource = {
  path: string;
  origin: "base" | "user";
  matchedBy?: string;
};

type InstructionsLock = {
  sources: ResolvedInstructionSource[];
};

/** Instruction-side lock data written to the unified agentplan lock file. */
type Lock = {
  schemaVersion: 1;
  instructions: InstructionsLock;
  harnesses: Record<string, { active: boolean; reason: string }>;
};

// Utilities

/** Error type for user-correctable config or generation problems. The message is safe for direct display. */
class UserFacingError extends Error {}

function resolveContextPath(ctx: GeneratorContext, filePath: string): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(ctx.rootDir, filePath);
}

function readJson<T>(ctx: GeneratorContext, filePath: string): T | null {
  const absolutePath = resolveContextPath(ctx, filePath);
  if (!fs.existsSync(absolutePath)) return null;
  return JSON.parse(fs.readFileSync(absolutePath, "utf8"));
}

function readJsonc<T>(ctx: GeneratorContext, filePath: string): T | null {
  const absolutePath = resolveContextPath(ctx, filePath);
  if (!fs.existsSync(absolutePath)) return null;
  return parseJsonc<T>(fs.readFileSync(absolutePath, "utf8"));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Config loading and merging

function loadUserConfig(ctx: GeneratorContext): UserConfig {
  const config = readJsonc<UserConfig>(ctx, ctx.userConfigPath);
  if (!config) {
    return { sources: { instructions: [] } };
  }

  if (typeof config !== "object" || Array.isArray(config)) {
    throw new UserFacingError("agentplan config must contain a JSON object");
  }

  return config;
}

function loadBaseConfig(ctx: GeneratorContext, extendsPath: string): BaseConfig | null {
  return readJson<BaseConfig>(ctx, extendsPath);
}

/** Concatenates and deduplicates two string arrays, preserving order. */
function mergeStringArrays(base: string[], user: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of [...base, ...user]) {
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

/**
 * Merges base and user config. Instruction sources are concatenated and
 * deduplicated. Skill sources are merged per category. Harnesses are merged
 * with user values overriding base values per key.
 */
function resolveConfig(
  ctx: GeneratorContext,
  userConfig: UserConfig,
): {
  instructionSources: string[];
  harnesses: Record<string, boolean> | undefined;
} {
  let baseInstructions: string[] = [];
  let baseHarnesses: Record<string, boolean> | undefined;

  if (userConfig.extends) {
    const base = loadBaseConfig(ctx, userConfig.extends);
    if (base) {
      baseInstructions = base.sources?.instructions || [];
      baseHarnesses = base.harnesses;
    }
  }

  const userInstructions = userConfig.sources?.instructions || [];

  const mergedHarnesses =
    baseHarnesses || userConfig.harnesses
      ? { ...baseHarnesses, ...userConfig.harnesses }
      : undefined;

  return {
    instructionSources: mergeStringArrays(baseInstructions, userInstructions),
    harnesses: mergedHarnesses,
  };
}

// Source resolution (globs)

/**
 * Resolves a source path pattern into concrete file paths. Supports glob
 * patterns like `agents.*.md`. Missing non-glob sources produce warnings
 * rather than errors to allow optional files like AGENTS.user.md.
 */
function resolveSourcePattern(
  ctx: GeneratorContext,
  pattern: string,
): Array<{ path: string; matchedBy?: string }> {
  if (!pattern.includes("*")) {
    // Literal path — resolve directly.
    const absolutePath = path.resolve(ctx.rootDir, pattern);
    if (!fs.existsSync(absolutePath)) {
      return [];
    }
    if (!fs.statSync(absolutePath).isFile()) {
      return [];
    }
    return [{ path: pattern }];
  }

  // Glob pattern — split into directory and file pattern.
  const patternDir = path.dirname(pattern);
  const fileGlob = path.basename(pattern);
  const absoluteDir = path.resolve(ctx.rootDir, patternDir);

  if (!fs.existsSync(absoluteDir) || !fs.statSync(absoluteDir).isDirectory()) {
    return [];
  }

  const globRegex = new RegExp(`^${fileGlob.split("*").map(escapeRegExp).join(".*")}$`);

  const matches: Array<{ path: string; matchedBy: string }> = [];

  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    if (!entry.isFile() || !globRegex.test(entry.name)) continue;
    const relativePath = patternDir === "." ? entry.name : `${patternDir}/${entry.name}`;
    matches.push({ path: relativePath, matchedBy: pattern });
  }

  return matches.sort((a, b) => a.path.localeCompare(b.path));
}

function patternMatchesPath(pattern: string, filePath: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === filePath;
  }

  const patternDir = path.dirname(pattern);
  const fileDir = path.dirname(filePath);
  if (patternDir !== fileDir) {
    return false;
  }

  const fileGlob = path.basename(pattern);
  const globRegex = new RegExp(`^${fileGlob.split("*").map(escapeRegExp).join(".*")}$`);
  return globRegex.test(path.basename(filePath));
}

function isOptionalAgentsOverlay(pathValue: string): boolean {
  return pathValue === "AGENTS.role.md" || pathValue === "AGENTS.user.md";
}

/**
 * Resolves all source patterns into an ordered list of concrete file paths.
 * Deduplicates across patterns — if a file matches multiple patterns, the
 * first match wins.
 */
function resolveAllSources(
  ctx: GeneratorContext,
  patterns: string[],
  warnings: string[],
): Array<{ path: string; matchedBy?: string }> {
  const resolvedEntries: Array<{ path: string; matchedBy?: string }> = [];
  const missingLiteralPatterns: string[] = [];
  const invalidLiteralPatterns: string[] = [];
  const seen = new Set<string>();

  for (const pattern of patterns) {
    const resolved = resolveSourcePattern(ctx, pattern);
    if (resolved.length === 0 && !pattern.includes("*")) {
      const absolutePath = path.resolve(ctx.rootDir, pattern);
      if (!fs.existsSync(absolutePath)) {
        missingLiteralPatterns.push(pattern);
        continue;
      }

      invalidLiteralPatterns.push(pattern);
      continue;
    }

    resolvedEntries.push(...resolved);
  }

  for (const pattern of missingLiteralPatterns) {
    const coveredByGlob = patterns.some(
      (otherPattern) => otherPattern.includes("*") && patternMatchesPath(otherPattern, pattern),
    );
    if (!coveredByGlob || !isOptionalAgentsOverlay(pattern)) {
      warnings.push(`Source file not found: ${pattern}`);
    }
  }

  for (const pattern of invalidLiteralPatterns) {
    warnings.push(`Source path is not a file: ${pattern}`);
  }

  const result: Array<{ path: string; matchedBy?: string }> = [];
  for (const entry of resolvedEntries) {
    if (!seen.has(entry.path)) {
      seen.add(entry.path);
      result.push(entry);
    }
  }

  return result;
}

// Content assembly

/**
 * Reads a source file and returns its content. Trims trailing whitespace
 * to prevent double-blank-lines between fragments.
 */
function readSourceContent(sourcePath: string): string {
  const absolutePath = path.resolve(sourcePath);
  return fs.readFileSync(absolutePath, "utf8").trimEnd();
}

/** Returns true if the source file has any non-whitespace content. */
function hasContent(ctx: GeneratorContext, sourcePath: string): boolean {
  const absolutePath = path.resolve(ctx.rootDir, sourcePath);
  if (!fs.existsSync(absolutePath)) return false;
  const content = fs.readFileSync(absolutePath, "utf8");
  return /[^\s]/.test(content);
}

/**
 * Assembles the final AGENTS.md content from resolved sources. Injects
 * the generated header and source comment markers.
 */
function assembleContent(
  ctx: GeneratorContext,
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
): string {
  const parts: string[] = [];

  parts.push(GENERATED_HEADER);

  for (const source of resolvedSources) {
    // Skip sources that have no real content (e.g. empty AGENTS.user.md).
    if (!hasContent(ctx, source.path)) continue;

    parts.push("");
    parts.push(`<!-- Source: ${source.path} -->`);
    parts.push(readSourceContent(path.resolve(ctx.rootDir, source.path)));
  }

  return parts.join("\n") + "\n";
}

// Lock

/** Assembles the unified instruction lock from resolved sources and harness state. */
function buildLock(
  resolvedSources: Array<{ path: string; matchedBy?: string; origin: "base" | "user" }>,
  harnesses: Record<string, HarnessResolution>,
): Lock {
  return {
    schemaVersion: 1,
    instructions: {
      sources: resolvedSources.map((source) => {
        const entry: ResolvedInstructionSource = {
          path: source.path,
          origin: source.origin,
        };
        if (source.matchedBy) {
          entry.matchedBy = source.matchedBy;
        }
        return entry;
      }),
    },
    harnesses: Object.fromEntries(
      Object.entries(harnesses).map(([name, resolution]) => [
        name,
        { active: resolution.active, reason: resolution.reason },
      ]),
    ),
  };
}

// Schema

/** Generates the agentplan.schema.json contract including harness and skill preference validation. */
function buildUserSchema(): Record<string, unknown> {
  const knownHarnesses = Object.keys(HARNESSES);

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Agentplan Configuration",
    type: "object",
    additionalProperties: false,
    properties: {
      $schema: { type: "string" },
      extends: {
        type: "string",
        description:
          "Path to a base config to extend. Sources, skills, and harnesses from the base are merged with this config. Omit to use this config as the full truth.",
      },
      sources: {
        type: "object",
        description: "Where instructions and skills come from.",
        additionalProperties: false,
        properties: {
          instructions: {
            type: "array",
            description:
              "Markdown source files to concatenate into the generated AGENTS.md. Supports glob patterns. Order matters.",
            items: { type: "string" },
          },
          skills: {
            type: "object",
            description: "Directories to discover skill packages from.",
            additionalProperties: false,
            properties: {
              global: {
                type: "array",
                description:
                  "Workspace-wide skill source roots. Skills discovered here are exposed by their source name.",
                items: { type: "string" },
              },
              scoped: {
                type: "array",
                description:
                  "Repo-scoped skill source roots. Supports glob patterns. Skills discovered here are prefixed with the repo namespace.",
                items: { type: "string" },
              },
            },
          },
        },
      },
      skills: {
        type: "object",
        description:
          'Skill enablement overrides. Keys are selector patterns, values are "enabled" or "disabled".',
        propertyNames: {
          pattern: skillPreferenceKeyPatternSource,
        },
        additionalProperties: {
          oneOf: [
            { enum: [...skillPreferenceValues] },
            {
              type: "string",
              pattern: "^file:",
              description: "Pin to a specific source path.",
            },
          ],
        },
      },
      harnesses: {
        type: "object",
        description:
          "Override auto-detection for agent harnesses. Set to true to force enable, false to force disable. Omit for auto-detection.",
        additionalProperties: false,
        properties: Object.fromEntries(
          knownHarnesses.map((name) => [
            name,
            {
              type: "boolean",
              description: `Force ${name} harness bridge on or off. Omit for auto-detection.`,
            },
          ]),
        ),
      },
    },
  };
}

// Default user config template

function defaultUserConfigTemplate(): string {
  return [
    "{",
    '  "$schema": "./agentplan.schema.json",',
    '  "sources": {',
    '    "instructions": [],',
    '    "skills": {',
    '      "global": [],',
    '      "scoped": []',
    "    }",
    "  },",
    '  "skills": {},',
    '  "harnesses": {}',
    "}",
    "",
  ].join("\n");
}

// Classify source origin

/**
 * Determines whether each resolved source came from the base config or the
 * user config. Sources from base patterns are marked 'base', user patterns
 * are marked 'user'.
 */
function classifySources(
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
  baseSources: string[],
  userSources: string[],
): Array<{ path: string; matchedBy?: string; origin: "base" | "user" }> {
  const basePatternSet = new Set(baseSources);

  return resolvedSources.map((source) => {
    // If the source was matched by a glob, check if that glob came from base.
    const pattern = source.matchedBy || source.path;
    const origin = basePatternSet.has(pattern) ? "base" : "user";
    return { ...source, origin };
  });
}

// Main

/**
 * Resolves instruction sources and returns structured artifacts for the CLI to
 * write and materialize.
 */
function generate(options: GeneratorOptions): GenerateResult {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(options.configPath)),
    userConfigPath: path.resolve(options.configPath),
  };
  const warnings: string[] = [];
  const defaultConfigContent = defaultUserConfigTemplate();
  const existingConfig = readJsonc<UserConfig>(ctx, ctx.userConfigPath);
  const configCreated = !existingConfig;
  const userConfig = existingConfig ?? parseJsonc<UserConfig>(defaultConfigContent);

  if (typeof userConfig !== "object" || Array.isArray(userConfig)) {
    throw new UserFacingError("agentplan config must contain a JSON object");
  }

  const resolved = resolveConfig(ctx, userConfig);

  // Track base vs user sources for origin classification.
  let baseInstructions: string[] = [];
  if (userConfig.extends) {
    const base = loadBaseConfig(ctx, userConfig.extends);
    baseInstructions = base?.sources?.instructions || [];
  }

  const resolvedSources = resolveAllSources(ctx, resolved.instructionSources, warnings);
  const classifiedSources = classifySources(
    resolvedSources,
    baseInstructions,
    userConfig.sources?.instructions || [],
  );

  const harnesses = resolveHarnesses(resolved.harnesses);
  const agentsContent = assembleContent(ctx, resolvedSources);
  const lock = buildLock(classifiedSources, harnesses);
  const schema = buildUserSchema();

  if (options.dryRun) {
    return {
      dryRun: true,
      warnings,
      agentsContent: null,
      lock: null,
      schema: null,
      harnesses,
      configCreated,
      defaultConfigContent: configCreated ? defaultConfigContent : null,
    };
  }

  return {
    dryRun: false,
    warnings,
    agentsContent,
    lock,
    schema,
    harnesses,
    configCreated,
    defaultConfigContent: configCreated ? defaultConfigContent : null,
  };
}

/**
 * Returns the expected AGENTS.md content for a given config path without
 * writing any files. Used by verify to detect content drift.
 */
function expectedContent(configPath: string): { content: string; warnings: string[] } {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(configPath)),
    userConfigPath: path.resolve(configPath),
  };
  const warnings: string[] = [];
  const userConfig = loadUserConfig(ctx);
  const resolved = resolveConfig(ctx, userConfig);
  const resolvedSources = resolveAllSources(ctx, resolved.instructionSources, warnings);
  return { content: assembleContent(ctx, resolvedSources), warnings };
}

export { UserFacingError, expectedContent, generate, type GenerateResult, type UserConfig };
