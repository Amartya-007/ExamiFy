import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const root = realpathSync(process.cwd());
const temp = realpathSync(tmpdir());
const executable = process.env.BETTERLEAKS_BIN || "betterleaks";
const config = join(root, ".betterleaks.toml");

function scan(mode, target, extra = []) {
  return withSnapshot((output) => {
    const report = join(output, "report.json");
    const result = spawnSync(
      executable,
      [
        mode,
        target,
        "--config",
        config,
        "--redact=100",
        "--no-banner",
        "--report-format",
        "json",
        "--report-path",
        report,
        ...extra,
      ],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    if (existsSync(report)) {
      for (const finding of JSON.parse(readFileSync(report, "utf8")) ?? []) {
        const file = isAbsolute(finding.File) ? relative(target, finding.File) : finding.File;
        console.error(`${file}:${finding.StartLine} ${finding.RuleID}`);
      }
    }
    return result.status ?? 2;
  });
}

function withSnapshot(run) {
  const target = mkdtempSync(join(temp, "examify-secret-scan-"));
  try {
    return run(target);
  } finally {
    const resolved = realpathSync(target);
    if (dirname(resolved) === temp) rmSync(resolved, { recursive: true, force: true });
  }
}

function scanCandidate(target) {
  const result = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) throw new Error("Could not enumerate candidate files.");

  for (const path of new Set(result.stdout.split("\0").filter(Boolean))) {
    const source = resolve(root, path);
    if (!existsSync(source) || !lstatSync(source).isFile()) continue;
    if (!realpathSync(source).startsWith(root + sep) || !source.startsWith(root + sep)) continue;
    const destination = resolve(target, path);
    if (!destination.startsWith(target + sep)) throw new Error("Invalid candidate path.");
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }
  return scan("dir", target);
}

switch (process.argv[2]) {
  case "--self-test":
    process.exitCode = withSnapshot((target) => {
      // Assemble a synthetic non-functional value in an environment example at test time.
      const fake = "AQ." + "SyntheticFixtureForTheScannerOnly_".repeat(2);
      writeFileSync(join(target, ".env.example"), "GEMINI_API_KEY=" + fake + "\n");
      if (scan("dir", target, ["--exit-code", "73"]) !== 73) {
        throw new Error("The secret scan did not flag the synthetic environment example.");
      }
      console.log("Synthetic environment example was rejected.");
      return 0;
    });
    break;
  case "--history":
    process.exitCode = scan("git", root, ["--log-opts=HEAD"]);
    break;
  default:
    process.exitCode = withSnapshot(scanCandidate);
}
