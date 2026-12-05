# Remove the preinstalled OpenCode plugin

1. Delete the step from `container/Dockerfile`: the lines from `# opencode-preinstall (add-opencode-preinstall)` down to the `fi` of its `RUN`, just before `WORKDIR /workspace/group`. Or `git checkout` that file if your tree was clean when it was applied.
2. Delete the copied file:

```text files
scripts/opencode-preinstall-seams.mjs
```

3. Rebuild the agent image (`./container/build.sh`). OpenCode installs its plugin package again at every container start, as without the skill.
