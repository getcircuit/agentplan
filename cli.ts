#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, styleText } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { UserFacingError, generate, type UserConfig } from "./src/generate.ts";
import { materializeHarnesses } from "./src/harnesses.ts";
import { parseJsonc } from "./src/jsonc.ts";
import { list, type ListResult } from "./src/list.ts";
import { siblingGeneratedPath } from "./src/paths.ts";
import { executeRuntimeActions } from "./src/runtime-actions.ts";
import { verify } from "./src/verify.ts";

import {
  UserFacingError as SkillUserFacingError,
  type SkillGeneratorOptions,
  generateSkills,
  listSkills,
  type ListSkillsResult,
  resolvedSourcesFromConfig,
  setSkillPreference,
  verifySkills,
} from "./src/skills/index.ts";

type Command = "generate" | "help" | "list" | "skills" | "verify";

type SkillsSubcommand = "disable" | "enable" | "generate" | "help" | "list" | "sources" | "verify";

type CliOptions = {
  command: Command;
  configPath: string;
  dryRun?: boolean;
  filter?: "disabled" | "enabled";
  format?: "json" | "text";
  skillsSubcommand?: SkillsSubcommand;
  skillsKey?: string;
};

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const defaultConfigFileNames = ["agentplan.jsonc", "agentplan.json"];

type StyleTextStyle = Parameters<typeof styleText>[0];

function stderrColor(text: string, code: StyleTextStyle): string {
  if (!process.stderr.isTTY || process.env.NO_COLOR) {
    return text;
  }

  return styleText(code, text);
}

function stdoutColor(text: string, code: StyleTextStyle): string {
  if (process.env.NO_COLOR) {
    return text;
  }

  return styleText(code, text, { validateStream: false });
}

function formatDetailLine(detail: string): string {
  const labelMatch = detail.match(/^([^:]+):(.*)$/);
  if (!labelMatch) {
    return detail;
  }

  const label = stderrColor(
    `${labelMatch[1]}:`,
    labelMatch[1] === "Next" ? ["bold", "yellow"] : ["bold", "cyan"],
  );
  return `${label}${labelMatch[2]}`;
}

function formatUserFacingBlocks(
  kind: "Error" | "Warning",
  style: StyleTextStyle,
  message: string,
): string {
  return message
    .split("\n\n")
    .map((block) => {
      const [summary, ...details] = block.split("\n");
      const lines = [`${stderrColor(`${kind}:`, style)} ${stderrColor(summary, "bold")}`];

      for (const detail of details) {
        lines.push(`  ${formatDetailLine(detail)}`);
      }

      return lines.join("\n");
    })
    .join("\n\n");
}

function emitSkillWarnings(warnings: string[]): void {
  if (warnings.length === 0) {
    return;
  }

  console.error(formatUserFacingBlocks("Warning", ["bold", "yellow"], warnings.join("\n\n")));
}

function formatWarning(message: string): string {
  return formatUserFacingBlocks("Warning", ["bold", "yellow"], message);
}

function formatUserFacingError(message: string): string {
  return formatUserFacingBlocks("Error", ["bold", "red"], message);
}

function formatVerificationMessage(label: string, styles: StyleTextStyle, message: string): string {
  return `${stderrColor(`${label}:`, styles)} ${message}`;
}

function emitVerificationResult(result: { errors: string[]; warnings: string[] }): number {
  for (const error of result.errors) {
    console.error(formatVerificationMessage("Error", ["bold", "red"], error));
  }

  for (const warning of result.warnings) {
    console.error(formatVerificationMessage("Warning", ["bold", "yellow"], warning));
  }

  return result.errors.length > 0 ? 1 : 0;
}

function outputFormat(format?: "json" | "text"): "json" | "text" {
  return format || (process.stdout.isTTY ? "text" : "json");
}

function formatInstructionListText(result: ListResult): string {
  const { harnesses, sources } = result;
  const pathW = Math.max(4, ...sources.map((source) => String(source.path).length));
  const originW = 6;
  const lines = [
    stdoutColor("Sources:", "bold"),
    stdoutColor(`  ${"PATH".padEnd(pathW)}  ${"ORIGIN".padEnd(originW)}  MATCHED BY`, "bold"),
    stdoutColor(`  ${"-".repeat(pathW)}  ${"-".repeat(originW)}  ${"-".repeat(20)}`, "dim"),
  ];

  for (const source of sources) {
    const sourcePath = String(source.path).padEnd(pathW);
    const origin = String(source.origin || "-").padEnd(originW);
    const originColored =
      source.origin === "base" ? stdoutColor(origin, "blue") : stdoutColor(origin, "green");
    const matchedBy = source.matchedBy ? stdoutColor(source.matchedBy, "cyan") : "-";
    lines.push(`  ${sourcePath}  ${originColored}  ${matchedBy}`);
  }

  lines.push(
    "",
    stdoutColor(`${sources.length} sources`, "bold"),
    "",
    stdoutColor("Harnesses:", "bold"),
  );

  const activeHarnesses = Object.entries(harnesses).filter(([, harness]) => harness.active);
  const inactiveHarnesses = Object.entries(harnesses).filter(([, harness]) => !harness.active);

  for (const [name, harness] of activeHarnesses) {
    lines.push(
      `  ${stdoutColor("active", "green")}   ${name} (${stdoutColor(harness.reason || "unknown", "dim")})`,
    );
  }

  for (const [name, harness] of inactiveHarnesses) {
    lines.push(
      `  ${stdoutColor("inactive", "dim")} ${name} (${stdoutColor(harness.reason || "unknown", "dim")})`,
    );
  }

  return lines.join("\n");
}

function formatSkillsListText(result: ListSkillsResult): string {
  const { disabled, enabled, globalSkills, problems, skills, unmanagedRuntimeSkills } = result;
  const nameW = Math.max(4, ...skills.map((skill) => String(skill.name).length));
  const statusW = 8;
  const scopeW = 10;
  const sourceW = Math.max(6, ...skills.map((skill) => String(skill.source).length));
  const statusText = (skill: ListSkillsResult["skills"][number]) =>
    skill.enabled
      ? stdoutColor("enabled".padEnd(statusW), "green")
      : stdoutColor("disabled".padEnd(statusW), "red");
  const scopeText = (skill: ListSkillsResult["skills"][number]) =>
    skill.materialization === "proxied"
      ? stdoutColor("scoped".padEnd(scopeW), "yellow")
      : stdoutColor("standalone".padEnd(scopeW), "blue");
  const nameText = (skill: ListSkillsResult["skills"][number]) => {
    const name = String(skill.name).padEnd(nameW);
    if (skill.materialization !== "proxied") return name;

    const sourceRepo = typeof skill.source === "string" ? skill.source.split(":")[0] : "";
    const prefix = `${sourceRepo}-`;
    if (!sourceRepo || !String(skill.name).startsWith(prefix)) return name;

    return stdoutColor(prefix, "dim") + name.slice(prefix.length);
  };
  const matchedByText = (skill: ListSkillsResult["skills"][number]) => {
    const matchedBy = skill.matchedBy?.replace(/^(manifest|skill):/, "") || "-";
    if (matchedBy !== "-") {
      return stdoutColor(matchedBy, "cyan");
    }

    return matchedBy;
  };

  const lines = [
    stdoutColor(
      `${"NAME".padEnd(nameW)}  ${"STATUS".padEnd(statusW)}  ${"SCOPE".padEnd(scopeW)}  ${"SOURCE".padEnd(sourceW)}  MATCHED BY`,
      "bold",
    ),
    stdoutColor(
      `${"-".repeat(nameW)}  ${"-".repeat(statusW)}  ${"-".repeat(scopeW)}  ${"-".repeat(sourceW)}  ${"-".repeat(20)}`,
      "dim",
    ),
  ];

  for (const skill of skills) {
    lines.push(
      `${nameText(skill)}  ${statusText(skill)}  ${scopeText(skill)}  ${String(skill.source).padEnd(sourceW)}  ${matchedByText(skill)}`,
    );
  }

  if (unmanagedRuntimeSkills.length > 0) {
    const unmanagedNameW = Math.max(4, ...unmanagedRuntimeSkills.map((skill) => skill.length));
    const unmanagedSourceW = Math.max(
      6,
      ...unmanagedRuntimeSkills.map((skill) => `.agents/skills/${skill}`.length),
    );

    lines.push(
      "",
      stdoutColor("Project-local unmanaged skills:", "bold"),
      stdoutColor(`${"NAME".padEnd(unmanagedNameW)}  SOURCE`, "bold"),
      stdoutColor(
        `${"-".repeat(unmanagedNameW)}  ${"-".repeat(unmanagedSourceW)}`,
        "dim",
      ),
    );

    for (const skill of unmanagedRuntimeSkills) {
      lines.push(`${skill.padEnd(unmanagedNameW)}  .agents/skills/${skill}`);
    }
  }

  if (globalSkills.length > 0) {
    lines.push("", stdoutColor(`Global ~/.agents/skills: ${globalSkills.join(", ")}`, "dim"));
  }

  lines.push(
    "",
    `${stdoutColor(`${skills.length} skills`, "bold")} (${stdoutColor(`${enabled} enabled`, "green")}, ${stdoutColor(`${disabled} disabled`, "red")})`,
  );

  if (problems.length === 0) {
    lines.push(`Skills status: ${stdoutColor("synced", "green")}`);
  } else {
    lines.push(`Skills status: ${stdoutColor("out of sync", "yellow")}`);
    lines.push(`Reason: ${problems[0]}`);
    if (problems.length > 1) {
      lines.push(`Also: ${problems.length - 1} more issue(s)`);
    }
    lines.push(stdoutColor("NEXT: agentplan skills generate", "bold"));
  }

  return lines.join("\n");
}

function emitInstructionList(configPath: string, format: "json" | "text" | undefined): number {
  const result = list({ configPath });
  if (!result) {
    const lockFile = siblingGeneratedPath(configPath, "lock.json");
    console.error(`No ${path.basename(lockFile)} found. Run 'agentplan generate' first.`);
    return 1;
  }

  if (outputFormat(format) === "json") {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  console.log(formatInstructionListText(result));
  return 0;
}

function emitSkillsList(
  configPath: string,
  filter: "disabled" | "enabled" | undefined,
  format: "json" | "text" | undefined,
): number {
  const result = listSkills({ configPath, filter });
  if (!result) {
    const lockFile = siblingGeneratedPath(configPath, "lock.json");
    console.error(`No ${path.basename(lockFile)} found. Run 'agentplan skills generate' first.`);
    return 1;
  }

  if (outputFormat(format) === "json") {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  console.log(formatSkillsListText(result));
  return 0;
}

/** Walks upward from startDir to find the nearest agentplan config, stopping at home or filesystem root. */
function findWorkspaceConfig(
  startDir = process.cwd(),
  fileNames = defaultConfigFileNames,
): string | null {
  let currentDir = path.resolve(startDir);
  const homeDir = path.resolve(os.homedir());

  while (true) {
    for (const configFileName of fileNames) {
      const configPath = path.join(currentDir, configFileName);
      if (fs.existsSync(configPath)) {
        return configPath;
      }
    }
    if (currentDir === homeDir || currentDir === path.dirname(currentDir)) {
      return null;
    }
    currentDir = path.dirname(currentDir);
  }
}

function defaultConfigPath(): string {
  return findWorkspaceConfig() || path.resolve(moduleDir, "../../..", defaultConfigFileNames[0]);
}

function printHelp(): void {
  const isTty = process.stdout.isTTY && !process.env.NO_COLOR;
  const badge = isTty ? "✦ " : "";

  console.log(`${badge}Usage: agentplan <command> [options]

Commands:
  generate              Resolve sources, write AGENTS.md, lock, schema, and harness bridges
  verify                Verify generated outputs match current config and sources
  list                  List resolved sources and harness status
  skills <subcommand>   Manage workspace skill packages
  help                  Show this help

Skills subcommands:
  skills generate       Regenerate skill schema, lock, and runtime surfaces
  skills verify         Verify skill config, lock, and runtime surfaces
  skills list           List resolved skills and sync status
  skills sources        Print resolved skill sources after extends merge
  skills enable <key>   Set a skill preference to enabled
  skills disable <key>  Set a skill preference to disabled

Options:
  --config <path>       Path to agentplan.jsonc
  --dry-run             With generate, resolve without writing files
  --json                With list, print JSON
  --text                With list, force text output
  --enabled             With skills list, show only enabled skills
  --disabled            With skills list, show only disabled skills
  --help                Show this help`);
}

/** Parses CLI argv into structured options. Returns null for unrecognized commands. */
function parseCliArgs(argv: string[]): CliOptions | null {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      disabled: { type: "boolean" },
      "dry-run": { type: "boolean" },
      enabled: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      text: { type: "boolean" },
    },
  });

  if (values.help) {
    return { command: "help", configPath: values.config || defaultConfigPath() };
  }

  const command = positionals[0] as Command | undefined;
  if (!command || !["generate", "verify", "list", "skills", "help"].includes(command)) {
    return null;
  }

  if (values.json && values.text) {
    throw new Error("Use only one of --json or --text");
  }

  if (values.enabled && values.disabled) {
    throw new Error("Use only one of --enabled or --disabled");
  }

  const result: CliOptions = {
    command,
    configPath: path.resolve(values.config || defaultConfigPath()),
    dryRun: values["dry-run"],
    format: values.json ? "json" : values.text ? "text" : undefined,
  };

  if (command === "skills") {
    const subcommand = positionals[1] as SkillsSubcommand | undefined;
    if (
      !subcommand ||
      !["generate", "verify", "list", "sources", "enable", "disable", "help"].includes(subcommand)
    ) {
      return null;
    }
    result.skillsSubcommand = subcommand;
    result.filter = values.enabled ? "enabled" : values.disabled ? "disabled" : undefined;
    result.skillsKey = positionals[2];
  }

  return result;
}

// Config reading helpers

function readAgentplanConfig(configPath: string): UserConfig | null {
  if (!fs.existsSync(configPath)) return null;
  return parseJsonc<UserConfig>(fs.readFileSync(configPath, "utf8"));
}

/** Preloads config, schema, and lock artifacts for verify commands. Missing files resolve to null; parse failures resolve to undefined so the verifier reads and reports them. */
function readVerifyInputs(configPath: string): {
  preloadedConfig: Record<string, unknown> | null | undefined;
  preloadedSchema: Record<string, unknown> | null | undefined;
  preloadedLock: Record<string, unknown> | null | undefined;
} {
  const schemaPath = siblingGeneratedPath(configPath, "schema.json");
  const lockPath = siblingGeneratedPath(configPath, "lock.json");

  return {
    preloadedConfig: tryReadJsonc(configPath),
    preloadedSchema: tryReadJson(schemaPath),
    preloadedLock: tryReadJson(lockPath),
  };
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJsonc(filePath: string): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return parseJsonc<Record<string, unknown>>(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    console.error(
      formatWarning(`Failed to parse ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`),
    )
    return undefined
  }
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJson(filePath: string): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    console.error(
      formatWarning(`Failed to parse ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`),
    )
    return undefined
  }
}

/**
 * Reads the previous unified lock's skill entries so the generator can
 * determine which managed runtime directories existed before this run.
 */
function readPreviousLockSkills(
  configPath: string,
): Array<{ enabled?: boolean; name?: unknown }> | undefined {
  const lockPath = siblingGeneratedPath(configPath, "lock.json");
  if (!fs.existsSync(lockPath)) return undefined;
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    return Array.isArray(lock?.skills) ? lock.skills : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds typed skill generator options from the agentplan config.
 * The config's `sources.skills` and `skills` fields are extracted and
 * passed as structured inputs — the skill module never reads config files.
 */
function buildSkillGeneratorOptions(
  configPath: string,
  config: UserConfig,
  overrides?: { dryRun?: boolean },
): SkillGeneratorOptions {
  const rootDir = path.dirname(path.resolve(configPath));

  return {
    rootDir,
    sources: config.sources?.skills,
    skills: (config.skills || {}) as Record<string, "disabled" | "enabled" | `file:${string}`>,
    extends: config.extends,
    previousLockSkills: readPreviousLockSkills(configPath),
    dryRun: overrides?.dryRun,
  };
}

/**
 * Merges skill lock entries and schema data into the unified
 * agentplan.lock.json and agentplan.schema.json files written by the
 * instruction generator.
 */
function mergeSkillArtifacts(
  configPath: string,
  skillResult: ReturnType<typeof generateSkills>,
): void {
  const lockPath = siblingGeneratedPath(configPath, "lock.json");
  const schemaPath = siblingGeneratedPath(configPath, "schema.json");

  // Merge skill entries into the unified lock.
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    lock.skills = skillResult.lock;
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  }

  // Merge skill schema properties into the unified schema.
  if (skillResult.schema && fs.existsSync(schemaPath)) {
    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    if (schema.properties) {
      schema.properties.skills = skillResult.schema.skillsProperty;
    }
    fs.writeFileSync(schemaPath, `${JSON.stringify(schema, null, 2)}\n`);
  }
}

// Skills subcommand handler

/** Dispatches skills subcommands: generate, verify, list, sources, enable, and disable. */
function runSkillsCommand(parsed: CliOptions): number {
  const configPath = parsed.configPath;

  if (parsed.skillsSubcommand === "help") {
    printHelp();
    return 0;
  }

  if (parsed.skillsSubcommand === "generate") {
    try {
      const config = readAgentplanConfig(configPath);
      if (!config) {
        console.error(`Config not found: ${configPath}`);
        return 1;
      }
      const skillOptions = buildSkillGeneratorOptions(configPath, config, {
        dryRun: parsed.dryRun,
      });
      const result = generateSkills(skillOptions);
      emitSkillWarnings(result.warnings);

      if (!result.dryRun) {
        executeRuntimeActions(result.runtimeActions);
        mergeSkillArtifacts(configPath, result);
      }

      if (result.dryRun) {
        console.log("Dry run complete. No files were written.");
      }
      return 0;
    } catch (error) {
      if (error instanceof SkillUserFacingError) {
        console.error(formatUserFacingError(error.message));
        return 1;
      }
      throw error;
    }
  }

  if (parsed.skillsSubcommand === "verify") {
    return emitVerificationResult(
      verifySkills({
        configPath,
        ...readVerifyInputs(configPath),
      }),
    );
  }

  if (parsed.skillsSubcommand === "sources") {
    const config = readAgentplanConfig(configPath);
    if (!config) {
      console.error(`Config not found: ${configPath}`);
      return 1;
    }
    const skillOptions = buildSkillGeneratorOptions(configPath, config);
    const sources = resolvedSourcesFromConfig(skillOptions);
    if (parsed.format === "json" || (!parsed.format && !process.stdout.isTTY)) {
      console.log(JSON.stringify({ sources }, null, 2));
      return 0;
    }
    for (const source of sources) {
      console.log(source);
    }
    return 0;
  }

  if (parsed.skillsSubcommand === "enable" || parsed.skillsSubcommand === "disable") {
    if (!parsed.skillsKey) {
      console.error(`Usage: agentplan skills ${parsed.skillsSubcommand} <preference-key>`);
      return 1;
    }

    const resolvedPath = path.resolve(configPath);
    if (!fs.existsSync(resolvedPath)) {
      console.error("No workspace skill config found. Run 'make setup' first.");
      return 1;
    }

    const configText = fs.readFileSync(resolvedPath, "utf8");
    const result = setSkillPreference({
      configText,
      key: parsed.skillsKey,
      state: parsed.skillsSubcommand === "enable" ? "enabled" : "disabled",
    });

    if (!result.ok) {
      console.error(result.error);
      return 1;
    }

    fs.writeFileSync(resolvedPath, result.updatedText);
    console.log(
      `${parsed.skillsKey}: ${parsed.skillsSubcommand === "enable" ? "enabled" : "disabled"}`,
    );
    for (const warning of result.conflictWarnings) {
      console.warn(warning);
    }
    return 0;
  }

  // Default: list
  return emitSkillsList(configPath, parsed.filter, parsed.format);
}

// Main

/** CLI entrypoint. Coordinates instruction and skill generation, verification, and listing. */
function main(argv = process.argv.slice(2)): number {
  const parsed = parseCliArgs(argv);
  if (!parsed) {
    printHelp();
    return 1;
  }

  if (parsed.command === "help") {
    printHelp();
    return 0;
  }

  if (parsed.command === "skills") {
    return runSkillsCommand(parsed);
  }

  if (parsed.command === "generate") {
    // Compute both instruction and skill results before writing anything,
    // so a failure in either phase doesn't leave partial artifacts on disk.
    let result;
    try {
      result = generate({
        configPath: parsed.configPath,
        dryRun: parsed.dryRun,
      });
    } catch (error) {
      if (error instanceof UserFacingError) {
        console.error(formatUserFacingError(error.message));
        return 1;
      }
      throw error;
    }

    let skillResult = null;
    const config = readAgentplanConfig(parsed.configPath);
    if (config) {
      try {
        const skillOptions = buildSkillGeneratorOptions(parsed.configPath, config, {
          dryRun: parsed.dryRun,
        });
        skillResult = generateSkills(skillOptions);
      } catch (error) {
        if (error instanceof SkillUserFacingError) {
          console.error(formatUserFacingError(error.message));
          return 1;
        }
        throw error;
      }
    }

    // Emit warnings from both phases.
    for (const warning of result.warnings) {
      console.error(formatWarning(warning));
    }
    if (skillResult) {
      emitSkillWarnings(skillResult.warnings);
    }

    // Write all artifacts now that both phases succeeded.
    if (!result.dryRun) {
      const rootDir = path.dirname(path.resolve(parsed.configPath));

      if (result.configCreated && result.defaultConfigContent) {
        fs.mkdirSync(path.dirname(parsed.configPath), { recursive: true });
        fs.writeFileSync(parsed.configPath, result.defaultConfigContent);
      }

      if (result.agentsContent !== null) {
        fs.writeFileSync(path.join(rootDir, "AGENTS.md"), result.agentsContent);
      }

      if (result.lock !== null) {
        const lockPath = siblingGeneratedPath(parsed.configPath, "lock.json");
        const lock = skillResult
          ? { ...result.lock, skills: skillResult.lock }
          : result.lock;
        fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      }

      if (result.schema !== null) {
        const schemaPath = siblingGeneratedPath(parsed.configPath, "schema.json");
        const schema = result.schema as Record<string, unknown>;
        if (skillResult?.schema && typeof schema.properties === "object" && schema.properties !== null) {
          (schema.properties as Record<string, unknown>).skills = skillResult.schema.skillsProperty;
        }
        fs.writeFileSync(schemaPath, `${JSON.stringify(schema, null, 2)}\n`);
      }

      materializeHarnesses({
        rootDir,
        agentsContent: result.agentsContent!,
        harnesses: result.harnesses,
      });

      if (skillResult && !skillResult.dryRun) {
        executeRuntimeActions(skillResult.runtimeActions);
      }
    }

    if (result.dryRun) {
      console.log("Dry run complete. No files were written.");
    }

    return 0;
  }

  if (parsed.command === "verify") {
    const instructionResult = emitVerificationResult(verify({ configPath: parsed.configPath }));
    const skillResult = emitVerificationResult(
      verifySkills({
        configPath: parsed.configPath,
        ...readVerifyInputs(parsed.configPath),
      }),
    );
    if (instructionResult !== 0) {
      return instructionResult;
    }
    return skillResult;
  }

  return emitInstructionList(parsed.configPath, parsed.format);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
