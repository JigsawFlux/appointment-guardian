# Contributing to Appointment Guardian

Thank you for your interest in contributing. This project is part of the
**JigsawFlux** initiative for agentic health AI in resource-limited settings.

## Contact

**Suresh Thomas**  
Email: suresh.thomas.uk@gmail.com  
Project: JigsawFlux — [github.com/jigsawflux](https://github.com/jigsawflux) *(placeholder)*

For questions, ideas, or partnership enquiries related to NHS deployment or
humanitarian health applications, please reach out directly.

---

## Ways to Contribute

### Bug reports and feature requests

Open an issue with:
- A clear title and description
- Steps to reproduce (for bugs)
- Expected vs actual behaviour
- Relevant logs from `kubectl logs` or the browser console

### Code contributions

1. **Fork** the repository and create a branch: `git checkout -b feat/your-feature`
2. **Write tests** — all new behaviour must have test coverage in `vitest`
3. **Keep governance boundaries intact** — do not add clinical triage, DNA risk-scoring, or autonomous waiting-list changes (see [Governance and Safety](README.md#governance-and-safety))
4. **Run the test suite** before opening a PR:
   ```bash
   cd src/backend   && npx vitest run
   cd src/mcp-server && npx vitest run
   ```
5. **Open a pull request** against `main` with a clear description of what changed and why

### Documentation improvements

The `ARCHITECTURE.md` ADR section welcomes new decision records when a
significant design choice is made or revisited.

---

## Development Philosophy

This project follows the JigsawFlux constraint: **MVPs must be deployable
without a heavy engineering budget and, where possible, offline-capable.**

- Prefer simplicity — three similar lines are better than a premature abstraction
- Every feature should close a loop autonomously within its governance boundary
- If a feature only predicts or informs without acting, it is not yet agentic
- No new runtime npm dependencies without a strong justification

---

## Code Style

- TypeScript strict mode
- No comments unless the WHY is non-obvious
- Tests use Vitest with `vi.hoisted()` for module-level mocks
- State transitions go through the pure `transition()` function — never update status directly in a route without calling it
- All state changes are persisted to SQLite immediately (no in-memory session maps)

---

## Roadmap Contributions

If you want to work on a specific phase, open a discussion issue first:

| Phase | Key work |
|-------|----------|
| Phase 2 | `TwilioClient`, `webhookRouter`, rule-based intent parsing, ngrok setup guide |
| Phase 3 | Replace rule-based parsing with `mcp.parsePatientResponse`, tasks UI, `classifyBarrier` integration |
| Phase 4 | Slot recovery matching, n8n workflow configuration, reports dashboard |

Contributions that advance any of these phases, or that port the agentic pattern
to the other JigsawFlux MVPs (Adherence Guardian, Active Vector Interception,
Disaster Triage, Continuous Empathy Orchestrator), are especially welcome.
