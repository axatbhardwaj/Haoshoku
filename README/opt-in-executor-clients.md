## Opt-in Executor clients

Haoshoku leaves existing Executor registrations unchanged. The retired
`--executor-clients` and `--executor-targets` options exit 2 before logging
or processing endpoints and credentials.

Only register clients you want to use. Check for an existing registration
first. Use `t3_mcp_server_update` for T3 Code. For standalone Claude Code,
Codex or Hermes, use the client's native MCP registration flow. Use the
Executor HTTPS endpoint ending in `/mcp` and handle authentication through
the client's supported secure mechanism. Keep credentials out of command
history, logs and version control.

[Executor server deployment](opt-in-executor-server.md#opt-in-executor-server)
remains a separate Debian opt-in and takes an HTTPS origin without `/mcp`.
Hermes relay setup does not require client registration.
