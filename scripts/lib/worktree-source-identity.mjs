import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

function git(repositoryRoot, args, environment = process.env) {
  const result = spawnSync("git", args, {
    cwd: repositoryRoot,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
  }
  return result.stdout.trim();
}

export async function worktreeSourceIdentity(repositoryRoot) {
  const commit = git(repositoryRoot, ["rev-parse", "--verify", "HEAD"]);
  const repositoryObjects = git(repositoryRoot, [
    "rev-parse", "--path-format=absolute", "--git-path", "objects",
  ]);
  const privateRoot = await mkdtemp(join(tmpdir(), "rockdev-source-identity-"));
  const objectDirectory = join(privateRoot, "objects");
  const indexPath = join(privateRoot, "index");
  await mkdir(objectDirectory, { mode: 0o700 });
  const inheritedAlternates = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  const environment = {
    ...process.env,
    GIT_INDEX_FILE: indexPath,
    GIT_OBJECT_DIRECTORY: objectDirectory,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: inheritedAlternates
      ? `${repositoryObjects}${delimiter}${inheritedAlternates}`
      : repositoryObjects,
  };
  try {
    git(repositoryRoot, ["read-tree", "--reset", "HEAD"], environment);
    git(repositoryRoot, ["add", "--all"], environment);
    const tree = git(repositoryRoot, ["write-tree"], environment);
    if (!/^[a-f0-9]{40}$/u.test(commit) || !/^[a-f0-9]{40}$/u.test(tree)) {
      throw new Error("current source identity is invalid");
    }
    return Object.freeze({ commit, tree });
  } finally {
    await rm(privateRoot, { recursive: true, force: true });
  }
}

export function sameSourceIdentity(left, right) {
  return left.commit === right.commit && left.tree === right.tree;
}
