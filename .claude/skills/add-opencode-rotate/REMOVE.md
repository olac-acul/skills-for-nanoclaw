# Remove session rotation for OpenCode

1. Revert the edits in `container/agent-runner/src/providers/opencode.ts`, before deleting the files (it imports `opencode-rotate.ts`, and the agent would no longer start):
   - delete the line `import { rotateOpenCodeContinuation } from '../opencode-rotate.js';`
   - delete the method `maybeRotateContinuation(continuation: string, _cwd: string): string | null { … }` and the blank line after it, just before `isSessionInvalid`.

   In `src/providers/opencode.ts` delete the line `  'OPENCODE_ROTATE_PROMPT_TOKENS',` (harmless if left).

   Or `git checkout` those files if your tree was clean when they were applied.
2. Delete the copied files:

```text files
container/agent-runner/src/opencode-rotate.test.ts
container/agent-runner/src/opencode-rotate.ts
scripts/opencode-rotate-seams.mjs
```

3. Build and restart NanoClaw (`pnpm run build`, then restart the service): OpenCode sessions are resumed for ever again, as without the skill.
