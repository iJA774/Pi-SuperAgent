# Task workflow

Track development tasks as GitHub issues. Take one issue at a time through grooming, implementation, and QA. Read the acceptance criteria before starting work and read them again before closing the issue.

## Roles

1. The [Product Manager](team/pm.md) grooms the issue before implementation. The groomed issue follows the [four-section task template](task-template.md).
2. The [Software Engineer](team/software-engineer.md) implements the groomed issue, tests the change, and leaves the issue open with a summary for QA.
3. The [QA Engineer](team/qa-engineer.md) checks the running result against each acceptance criterion and posts a PASS or FAIL verdict on the issue.

## Orchestrator

The main session is the orchestrator. It launches the PM, the engineer, and QA as subagents and passes the issue between them. It does not groom, implement, or test the task itself.

### Subagent setup

Before the first handoff, check which role subagents already exist in the current session. Reuse existing role subagents. If any are missing and the user has not yet chosen their settings, use the interactive user-input tool to ask once whether to create the missing roles with these settings:

| Role | Model | Reasoning effort |
| --- | --- | --- |
| PM | `gpt-6.2-sol` | `medium` |
| Engineer | `gpt-6.1-terra` | `high` |
| QA | `gpt-6.2-sol` | `high` |

Offer the user the choices to accept the proposed settings, specify alternatives, or decline creation. Wait for their answer. Once confirmed, create the missing subagents with the selected settings and give each its role document before handing it an issue.

If a required configuration file cannot be created or loaded, diagnose the reported error, correct the path, file contents, or other configuration problem within the available permissions, and retry creation with the confirmed settings. Check which subagents started successfully and retry only the missing roles. If a required permission or model is unavailable, report the specific blocker and ask for the needed permission or an alternative model.

## Lifecycle

1. The orchestrator picks the next open GitHub issue from the backlog.
2. The PM grooms the issue.
3. The engineer implements the groomed issue, using the QA comment as input on a retry.
4. QA verifies the result against the acceptance criteria and posts a verdict on the issue.
5. On `FAIL`, the orchestrator returns the same issue to step 3 with the QA comment. The revised work goes through QA again.
6. On `PASS`, the orchestrator rereads the acceptance criteria and closes the issue.
7. Repeat from step 1 until the backlog has no open issues.

## Rules

- Every issue must go through PM grooming before its first implementation.
- The engineer leaves the issue open.
- QA reports its `PASS` or `FAIL` verdict and supporting evidence in a comment. QA does not fix the code.
- Only the orchestrator closes the issue, and only after QA posts `PASS`.
