# Remove the retry of failed scheduled tasks

1. Revert the three edits in `container/agent-runner/src/poll-loop.ts` (`git checkout` that file if your tree was
   clean when they were applied, then run the other skills' seams again, such as `node scripts/voice-core-seams.mjs`):
   - delete the line `let retryTaskRun = false; // task-retry: a scheduled task whose turn errored`;
   - the `if (routing.taskRun) { … } else { … }` in the `catch` goes back to its `else` line alone:
     ``log(`Errored batch will be acked completed — ${processingIds.length} message(s), no redelivery`);``;
   - delete the `if (retryTaskRun) { … }` block before `markCompleted(processingIds);`.
2. Delete the copied file:

```text files
scripts/task-retry-seams.mjs
```

3. Restart NanoClaw (or each group).
