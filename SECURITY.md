# Security

Report a vulnerability through [GitHub's private form](https://github.com/AksharP5/cutboard-native/security/advisories/new), not in a public issue. Say which commit you used, on which system, and how to reproduce the problem.

There are no releases yet. Fixes go to `main`.

The parts most worth checking are:

- opening drawings, libraries, pictures and Mermaid definitions from other people
- pasted HTML and links
- web pages embedded in a drawing
- the socket that the command line and the MCP server use: a Unix socket only you can open on Linux and macOS, and a loopback port with a secret on Windows
