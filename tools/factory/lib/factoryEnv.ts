/** Variables never passed on: Claude Code session internals, the user's SSH agent and GitHub tokens, git config overrides. */
function isDropped(name: string): boolean {
  return (
    name === "CLAUDECODE" ||
    name.startsWith("CLAUDE_CODE_") ||
    name === "SSH_AUTH_SOCK" ||
    name === "GH_TOKEN" ||
    name === "GITHUB_TOKEN" ||
    name.startsWith("GIT_CONFIG_")
  );
}

/** git config entries passed through GIT_CONFIG_COUNT/KEY_n/VALUE_n, so no file on disk changes. */
const GIT_CONFIG: Array<[string, string]> = [
  // The repo's origin is SSH; send it over HTTPS so the repo-scoped token is used instead of the SSH key.
  ["url.https://github.com/.insteadOf", "git@github.com:"],
  // An empty helper first clears any helper from the user's git config, then gh serves GH_TOKEN.
  ["credential.https://github.com.helper", ""],
  ["credential.https://github.com.helper", "!gh auth git-credential"],
];

/**
 * The environment for every child process of the factory. It reaches GitHub only with `token`,
 * a fine-grained token limited to this repo, so the agent cannot push to any other repo.
 */
export function factoryEnv(base: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(base).filter(([name]) => !isDropped(name)));
  Object.assign(env, {
    GH_TOKEN: token,
    GIT_TERMINAL_PROMPT: "0",
    // SSH keys in ~/.ssh reach every repo; any SSH remote left (e.g. an explicit git@ URL) fails instead.
    GIT_SSH_COMMAND: "false",
    GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
  });
  GIT_CONFIG.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}
